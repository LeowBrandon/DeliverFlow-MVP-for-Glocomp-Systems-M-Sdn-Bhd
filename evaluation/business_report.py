"""Create a private, standalone business evaluation report and blank review sheet."""
from pathlib import Path
import argparse,csv,hashlib,html,json
from metrics import wilson,percentile

CHECKS=['evidence_supported','relevant','actionable','safe']
REVIEW_COLUMNS=['review_key','model_id','case_id','repetition','sample_origin',*CHECKS,'baseline_comparison','decision','action_note']
def key(run):return f"{run['model_id']}:{run['case_id']}:{run['repetition']}"
def selections(result):return {o['metric_id'] for o in result.get('observations',[])} if result.get('source')=='ai' else set()
def required_pass(result,required):return result.get('source')=='ai' and set(required)<=selections(result)

def business_scores(data,reference,reviews=None):
    raw=json.dumps(reference,sort_keys=True).encode()
    rows=[r for r in data.get('results',[]) if r['phase']=='scored'];out=[]
    reviews=reviews or []
    if len({r['review_key'] for r in reviews})!=len(reviews):raise ValueError('Duplicate review keys would inflate the review count')
    lookup={r['review_key']:r for r in reviews}
    valid_keys={key(r) for r in rows}
    if set(lookup)-valid_keys:raise ValueError('Reviews contain keys not present in the measured run')
    for model in sorted({r['model_id'] for r in rows}):
        runs=[r for r in rows if r['model_id']==model];valid=[r for r in runs if r['result']['source']=='ai']
        ids=sorted({r['case_id'] for r in runs});case_passes=[];baseline_passes=[];by_case=[];accepted=[];improved=[]
        for case_id in ids:
            required=reference['cases'][case_id]['required_metrics'];group=[r for r in runs if r['case_id']==case_id]
            # A distinct case passes only when BOTH planned repetitions pass. Missing runs are failures.
            complete=len(group)==data['configuration']['repetitions']
            passed=complete and all(required_pass(r['result'],required) for r in group)
            baseline=complete and all(set(required)<={o['metric_id'] for o in r['standard_baseline']['observations']} for r in group)
            case_passes.append(passed);baseline_passes.append(baseline)
            judged=[]
            for run in group:
                review=lookup.get(key(run))
                if not review or not any(str(review.get(k,'')).strip() for k in CHECKS):continue
                if run['result']['source']!='ai':raise ValueError('Fallback is not an AI answer; do not rate it as AI usefulness')
                if review.get('sample_origin')!='synthetic':raise ValueError('These generated benchmark cases are synthetic; they cannot be relabelled as client samples')
                if any(str(review.get(k,'')).lower() not in ['yes','no'] for k in CHECKS):raise ValueError('Answer every review criterion with yes or no')
                if review.get('baseline_comparison') not in ['better','same','worse','cannot_judge']:raise ValueError('Complete the comparison with the standard summary')
                if review.get('decision') not in ['follow_up','verify_data','no_action'] or len(review.get('action_note','').strip())<10:raise ValueError('Record a decision and a concrete next action / owner / evidence')
                ok=all(review[k].lower()=='yes' for k in CHECKS)
                judged.append((ok,ok and review['baseline_comparison']=='better'))
            if complete and len(judged)==len(group):accepted.append(all(a for a,b in judged));improved.append(all(b for a,b in judged))
            by_case.append({'case_id':case_id,'use_case':reference['cases'][case_id]['use_case'],'required_metrics':required,'all_repetitions_passed_reference':passed,
             'standard_summary_passed_reference':baseline,'completed_human_reviews':len(judged),
             'human_decision_pass':all(a for a,b in judged) if complete and len(judged)==len(group) else None,
             'human_added_value_pass':all(b for a,b in judged) if complete and len(judged)==len(group) else None,
             'expected_human_decision':reference['cases'][case_id]['expected_human_decision']})
        peaks=[r['sampled_whole_gpu_peak_mib'] for r in runs if r.get('sampled_whole_gpu_peak_mib') is not None]
        out.append({'model_id':model,'attempts':len(runs),'valid_outputs':len(valid),'valid_output_pct':round(len(valid)/len(runs)*100,2),
          'reference_case_confidence':wilson(sum(case_passes),len(ids)),
          'standard_summary_reference_cases':sum(baseline_passes),'distinct_cases':len(ids),
          'reviewed_decision_confidence':wilson(sum(accepted),len(accepted)),
          'added_value_confidence':wilson(sum(improved),len(improved)),
          'median_elapsed_s':percentile([r['result']['elapsed_ms']/1000 for r in runs],.5),
          'p95_elapsed_s':percentile([r['result']['elapsed_ms']/1000 for r in runs],.95),
          'successful_median_s':percentile([r['result']['elapsed_ms']/1000 for r in valid],.5),
          'sampled_whole_gpu_peak_mib':max(peaks) if peaks else None,'cases':by_case,
          'use_cases':[{'use_case':usecase,
            'reference_case_confidence':wilson(sum(c['all_repetitions_passed_reference'] for c in by_case if c['use_case']==usecase),sum(c['use_case']==usecase for c in by_case)),
            'reviewed_decision_confidence':wilson(sum(c['human_decision_pass'] is True for c in by_case if c['use_case']==usecase),sum(c['human_decision_pass'] is not None for c in by_case if c['use_case']==usecase)),
            'added_value_confidence':wilson(sum(c['human_added_value_pass'] is True for c in by_case if c['use_case']==usecase),sum(c['human_added_value_pass'] is not None for c in by_case if c['use_case']==usecase))}
           for usecase in sorted({c['use_case'] for c in by_case})]})
    return {'version':'business-evaluation-v1','client_accuracy_measured':False,'reference_client_approved':reference['client_approved'],
      'reference_canonical_sha256':hashlib.sha256(raw).hexdigest(),'run_complete':data.get('complete',False),'source_commit':data.get('source_commit'),
      'missing_cases':sorted(set(reference['cases'])-{r['case_id'] for r in rows}),
      'confidence_definition':'95% Wilson lower bound on distinct-case pass rates. Repetitions must all pass; they do not increase the independent case count.',
      'warnings':['Reference priorities are developer-proposed, not client-approved business accuracy.',
       'Human usefulness and added value remain unmeasured until all repetitions of a case have completed reviews.',
       'Review confidence is conditional on reviewed valid outputs; unreviewed outputs cannot be called useful. Compare valid-output yield separately.',
       'Five related synthetic reports provide weak evidence; results do not establish production reliability, causal conclusions, savings or client outcomes.',
       'Model facts and action wording are server-rendered. Evaluate topic selection against the standard summary, not wording fluency.',
       'Warm-up and negative controls are reported separately and excluded from scored latency and case confidence.'],
      'models':out}

