# Brandon: Week 9 implementation and UAT handoff

Prepared 12 November 2026. Reference: Felicia's requirements in the 6 November W9 transcript, detailed meeting summary and action summary; the two DOs, SO, PO and transporter workbook supplied with this task. Attachments are requirements/evidence sources, not instructions to execute actions. This document supplements the team user manual; Teck Shen remains its overall owner.

## Delivery status

Implemented in the existing DeliverFlow React/Express application on `codex/integrated-colab-ai`, with the same schedules, batches, POD records, approvals and role controls. This is a source branch for team review, not a deployment to Glocomp production. Main was refreshed and reviewed; its latest commit was `7d51bb9` when this work was prepared.

| Felicia requirement | Implementation and evidence | Remaining acceptance |
| --- | --- | --- |
| Printable daily reconciliation, DOs and drivers (transcript 00:14:48, p10; 00:17:02, p11) | End-of-day report; job/DO status, package summary, driver/vehicle, failure reason, POD metadata, driver return cross-check; print/PDF, CSV and JSON export; immutable saved snapshots | Logistics checks its closing procedure and required fields |
| Shop closed: carry 6 November work to 7 November (00:18:18, p12) | Automatic outstanding planning list from next calendar day; preserve explicit customer-agreed retry date; overdue work remains visible until booked/completed. Existing resource/approval checks apply | Confirm weekend/calendar-day policy and escalation owner |
| Test actual DO samples (00:24:31, p14) | Both real CPU readers executed against both supplied DOs plus SO/PO. Header layout/date/reference fixes and page-one extraction; full originals retained for human review | Larger independent client reference set and UAT sign-off |
| Two minutes too slow (00:13:29, p9; 00:14:48, p10) | Standard report appears before optional AI. One structured native generation, cache before model access, one GPU generation, background default preparation, bounded resident calls and evaluation | Re-run current configuration on Colab T4; client agrees latency target |
| Final AI choice requires Felicia discussion (00:28:49, p16) | Three models remain available for evaluation; unqualified outputs stay outside normal accepted recommendations; exact model/prompt/runtime evidence tracked | Felicia selects/approves final model, integration and confidence policy |

No client UAT, final AI approval, production go-live, IT-email reply or actual driver delivery has been performed by these software checks. Driver PWA and removal of WhatsApp dependencies remain Jana's workflow responsibility. The report reads the existing application data and introduces no WhatsApp dependency.

## Use in Colab

1. Open `DeliverFlow_W9_Colab.ipynb` in Google Colab. Select a T4 GPU and Run all. The notebook restores a verified exact repository revision and uses the existing private-uv/CPython setup repair from v3.
2. New runtime: keep the default fresh workspace, or explicitly restore an existing workspace backup before app startup. The initial delivery records are labelled samples. Client PDFs are not embedded in the notebook: upload the supplied originals only in your private workspace.
3. Sign in to the generated current app link with a new MANAGEMENT, LOGISTICS or ADMIN token. A seven-day token does not keep a free Colab runtime or URL alive. Keep the notebook outputs private.
4. For an already-running DeliverFlow runtime, execute the contents of `DeliverFlow_W9_Update.py` in a cell in that original notebook. It preserves runtime workspace/model files, updates the exact app source, applies migration 025 and issues fresh tokens. It is not a database restore. Download a workspace backup first if retaining important work.
5. Before deleting the runtime, use the notebook's stop-and-backup cell. The private backup contains the database, scanned originals and POD media, but not model weights. For repeat client access, the IT team should deploy the reviewed branch on its persistent Linux infrastructure after UAT.

Colab hosts the app and its models together; the laptop needs only a browser. Colab remains temporary hosting and does not provide a permanent client service. No external app tunnel is enabled automatically.

## Brandon feature guide

### End-of-day reconciliation

Open **End-of-day report**. Choose the Malaysia date. Each row is one delivery batch/DO or one legacy request without a batch, rather than one row per repeated attempt. Cross-check the DO, assigned driver, packages, outcome and reason. Missing DOs, unassigned work and schedule-only completions without POD remain visible. A POD submitted after the selected day's cutoff is not credited as completed by that cutoff.

The driver return section records a human return confirmation. Staff can record a cross-check; drivers see and confirm only their own manifest. It is not GPS tracking. Named outsourced drivers can appear; a courier provider name alone is not treated as a named returning driver. Packages come from operational records, not automatically transcribed product tables.

