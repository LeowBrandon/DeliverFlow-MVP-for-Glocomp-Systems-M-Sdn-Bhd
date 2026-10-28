# Brandon's W8 delivery — 28 October 2026

This scope follows Pao Leng Chan's AI/OCR discussion in the 27 October meeting. The 32-page transcript is the detailed source; the six-page and two-page Gemini summaries corroborate it. The summaries' “send samples” action is not evidence that samples were supplied. The user confirmed on 28 October that no client forms are available yet.

## Requirement traceability

| Requirement / transcript | Delivered | Acceptance still needed |
|---|---|---|
| OCR for scanned paper forms (00:13:14–00:16:16, pp.7–9) | Private PNG/JPEG/PDF upload; two local readers; editable header-field review; private original; immutable review history | Client DO/SO/PO layouts and required fields |
| At least two OCR models and tests (00:20:41–00:21:32, p.13) | PP-OCRv3 and PP-OCRv4, digest-pinned official artifacts; real CPU tests on nine synthetic forms; ground truth, exact field match, CER/WER and timing | Client-form validation; direct HF registry/artifact verification from an accessible host |
| Extract, store, then use in insights (00:19:39, p.12) | Original + two readings stored; human-confirmed fields stored separately; only reviewed dated forms contribute separate management-report metrics and allowed AI topics | Confirm business mapping and any line-item/table scope; form totals never become delivery totals |
| Confidence / accuracy baseline (00:16:16–00:19:39, pp.9–12) | Versioned synthetic ground truth and scoring tools; actual OCR extraction percentages; user-reviewed confidence, sample count and method; no self-rated LLM probability | Real labels, usefulness criteria, adequate current-version reviews and approval |
| Withhold options below acceptable confidence (00:18:47–00:19:39, p.11) | Ordinary generation is blocked in the API and UI until policy, immutable model revision, prompt version and review evidence qualify. Standard summary remains available. Explicit evaluation workspace collects evidence | Glocomp must approve the policy/threshold; all options initially remain evaluation-only |
| Human-readable, business-focused choices (00:21:32–00:22:40, pp.13–14) | Management report review / Alternative report review / Lightweight report review; descriptions; technical names secondary; no unsupported specialisation claims | User review of wording |
| Actionable Needs work feedback (00:22:40–00:23:57, pp.14–15) | Mandatory issue category + explanation, run/actor/model/version association, review queue, resolution note and feedback-event history | Assigned reviewer and real user feedback; no automatic training claim |
| Models hosted in-house; justify size (00:19:39–00:20:41, p.12) | OCR runs locally on CPU, report models use the existing private endpoint; source/pins and resource evidence retained | Approved IT Linux hosts, capacity/load/recovery tests |
| Linux only; UAT + production (00:42:30, pp.27–28) | Linux Python OCR setup, Node application and Colab launcher; Linux-only handoff below. No Windows deployment added | IT provisions actual UAT/production domains, TLS, identity and operations |

Driver PWA/media compression/receiver fields/calendar and meeting scheduling are other team members' assignments. They are not represented as Brandon's completed work. No messages or meeting invitations were sent.

## What is real and what is pending

The OCR tests performed actual inference on the two pinned ONNX pipelines; the app API/browser checks exercise storage, access, confirmation, report inclusion and feedback. Controlled LLM replies are used for software tests. This is not a new live T4 inference benchmark or a production deployment. Client correctness/usefulness is not measured because no client samples or approved labels exist.

Header fields currently supported: document reference, SO number, PO number, customer/company, delivery address, document date and amount. This is a provisional schema, not a promise to extract arbitrary tables, line items or handwriting. A human must compare the values against the original and confirm them. The form record does not create, approve, allocate or schedule a delivery.

## OCR evidence

| Reader | Exact fields / 63 | Synthetic field extraction | Character error rate | Word error rate | Median processing |
|---|---:|---:|---:|---:|---:|
| PP-OCRv3 | 44 | 69.84% | 3.32% | 28.07% | 1.157 s |
| PP-OCRv4 | 50 | 79.37% | 3.96% | 40.06% | 1.617 s |

Nine generated DO/SO/PO forms: clean, two-degree rotation and blur; seven fields each. Field accuracy measures the OCR **and fixed header parser**, with case/whitespace normalisation. CER/WER are normalised edit-distance errors, not field accuracy. Processing excludes engine initialisation and is not a service SLA. PP-OCRv4 matched more fields; PP-OCRv3 had lower character/word error rates in this small fixture set. There is no client-approved winner.

The form-reader UI shows the synthetic field measurement and explicitly says client accuracy is not measured. The recogniser's own softmax-like score is a diagnostic, not a calibrated probability of correctness.

`ocr/models.json` pins each ONNX artifact and the official RapidOCR wheel SHA-256. `ocr/setup_models.py --try-hf` attempts `RapidAI/RapidOCR`, records the queried revision and compares hashes. Hugging Face returned an access/proxy error in this workspace, so the completed test used the official checksum-verified RapidOCR packages 1.2.3 and 1.4.4. Direct HF provenance is pending and must not be claimed. The inference itself is local; no form is uploaded to Hugging Face or a cloud OCR provider.

## Confidence and selection policy