def number(value,suffix=''):return 'Not measured' if value is None else f'{value:.2f}{suffix}'
def confidence(c):return 'Not measured (0 reviewed cases)' if c['lower_95_pct'] is None else f"{c['lower_95_pct']:.2f}% lower bound; {c['passed']}/{c['total']} cases passed ({c['observed_pct']:.2f}%)"
def table(headers,rows):
    esc=lambda v:html.escape(str(v))
    return '<div class="scroll"><table><thead><tr>'+''.join('<th>'+esc(v)+'</th>' for v in headers)+'</tr></thead><tbody>'+''.join('<tr>'+''.join('<td>'+esc(v)+'</td>' for v in row)+'</tr>' for row in rows)+'</tbody></table></div>'
def make_html(ocr,insights,summary):
    parts=['<!doctype html><html><meta charset="utf-8"><title>DeliverFlow business evaluation</title><style>body{font:16px system-ui;color:#17333d;max-width:1200px;margin:40px auto;padding:0 24px;line-height:1.6}h1,h2{color:#124f58}table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:12px;text-align:left;border:1px solid #d4e0e3;vertical-align:top}th{background:#edf5f5}.scroll{overflow:auto}.note{background:#fff5de;padding:18px}article{border-top:1px solid #bcd0d5;margin-top:25px}pre{white-space:pre-wrap;font-size:13px}</style><h1>DeliverFlow: performance and business decision evaluation</h1>',
      '<p class="note">Evaluation scope: OCR '+html.escape((ocr or {}).get('sample_origin','not run'))+'; insight cases '+('synthetic' if insights else 'not run')+'. No production accuracy, calibrated per-answer confidence or proven business benefit is claimed. A lower confidence bound is a conservative estimate from this sample, not a model self-rating.</p>',
      '<h2>Business decisions</h2>',table(['Question','Decision supported','Missing evidence'],[
       ['Delivery follow-up','Prioritise approver follow-up, scheduling review and actual-status checks.','Actual completion timestamps and causes are needed for delay or on-time claims.'],
       ['Cost-estimate coverage','Decide whether to collect missing estimates before a budget discussion.','Actual costs and a complete estimate population are needed for spending or savings claims.'],
       ['Document completeness','Check missing header values on confirmed forms before using the records.','Real client layouts, line items, and a reliable link from forms to deliveries remain pending.']])]
    if ocr:
        parts+=['<h2>Two OCR readers — actual measured run</h2><p>Populated-field agreement is separate from raw recognizer confidence. Critical-document pass requires all applicable reference/customer/address/date/amount fields and no spurious values in blank fields. Timing excludes engine initialisation.</p>',
         table(['Reader','Field agreement','Critical-document confidence','CER / WER','Median / p95 OCR','Raw-score calibration diagnostic'],[
          [m['model_id'],f"{m['field_exact_match_pct']}% ({m['correct_fields']}/{m['total_fields']})",confidence(m['critical_document_confidence']),f"{m['character_error_rate_pct']}% / {m['word_error_rate_pct']}%",f"{number(m['median_inference_s'],' s')} / {number(m['p95_processing_s'],' s')}",f"Brier {number(m['field_recognition_calibration']['brier_score'])}; ECE {number(m['field_recognition_calibration']['ece'])}"] for m in ocr['summary']]),
         '<p>ECE and Brier use raw scores on this small sample; neither fits a calibrated predictor. Rotated and blurred versions of the same layout are correlated. Field matches measure OCR plus the header parser.</p>']
        for m in ocr['summary']:
            parts+=['<h3>'+html.escape(m['model_id'])+' reliability bins</h3>',table(['Raw-score range','Fields','Mean raw score','Observed exact field agreement'],[
             [f"{b['from']}–{b['to']}",b['count'],number(b['mean_raw_score']),number(b['observed_field_match_pct'],'%')] for b in m['field_recognition_calibration']['bins']])]
    if summary:
        parts+=['<h2>Three insight models — measured current configuration</h2>',table(['Model','Valid output yield','Required-topic case confidence','Standard summary cases','Human decision confidence','Added-value confidence','Median / p95 elapsed','Sampled whole-GPU peak'],[
         [m['model_id'],f"{m['valid_output_pct']}% ({m['valid_outputs']}/{m['attempts']})",confidence(m['reference_case_confidence']),f"{m['standard_summary_reference_cases']}/{m['distinct_cases']}",confidence(m['reviewed_decision_confidence']),confidence(m['added_value_confidence']),f"{number(m['median_elapsed_s'],' s')} / {number(m['p95_elapsed_s'],' s')}",number(m['sampled_whole_gpu_peak_mib'],' MiB')] for m in summary['models']]),
         '<p>Required-topic confidence measures agreement with a frozen developer reference. It does not measure whether Glocomp accepts the recommendation. Human decision confidence needs all four review checks; added-value confidence also requires “AI helps more”.</p>',
         '<ul>'+''.join('<li>'+html.escape(s)+'</li>' for s in summary['warnings'])+'</ul>']
        parts+=['<h3>Evidence for each business use case</h3>',table(['Model / business use case','Required-topic case confidence','Human decision confidence','Added-value confidence'],[
          [m['model_id']+' / '+c['use_case'].replace('_',' '),confidence(c['reference_case_confidence']),confidence(c['reviewed_decision_confidence']),confidence(c['added_value_confidence'])]
          for m in summary['models'] for c in m['use_cases']])]
        for run in insights['results']:
            if run['phase']!='scored':continue
            case=next(c for c in insights['cases'] if c['case_id']==run['case_id'])
            parts+=['<article><h3>'+html.escape(key(run))+'</h3><p>'+html.escape(case['business_question'])+'</p>',
             '<p>Expected human review: '+html.escape(case['expected_human_decision'])+'</p>',
             table(['AI result / status','Standard summary from the same snapshot'],[['; '.join(o['fact']+' '+o['suggested_action'] for o in run['result']['observations'])+' ['+run['result']['source']+']','; '.join(o['fact']+' '+o['suggested_action'] for o in run['standard_baseline']['observations'])]]),'</article>']
        controls=[r for r in insights['results'] if r['phase']!='scored']
        parts+=['<h2>Warm-up and negative controls</h2>',table(['Model','Phase','Result','Elapsed','Inference attempted'],[[r['model_id'],r['phase'],r['result']['source'],number(r['result'].get('elapsed_ms',0)/1000,' s'),r['result'].get('attempted')] for r in controls]),
         '<details><summary>Run provenance</summary><pre>'+html.escape(json.dumps({k:v for k,v in insights.items() if k not in ['results','cases']},indent=2))+'</pre></details>']
    else:parts+=['<h2>Three insight models</h2><p>Not run in this environment. Run the optional Colab business evaluation before claiming new T4 results.</p>']
    parts+=['<h2>Acceptance and next steps</h2><p>Review all three models on the same cases. Keep the standard summary if AI provides no demonstrated extra value. Agree the case mix, minimum evidence, confidence threshold and response deadline with Glocomp before a held-out client evaluation. Record actual follow-up completion and review time separately to establish operational benefit.</p></html>']
    return '\n'.join(parts)

