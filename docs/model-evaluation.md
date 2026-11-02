# DeliverFlow: confidence and business decision evaluation

Prepared 2 November 2026. Covers PP-OCRv3, PP-OCRv4, Qwen3 4B, Qwen3 8B and Gemma 4 12B in the existing DeliverFlow app. All three business priorities are included: delivery follow-up, cost-estimate coverage and document completeness. Client sample forms remain unavailable.

## Start in Colab

1. Upload **DeliverFlow_Business_Evaluation_Colab.ipynb** to Google Colab. Select a T4 runtime and run the setup cells. Keep the runtime connected. The setup selects supported Python 3.10–3.12 for OCR, installing private CPython 3.12.12 if the notebook kernel is 3.13. The kernel itself is unchanged.
2. Sign in to DeliverFlow as MANAGEMENT or ADMIN using the notebook's workspace token. Keep the token private. If the private Colab browser route fails, use the existing verified-link diagnostic controls.
3. In **Scanned forms**, label the source as **Synthetic test form**, upload a form, compare reader A/B and correct the fields against the original. Save the confirmed form. In the controlled benchmark ZIP, nine synthetic forms are available under `ocr/fixtures/`.
4. Open **Management reports**, select the dates containing your records, check **Open evaluation workspace** and load a report. Choose **Compare review options**. The same report snapshot goes to the three models sequentially.
5. For each output, select **Evaluate business usefulness**. Evaluate each of the three business questions, compare with the standard summary and record a concrete next action, responsible team and evidence. Select “No” when an output misses the relevant topic; a valid response alone is insufficient.
6. Open **Model evaluation**. The dashboard shows both readers against the same confirmed reference, all three report models, technical output yield, latency, decision-support confidence and added-value confidence. Refresh after recording new reviews; download the evaluation JSON for your evidence pack.

The uploaded W8 notebook stopped during OCR dependency installation; its traceback came from Python 3.13. The updated interpreter-selection path was checked with a real Python 3.13 process and successfully installed private CPython 3.12.12. The new notebook contains an exact committed app snapshot, including migration 024, rather than runtime source overlays.

The later uploaded Business Evaluation notebook exposed a second issue: its system `python3.12 -m venv` failed before pip was installed. A version check alone did not establish a usable environment. Setup now uses private CPython 3.12.12 with `uv venv --seed`, checks that pip is actually inside the environment, and rebuilds recognised partial environments. It does not rely on Colab's system venv/ensurepip packages. Child-process failures include the actual captured error and a private `setup-logs/` file. The complete dependency installation, artifact verification, both real OCR readers and a repeat setup have been checked from a Python 3.13 process.

The v2 upload then stopped at `Unexpected OCR environment tool version`. The old `python -m uv` launcher can choose a global executable before the private target's binary. This was reproduced with a private uv 0.9.7 package and global uv 0.12.23. v3 executes the absolute private `runtime/uv-tool/bin/uv` path, parses the semantic version while allowing official build metadata, and still rejects other versions. The detected path/output are saved in `setup-logs/ocr-tool-version.json`. Installation now also runs both real OCR readers on a synthetic image and checks the frontend build and backend syntax before printing `SETUP CHECKS PASSED`. It does not claim GPU inference was tested by those installation checks.

If setup already failed in your active notebook, download **DeliverFlow_Fix_Setup.py**, add a new code cell immediately after the failed installation cell, and run:

```python
from google.colab import files
uploaded = files.upload()  # Select DeliverFlow_Fix_Setup.py only.
if set(uploaded) != {'DeliverFlow_Fix_Setup.py'}:
    raise RuntimeError('Select only DeliverFlow_Fix_Setup.py')
exec(compile(uploaded['DeliverFlow_Fix_Setup.py'], 'DeliverFlow_Fix_Setup.py', 'exec'), globals())
```

Wait for **SETUP REPAIRED**, then continue with **Step 3 (optional restore)**, **Step 4 (models)** and **Step 5 (start DeliverFlow)**. The repair retains the current runtime's downloads and workspace directory, loads the exact fixed source revision and completes installation. Do not rerun the earlier source-loading cells afterward; those cells in the older notebook still select the old source. This repair is for installation failures before the app starts. If the runtime was deleted, use the fixed full notebook instead.

The app/model files and workspace database remain on temporary Colab disk. An access token does not extend the runtime lifetime. Back up the workspace before deleting a runtime. The new notebook can restore an existing workspace backup, including confirmed forms. Source changes are on the existing feature branch; this does not merge main or deploy company infrastructure.

## What the scores mean

