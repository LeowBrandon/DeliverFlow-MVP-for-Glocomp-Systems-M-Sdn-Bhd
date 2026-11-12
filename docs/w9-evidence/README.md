# W9 engineering evidence

Prepared 12 November 2026. See [Brandon's feature guide](../w9-brandon.md) for scope, sources and limitations.

- `browser-validation.json`: eight controlled browser/API checks against real PostgreSQL. Delivery data was synthetic; the OCR upload used one actual supplied DO and both real CPU readers. No live GPU model was tested.
- `report-performance.json`: 50 VU /150 authenticated daily-report reads over 20 synthetic jobs and three drivers. Localhost only, one test Management identity, pool size ten. Excludes Colab proxy, production scale and GPU inference.
- `ocr-header-development.json`: both real readers over four actual supplied forms, 21 populated fields each. Private references were visually checked during development; no independent client acceptance. Raw client files, values, addresses and OCR text are excluded. Canonical agreement is diagnostic, not strict exact accuracy. Confidence intervals concern whole critical-header documents, not individual recognition scores.
- `uat-acceptance.csv`: user acceptance scenarios. All client results start NOT RUN. Engineering checks do not constitute client UAT.

Final checks passed: backend unit/model/native-runtime tests; W9, W8 and business evaluation database tests; Colab token/control tests; frontend lint/tests/build; OCR header regression tests; 17 Colab helper tests; four evaluation metric tests. Scheduling/batch/POD/outsourcing integration suites were also executed on isolated PostgreSQL 17, including a corrected relative-date fixture to keep a shared-trip test from expiring. No production database was touched.

The current native single-generation model configuration requires a new Colab T4 benchmark and exact-version business reviews. Historical GPU measurements are not current W9 performance claims. Felicia's final model/integration approval and actual Glocomp UAT remain pending.