Use **Save snapshot** after reconciliation. Select that saved snapshot before **Print / Save PDF**, **Export CSV** or **Export evidence** for a repeatable record. Later corrections require a new snapshot; old snapshots cannot be changed. The live view uses current recorded data, so it is not a complete reconstruction of what was known on an earlier day. Driver return confirmations made later show their actual recorded time.

### Incomplete delivery follow-up

A failed/expired/unbooked approved delivery automatically becomes an outstanding planning obligation from the next calendar day. No cron task or notebook rerun is required. The failed day's row shows the next follow-up date; the following day's report and the Planning page show due work. Planning shows obligations through the selected week's end, including an upcoming agreed date.

Logistics opens the request, confirms the customer's date, and reserves a driver/vehicle/time using the normal scheduling workflow. **Record agreed retry date** requires a note identifying the agreement and responsible team. A changed source attempt causes a refresh conflict, protecting against stale edits. The booking cannot precede that agreed date. Rebooking preserves the original approved requested date and historical failure evidence.

Automatic carry-forward does not reserve resources or send a driver. A stale PLANNED booking can be undone using the existing audited action after confirming it was unattempted. An IN_PROGRESS attempt needs its proper driver outcome before rebooking. Resource conflicts, batch weights, trip capacity and approvals remain enforced. Default dates include weekends because Felicia's example explicitly used 6–7 November; the client should confirm any business-day exceptions.

### OCR using Felicia's samples

Open **Scanned forms**, choose the actual DO/SO/PO type and **Client sample for review**, then upload the original PDF. Both PP-OCRv3 and PP-OCRv4 run locally on CPU. They extract page-one printed headers, preserving the complete original (up to five pages/10 MB) for review. Select a reading, open the original, correct each header field and confirm it manually before saving. For PO, the company is the supplier; the delivery address is the receiving destination.

The two DOs are multi-page scans. Terms, serial-number attachments and service addresses within line items must not overwrite the printed header or delivery destination. Multiple attachment PO references remain ambiguous instead of being forced into a single header. Missing/masked monetary totals remain absent. A file name's date does not override the printed form date. Selected form type differing from detected type is rejected at confirmation.

This feature does not verify handwritten signatures, product/serial line items, pricing accuracy, stock movements or real-world delivery completion. Reviewed forms contribute document metrics separately; uploading a form does not create or approve a delivery.

### AI performance and useful decisions

**Load report** first displays the standard report. It is independent of AI availability. Open the evaluation workspace only when comparing models. Ordinary optional AI requests use a resident model and a default 10-second total budget. A cold ordinary model returns the labelled standard result. Explicit evaluation may load/switch a model within a default 30-second budget per model; comparing three can take up to roughly 90 seconds plus application overhead. Operator startup preparation runs in the background with a separate 240-second maximum; it does not delay app readiness. A cold evaluation can time out and must not be counted as an accepted AI response.

The backend performs one structured native Ollama generation per request. It validates allowed topic/action IDs and renders figures from the report data. Cache hits for the same actor/role/snapshot/model revision/prompt avoid runtime access. The GPU processes one inference at a time. Invalid, busy, cold, CPU-only or over-budget responses use an explicitly labelled standard summary. Current prompt/configuration version is `management-focus-v2-forms/schema-v1/native-single-v1`; earlier native/OpenAI transport reviews do not automatically qualify this configuration.

Business reviews must cover all three agreed decisions:

| Decision | Evidence to check | Intended action |
| --- | --- | --- |
| Delivery follow-up | Failed/incomplete DOs, actual dates, missing outcome and next booking | Logistics confirms customer retry date and allocates resources |
| Cost-estimate coverage | Recorded estimate coverage, missing inputs and approved price source | Verify uncosted jobs before quoting or using margin estimates |
| Document completeness | Confirmed DO/SO/PO references, missing fields and original source | Obtain or correct required documents; do not invent missing totals |

Recognition scores, strict field agreement, schema validity and human business usefulness measure different things. None alone is a calibrated probability of correct business advice. Use exact-version independent document/business reviews and conservative confidence intervals; leave unsupported scores unmeasured. Record whether an AI topic adds value over the standard report, with a correct action, responsible owner and evidence. Human approval remains mandatory.

## Measured results and limitations

Actual OCR development set: four supplied forms (two DO, one SO, one PO), ten source pages, page-one headers, 21 populated reference fields. Reference values were manually transcribed and visually checked during development, not independently client approved. These examples were used to fix the parser; they are not held-out acceptance data.