| Measure | What it answers | What it cannot establish |
| --- | --- | --- |
| OCR raw recognizer score | How strongly the OCR reader scored the associated text line | Correct header extraction or client-form accuracy |
| Populated-field exact agreement | How many nonempty reference fields match after case/space/Unicode normalisation; monetary equivalents such as 100 and 100.00 match | Whole-document correctness, line items or handwriting support |
| Critical-document pass | Are all populated reference, customer, address, date and amount fields correct, with no unexpected values in reference-blank fields? | All optional identifiers being correct; those remain in per-field results |
| Critical-document confidence | Conservative 95% lower bound on the observed document pass rate | Calibrated probability that a new document is correct |
| OCR Brier / ECE | Whether raw line-associated field scores agree with field correctness on this sample; lower is better | A calibrated predictor, a suitable production threshold or generalisation from nine related synthetic forms |
| Valid AI output yield | Validated AI outputs divided by attempted uncached calls; failures remain failures | Correct topic priorities or useful business advice |
| Reference-case confidence | Lower bound on distinct synthetic cases covering the frozen required topics in **both** repetitions | Client-approved priorities or business usefulness |
| Decision-support confidence | Lower bound on reviewed cases passing evidence, relevance, actionability and safe interpretation | Success on unreviewed/fallback cases or realised business benefit |
| Added-value confidence | Lower bound on reviewed cases passing the four checks **and** judged more useful than the standard summary | Measured time savings, cost savings or operational improvement |

Confidence uses a 95% Wilson interval. The app displays the lower bound, pass count and sample count; the benchmark also records the upper bound. For example, 20 passes from 20 independent reviews gives a lower bound of about **83.89%**, not 100%. No reviews means **Not measured**. The word “confidence” never means an LLM's self-reported certainty.

The two OCR readers are grouped by model artifact hash, extraction pipeline/runtime fingerprint and source origin. The app deduplicates exact source hashes and compares both readings with one latest confirmed reference. Confirmed fields can still contain reviewer mistakes or anchoring bias; an independently checked reference is stronger evidence. Blank fields do not inflate populated-field agreement; unexpected values are counted separately. Related document variants remain correlated.

AI reviews are grouped by exact served model revision, prompt version, use case and source origin. The app counts one latest review per report snapshot/use case across reviewers. Regenerating the same report does not manufacture more independent cases. Similar changing snapshots can still be correlated. The controlled benchmark counts a case once only when both planned repetitions pass; repetitions measure stability.

Decision-review confidence is conditional on reviewed valid outputs. The separate valid-output yield exposes failures; reviewers must also check coverage and review bad outputs rather than selecting favourites. An unreviewed output is not an accepted output. Current availability gates continue to use the existing approved-policy/user-usefulness mechanism; the richer scorecards supply additional evidence and do not automatically approve a model or change a business policy.

## Business use cases and decisions

| Use case | Evidence available | Decision and responsible team | Limits / later outcome measurement |
| --- | --- | --- | --- |
| Delivery follow-up | Pending approvals, approved requests without a schedule, outstanding requests and past requested dates | Approvers review pending requests; Logistics reviews scheduling or verifies actual delivery status | No proof of lateness or cause. Later measure reviewer time and follow-ups completed, with actual delivery timestamps if available. |
| Cost-estimate coverage | Known estimated amount and missing estimate count | Requesting teams complete missing estimates; Management decides whether the evidence supports a budget discussion | Estimates are not actual spending. Later measure estimate-completion rate and review time; savings require real cost and comparison data. |
| Document completeness | Confirmed form counts, missing amounts and corrected header fields | Sales/Procurement/document owner checks whether missing values are expected before using records in reports | DO/SO/PO can refer to the same job. No unique-delivery, line-item, revenue or spend conclusion. Later measure correction effort and independently checked field error rates. |

The report models **select and order topics**. The backend calculates figures and renders approved action wording. They are not free-form forecasting, optimisation, causal analysis or financial models. An AI model must demonstrate better topic selection to justify inference cost over the standard summary; equally useful outputs provide no demonstrated incremental value.

Example: if 6 of 8 eligible requests lack estimates and the known estimate sum is RM 800, a useful review asks the requesting team for those 6 estimates before a budget conclusion. It must not call RM 800 actual spending or claim a saving. If the standard summary already provides that action, mark the comparison “Equally helpful”.

## Controlled performance run and report

In the new notebook set:

```python
RUN_OCR_EVALUATION = True
RUN_INSIGHT_EVALUATION = True
```

Run that cell after completing current app operations. It pauses the app, keeps Ollama and downloads intact, runs the models sequentially and restarts the app. Restarting rotates tokens; use the fresh sign-in box. The ZIP contains:

- `ocr/ocr-validation.json`, comparison CSV, nine labelled synthetic images and reference fields;
- `insights.json`: three models × five cases × two scored repetitions, plus separate full-generation warm-up and empty-data controls; per-run revision/configuration/timing and sampled whole-device GPU memory;
- `report/Business_Evaluation_Report.html`, `insight-business-summary.json`, `insight-comparison.csv` and blank `business-reviews.csv`;
- `evaluation-plan.json` and hashes identifying the case/reference files fixed before the run.

The benchmark uses the actual repository inference service, strict selection validator, context 4096, output limit 512, temperature 0 and sequential execution. Scored call timeout is 30 seconds; model load/preparation has its separate deadline and is included in end-to-end elapsed time. Warm-up failures are retained separately. App-side validation uses controlled AI responses only; it is not a live model-quality benchmark.

Read the HTML comparison before filling the CSV. Use `yes`/`no` for each check; `better`/`same`/`worse`/`cannot_judge` for comparison; `follow_up`/`verify_data`/`no_action` for decision. Keep run keys and synthetic labels. Upload the completed CSV with the next notebook cell to update the report **without rerunning models**. Human scores remain blank until somebody actually reviews them.

Run equivalent commands on a company Linux host:

```bash
python3.12 ocr/benchmark.py --output /private/evaluation/ocr --models /private/ocr-models
node evaluation/run_insights.mjs /private/evaluation/insights.json
python3 evaluation/business_report.py --ocr /private/evaluation/ocr/ocr-validation.json --insights /private/evaluation/insights.json --output /private/evaluation/report
python3 evaluation/business_report.py --ocr /private/evaluation/ocr/ocr-validation.json --insights /private/evaluation/insights.json --reviews /private/evaluation/completed-business-reviews.csv --output /private/evaluation/report
```

Stop app inference during the controlled run. Keep private Ollama running with all three selected models already downloaded. These commands do not download client records or insert benchmark reviews into the app database.

## Measured OCR findings from this update

Actual CPU inference, 9 synthetic forms, 7 populated header fields/form; the same generated layouts with clean, rotated and blurred variants. These measurements are separate from client-form accuracy and GPU insight-model performance.

| Reader | Exact fields | Critical documents | Document pass rate | 95% interval for critical pass rate |
| --- | --- | --- | --- | --- |
| PP-OCRv3 | 44/63 = **69.84%** | 1/9 | 11.11% | 1.99%–43.50% |
| PP-OCRv4 | 50/63 = **79.37%** | 4/9 | 44.44% | 18.88%–73.34% |

PP-OCRv4 matched more header fields on these fixtures. Neither reader has demonstrated sufficient whole-document reliability to remove human checking. The report contains CER/WER, field-specific errors, timing and calibration bins. A high raw recognizer score can accompany a wrong or missing header value, especially where labels and values are parsed incorrectly.

New live T4 results for the three insight models **have not been run in this workspace**, which has no GPU. The previous v2 validation measured format validity on older configuration, not these new business scorecards. Do not re-label historical 8/8, 7/8 or 0/8 output counts as current business accuracy or confidence.

## Glocomp acceptance plan

1. Obtain permission to use representative DO/SO/PO samples; independently check reference fields. Include different client layouts, blank fields, scan quality and realistic language/handwriting where relevant. The current parser supports header fields only.
2. Separate development/calibration material from a held-out acceptance set. Group the same source form/layout variants and related time-period reports together to avoid leakage. Freeze the reference, prompt, artifact revisions and scoring policy before evaluation. Use the manifest template in `evaluation/client_ocr_manifest.example.json` for labelled forms.
3. Have Pao Leng/Glocomp approve the required business topics/actions, case mix, useful-output criteria and acceptable response time. A reasonable **discussion starting point** is at least 20 distinct client cases per use case per model and a conservative useful-output lower bound of 80%; this is a proposal, not an approved criterion. Broaden the sample when errors or case diversity require it.
4. Compare both OCR readers on the same sources and all three insight models plus the standard summary on the same snapshots. Use blinded output labels where practical. Include every failure, missing read and negative control. Select on usefulness, added value, review effort, latency and hardware cost together.
5. Keep human confirmation and operational approval gates. Select no AI option if none meets the approved policy or the standard summary is equally useful at lower cost. Demonstrate actual benefits later by recording baseline versus assisted reviewer time and resolved follow-ups; do not infer savings from confidence alone.

No client forms, business labels, acceptance threshold approval, current live T4 benchmark or proven operational outcomes were supplied or invented. No automatic training, deployment or operational record changes are caused by evaluation.