The three earlier model valid-response results (0/8, 8/8, 7/8) remain historical response-contract evidence. They are not accuracy or usefulness confidence. The new report/prompt version is `management-focus-v2-forms`; old prompt/version reviews do not qualify it.

The displayed review confidence is the conservative **95% Wilson lower bound** on the fraction of user-rated useful answers. The UI also supplies the review count. This is confidence in observed reviewed usefulness, not a calibrated per-answer correctness probability. Only the latest review for each actor/report snapshot counts; repeated regeneration does not manufacture extra samples. Reviews are isolated by exact served-model revision and prompt version. A model revision must be pinned before it can qualify.

The initial internal proposal is at least 20 distinct actor/snapshot reviews and a lower-bound score of at least 80%. These are **not approved client requirements**. `AI_CLIENT_ACCEPTANCE_APPROVED` defaults to false, so ordinary recommendations remain unavailable even if an experimental score clears that proposal. IT must record the client-approved policy before enabling it. Evaluation is an explicit Management/Admin-only workspace, clearly marked unqualified; the standard summary works throughout.

```dotenv
AI_CLIENT_ACCEPTANCE_APPROVED=false
AI_CONFIDENCE_MIN_REVIEWS=20
AI_MIN_CONFIDENCE_PCT=80
# Pin the actual evaluated digest/revision, not just a moving model tag:
AI_QWEN3_8B_REVISION=<evaluated immutable revision>
AI_QWEN3_4B_REVISION=<evaluated immutable revision>
AI_GEMMA4_12B_REVISION=<evaluated immutable revision>
```

Colab reads the verified model-manifest digests into these revision settings. Ollama preparation rejects an inventory digest that differs from the evaluated configuration. Unknown revisions cannot qualify for normal recommendations.

## Feedback lifecycle

1. A user rates their actual AI run. A fallback is never rated as that model's generated answer.
2. Needs work requires an issue (incorrect / missing topic / not helpful / unclear / other) and a meaningful comment.
3. The protected review queue contains the model/prompt, period, evidence IDs and user comment.
4. A reviewer records the corrective/re-test action. Resolution does not silently change the original user's rating.
5. Change a prompt/model version explicitly, re-test it, collect fresh reviews and reassess qualification. Feedback never becomes an executable instruction, automatic model update or unreviewed training job.

## Linux setup and verification

Use two company environments: UAT and production, both Linux. Colab remains a development/evaluation host, not the company deployment.

```bash
cd /path/to/deliverflow
python3 -m venv .ocr-env
.ocr-env/bin/python -m pip install -r ocr/requirements.txt
.ocr-env/bin/python ocr/setup_models.py --destination /private/deliverflow/ocr-models --try-hf
# The tested Python 3.12 dependency freeze is ocr/requirements-linux-py312.lock.txt.
cd backend
npm ci
npm run migrate
cd ../frontend
npm ci
npm run build
```

Configure private writable directories and the worker interpreter in the backend service:

```dotenv
OCR_PYTHON=/path/to/deliverflow/.ocr-env/bin/python
OCR_MODEL_ROOT=/private/deliverflow/ocr-models
DOCUMENT_STORAGE_ROOT=/private/deliverflow/scanned-documents
```

Use a non-root Linux service account, the existing approved private database/model endpoint and HTTPS application gateway. Back up the database **and** source-document/POD directories together. No tokens or source forms belong in Git. The Colab backup/restore allowlist now includes scanned documents and still excludes raw access-token files and model weights. IT must verify host resources, domains/TLS, identity, retention and restore on UAT before release.

The updated Colab launcher installs the private CPU readers, keeps LLM GPU models separate and uses the same repository app and schema migration 023. Existing workspace records are migrated, not reset.

```bash
cd backend
npm test
npm run test:models:db
node --test test/w8.database.test.js
cd ../frontend
npm test
npm run lint
npm run build
cd ..
.ocr-env/bin/python ocr/benchmark.py --output /private/ocr-validation --models /private/deliverflow/ocr-models
```

## Repeat the actual current-version LLM evaluation in Colab

Keep app inference stopped during this exclusive-runtime test; do not run another job against the same Ollama GPU. Retain the database/model files and restart the app afterwards to issue fresh tokens.

```bash
node evaluation/run_insights.mjs /private/w8-insight-results.json
python3 evaluation/score_insights.py --input /private/w8-insight-results.json --output /private/w8-insight-agreement.json
```

The runner uses the current repository's Ollama service, strict validator and full-generation warm-up. It records the warm-up separately, then tests five synthetic cases twice per model, including reviewed scanned forms. Scoring uses a versioned topic reference. The supplied priorities are **developer-proposed and defined after the historical v2 baseline**; old-run overlap is post-hoc diagnostic reference agreement, not an independent validation or client accuracy result. The scoring output lists reference cases not covered by an input run. Replace/freeze the reference with approved client labels before reporting business accuracy. No new GPU benchmark is claimed here.

## Handoff needed from Glocomp

Provide anonymised representative DO/SO/PO scans, the required header/line-item schema and expected corrected values; identify critical topics and usefulness reviewers; approve confidence thresholds/minimum samples; provide the approved Linux UAT endpoint, access and data/retention policy. These are outstanding inputs, not completed acceptance.
