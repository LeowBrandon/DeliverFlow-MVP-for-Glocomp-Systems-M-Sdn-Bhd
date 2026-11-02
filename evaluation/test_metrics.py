import copy,unittest
from metrics import wilson,calibration
from business_report import business_scores,make_html

class MetricsTests(unittest.TestCase):
    def test_confidence_and_calibration_do_not_invent_certainty(self):
        self.assertIsNone(wilson(0,0)['lower_95_pct'])
        self.assertAlmostEqual(wilson(20,20)['lower_95_pct'],83.89,places=2)
        self.assertEqual(wilson(0,20)['lower_95_pct'],0)
        c=calibration([(.99,0),(.99,1)])
        self.assertEqual(c['bins'][-1]['count'],2);self.assertGreater(c['ece'],.4)

    def fixture(self):
        result={'source':'ai','elapsed_ms':1000,'observations':[{'metric_id':'missing_estimates'}]}
        runs=[{'model_id':'model','case_id':'cost','phase':'scored','repetition':i,'result':result,'standard_baseline':{'observations':[{'metric_id':'missing_estimates'}]}} for i in [1,2]]
        return {'configuration':{'repetitions':2},'results':runs,'complete':True},{'client_approved':False,'cases':{'cost':{'use_case':'cost_coverage','required_metrics':['missing_estimates'],'expected_human_decision':'Complete estimates'}}}

    def test_repetitions_and_fallbacks_cannot_inflate_case_confidence(self):
        data,reference=self.fixture();m=business_scores(data,reference)['models'][0]
        self.assertEqual(m['reference_case_confidence']['total'],1);self.assertEqual(m['reference_case_confidence']['passed'],1)
        self.assertIsNone(m['reviewed_decision_confidence']['lower_95_pct'])
        data['results'][1]['result']={**data['results'][1]['result'],'source':'rules'}
        m=business_scores(data,reference)['models'][0];self.assertEqual(m['valid_output_pct'],50);self.assertEqual(m['reference_case_confidence']['passed'],0)
        data['results'].pop();self.assertEqual(business_scores(data,reference)['models'][0]['reference_case_confidence']['passed'],0)

    def test_human_usefulness_and_incremental_value_are_separate(self):
        data,reference=self.fixture();reviews=[]
        for i in [1,2]:reviews.append({'review_key':f'model:cost:{i}','sample_origin':'synthetic',**dict.fromkeys(['evidence_supported','relevant','actionable','safe'],'yes'),'baseline_comparison':'same','decision':'verify_data','action_note':'Ask the requesting team for missing estimates.'})
        m=business_scores(data,reference,reviews)['models'][0]
        self.assertEqual(m['reviewed_decision_confidence']['passed'],1);self.assertEqual(m['added_value_confidence']['passed'],0)
        reviews[0]['sample_origin']='client_sample'
        with self.assertRaises(ValueError):business_scores(data,reference,reviews)

    def test_report_renders_missing_human_scores_without_claiming_accuracy(self):
        data,reference=self.fixture()
        data['cases']=[{'case_id':'cost','business_question':'Is the estimate coverage sufficient?','expected_human_decision':'Complete estimates.'}]
        for row in data['results']:
            row['result']={**row['result'],'observations':[{'metric_id':'missing_estimates','fact':'Missing estimates: 6.','suggested_action':'Ask the responsible team for estimates.'}]}
            row['standard_baseline']={'observations':row['result']['observations']}
        report=make_html(None,data,business_scores(data,reference))
        self.assertIn('Not measured (0 reviewed cases)',report)
        self.assertIn('not client-approved business accuracy',report)
        self.assertIn('Standard summary from the same snapshot',report)

if __name__=='__main__':unittest.main()