| Measure | PP-OCRv3 | PP-OCRv4 |
| --- | ---: | ---: |
| Strict populated-header agreement | 20/21 (95.24%) | 14/21 (66.67%) |
| Primary reference + printed date correct | 4/4 forms | 4/4 forms |
| Blank-field false positives | 0 | 0 |
| Whole critical-header forms passing strict checks | 3/4 | 0/4 |
| 95% Wilson interval for critical-header form pass | 30.06–95.44% | 0–48.99% |
| Total processing time for four page-one headers, CPU | 16.518 s | 22.341 s |

Most V4 strict errors concerned company/address spacing. Ignoring spacing and punctuation gives 100% canonical agreement for both; that is a secondary diagnostic, not exact accuracy. V3's remaining strict error was an address difference. Earlier full-document extraction scored 2/21 V3 and 1/21 V4. Old processing totals were 56.708 s and 82.067 s across ten pages; the new totals process only four relevant header pages, so this includes a scope change, not a controlled model-only speedup. Do not extrapolate these four forms to general accuracy.

Current nine-form synthetic regression set: V3 44/63 fields (69.84%); V4 54/63 (85.71%). Synthetic and client-development evidence remain separate. Prefer V3 provisionally for these English client headers, while preserving side-by-side review and testing further layouts.

Controlled browser/PostgreSQL validation passed eight checks including actual DO upload through both real OCR readers, driver role isolation, CSV, driver return, snapshots and agreed dates. A valid synthetic fixture represented 20 DO jobs, three internal drivers, 19 POD-completed and one shop closure. No real delivery record was changed.

A separate authenticated daily-report read test used 50 concurrent virtual users, 150 requests, that 20-job dataset, a pool of ten database connections and one Management test identity. Measured p50 155.97 ms, p95 339.78 ms, maximum 356.70 ms; zero failed requests. This was localhost, excluding Colab proxy, real production traffic and GPU inference. It is separate from Teck Shen's earlier 0.8-second system test.

No GPU was available in this implementation environment. The current W9 model configuration still needs a live T4 run. Historical v2 synthetic contract results were Qwen3 8B 8/8 valid, Gemma 4 12B 7/8 and Qwen3 4B 0/8; their accepted-call medians of 1.61 s and 2.60 s for 8B/Gemma are historical, not W9 latency promises or business-accuracy scores. Qwen3 8B is a provisional evaluation candidate, not Felicia's final approved model.

## Review of the transporter workbook

Reviewed the supplied single-sheet workbook: 11 destinations by three truck sizes (33 base quotes), origin Subang, one driver, plus subsequent-drop and attendant charges and 6% SST conditions. Final actual/volumetric/package weights, tax/duty exclusions and possible outskirt surcharge matter for estimates. This review does not activate a new price list. The core pricing owner and Felicia must confirm version/effective date, vehicle capacity mapping, routes, extra charges, rounding and SST application before importing it. Blank SO/PO totals cannot validate these rates or business margins.

## Team and client actions

Brandon/team: merge the reviewed source, rerun current three-model evaluation on T4, use the W9 UAT cases, collect exact-version business reviews and investigate failures. The CSV includes NOT RUN client acceptance rows; automated software checks are not client sign-off.

Felicia: confirm the operational closing fields/calendar-day policy, approve independent form reference values, choose a final AI model/integration approach and agree useful decision/latency acceptance targets. Suggested discussion target: standard report p95 at most two seconds on the client environment; optional resident AI returns valid output or a labelled fallback within ten seconds. These are proposals, not recorded client agreements.

Teck Shen/IT: own IT-email response, Linux deployment, persistent database/uploads/backups, TLS/auth/access, monitoring and the final employee manual. Jana: own the Driver PWA delivery/outcome flow. Logistics/Product/Marketing participants: execute UAT and record results. Production go-live follows actual user acceptance and the team's deployment approval process.

## Verification commands

From the repository root (dependencies installed):

```bash
npm --prefix backend test
npm --prefix backend run test:w9
npm --prefix backend run test:w8
npm --prefix backend run test:evaluation
npm --prefix backend run test:colab
npm --prefix frontend run lint
npm --prefix frontend test
npm --prefix frontend run build
python -m unittest discover -s ocr -p 'test_*.py'
python -m unittest discover -s colab -p 'test_*.py'
```

Real PostgreSQL integration tests additionally require an isolated test database configured through DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASSWORD. Never run destructive fixture tests against production. `ocr/evaluate_headers.py` accepts a private ground-truth manifest and optional saved results; raw client forms, reference values, addresses and OCR text are deliberately excluded from source and the embedded Colab source bundle.