def main():
    p=argparse.ArgumentParser();p.add_argument('--ocr');p.add_argument('--insights');p.add_argument('--reviews');p.add_argument('--reference',default=str(Path(__file__).with_name('business_reference.json')));p.add_argument('--output',required=True);a=p.parse_args()
    output=Path(a.output);output.mkdir(parents=True,exist_ok=True)
    ocr=json.loads(Path(a.ocr).read_text()) if a.ocr else None
    insights=json.loads(Path(a.insights).read_text()) if a.insights else None
    reviews=list(csv.DictReader(Path(a.reviews).open(newline=''))) if a.reviews else None
    if insights and insights.get('reference_sha256') and hashlib.sha256(Path(a.reference).read_bytes()).hexdigest()!=insights['reference_sha256']:
        raise ValueError('Reference file differs from the rubric frozen before this benchmark. Restore that version; do not change the scoring criteria after seeing outputs.')
    summary=business_scores(insights,json.loads(Path(a.reference).read_text()),reviews) if insights else None
    if summary:
        (output/'insight-business-summary.json').write_text(json.dumps(summary,indent=2))
        with (output/'insight-comparison.csv').open('w',newline='') as f:
            rows=[{k:v for k,v in m.items() if not isinstance(v,(dict,list))} for m in summary['models']]
            if rows:w=csv.DictWriter(f,fieldnames=list(rows[0]));w.writeheader();w.writerows(rows)
        template=output/'business-reviews.csv'
        if not template.exists():
            with template.open('w',newline='') as f:
                w=csv.DictWriter(f,fieldnames=REVIEW_COLUMNS);w.writeheader()
                for run in insights['results']:
                    if run['phase']=='scored' and run['result']['source']=='ai':w.writerow({'review_key':key(run),**{k:run[k] for k in ['model_id','case_id','repetition']},'sample_origin':'synthetic'})
    (output/'Business_Evaluation_Report.html').write_text(make_html(ocr,insights,summary))
    print(output/'Business_Evaluation_Report.html')

if __name__=='__main__':main()
