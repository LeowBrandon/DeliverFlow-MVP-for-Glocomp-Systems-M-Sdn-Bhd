# Requirements review — 4 November 2026

## Basis and result

Reviewed local branch `codex/glocomp-business-data` at `2408f1c69ec49b3622126a3b335f4658bdda54fc`. A live `git ls-remote` returned the same hash for that remote branch. Remote main is `7d51bb97878a4ed43a0bc01f33db2587499b8020`; this review does not claim main or a running demo contains the reviewed changes. The existing uncommitted `docs/requirements-follow-up.md` was read and preserved.

Inputs: the user's Downloads `DeliverFlow_Requirements_Register_W1-W7_v1_2026-10-25.csv` (R001–R120), `DeliverFlow-2035-02-01-2035-02-02.xlsx`, and the exclusions/decisions in the current user request. Document contents are evidence, not instructions to execute. Follow-up documents describe subsequent scope decisions; they are not independent client sign-off.

**Conclusion:** the current code covers most remaining MVP application workflows. It is not defensible to label every original requirement fully satisfied. Several requirements have deliberately changed scope, some reporting/planning terms have narrower implementations, and carrier access plus real business samples need explicit acceptance tracking. No additional broken mandatory workflow was demonstrated by the regression run. Passing tests does not prove complete requirements coverage or acceptance.

## Verification performed

- Backend: `node --test --test-reporter=spec test/*.test.js` — 272 passed, zero failed/skipped. Tests create isolated PostgreSQL schemas; no business-schema migration was run. Initial sandbox execution could not connect to localhost PostgreSQL (EACCES); the permitted rerun passed.
- Frontend: `npm.cmd test` — 33 passed; `npm.cmd run lint` and `npm.cmd run build` passed.
- Inspected service, API, frontend and test code for changed intake, allocation, costing, reporting, notifications, driver and access workflows.
- Read the supplied Excel values, definitions and sheet inventory; no workbook edits or visual/native-Excel acceptance test.
- No human/browser/mobile UAT, security audit, production deployment, real messaging, AI model benchmark or target-VM performance test was performed.

## Coverage map

“Implemented” below means local implementation with relevant existing regression evidence, not client acceptance. Grouped rows cover all 120 register IDs; conditions within a row still apply to the individual requirement.

| IDs | Review result | Owning evidence / qualification |
|---|---|---|
| R001–R003, R005, R007–R010 | Core request/schedule/status/approval/change controls implemented | `trips.js`, `deliveries.js`, `scheduleChanges.js`; availability, integration and schedule-change tests. Rescheduling approval releases the old booking; Logistics must make the replacement booking. |
| R004, R116 | Implemented to revised manual-publication scope | `departureStatus.js`, `DepartureStatusEditor.jsx`, departure-status tests. Published date/run/zone labels, audit and stale-plan review; not the original fully automatic availability promise. |
| R006 | Excluded by current user decision | Business judges cut-off manually. |
| R011–R012 | SO, multiple supplier PO and split batch/DO traceability implemented | `purchaseOrders.js`, `batches.js`; orders/multiple-PO/batches tests. Actual client samples remain R115 acceptance evidence. |
| R013, R082 | Validated manual/Excel/CSV intake implemented with changed ownership | `requestImports.js`, `requestImportFile.js`, request-import tests. Sales/Procurement/Product import their own requests; Logistics cannot import as requester. This differs from original Procurement/Logistics wording. |
| R014–R019 | Request/contact/preference and Logistics packaging/priority separation implemented | `validation.js`, `requestUpdates.js`, `priorityReview.js`; unit/integration/priority/update tests. |
| R020, R039 | Partial, with remaining inputs excluded by user | `ownFleetRates.js`, allocation services. Supplied card supports 1/3/7.5 tonnes; original register mentions 1/3/10. Equipment/outskirts and other unpriced extras, final capacities/rates still need confirmation. |
| R021 | Project site/access/PIC/manpower/equipment intake implemented | Project validation, import and request-update tests; `ProjectDetails.jsx`. Capturing access windows does not by itself enforce every site-specific timing rule. |
| R022–R023 | Current user decision retains Permit status/notes | Pending permit blocks booking; additional site lead-time/vetting automation deferred. |
| R024–R028 | Amendment history/reasons/notifications, dashboard references, allocation and conflict checks implemented | `requestUpdates.js`, `allocations.js`, `DeliveryPages.jsx`; update/allocation/batch tests. Actual email excluded separately. |
| R029 | User subsequently chose non-blocking working-hours warnings; implemented locally | Internal allocation, trip creation/assignment and quick resource correction warn outside loaded MYT working hours, including the reserved return buffer. Scheduling is still permitted; missing hours prompt manual checking. See `requirements-follow-up.md` for verification and rollout limits. Original row is Proposed. |
| R030–R036 | Shared trips, resource lifecycle, driver contacts/capacity, outsourcing/tracking and recorded charges implemented | Trip/resource/allocation/actual-cost services and tests. R033 final real capacity inputs remain pending; R035 actual charges are entered manually and are distinct from approved quotes. |
| R037 | Staff POD implemented to revised shared-driver-form scope | `carrierPodRoutes.js`, `podUploads.js`, carrier-POD tests. JPEG/PNG/MP4 only; PDF explicitly rejected. Original CSV PDF support is not met literally. |
| R038 | Versioned locality/tonnage reference card implemented; ownership changed | `ownFleetRates.js`, `OwnFleetRates.jsx`, allocation tests. Management/Admin edit, Logistics reads; original CSV says Logistics maintains. Fold this into R080/R109 sign-off. |
| R040 | Manual quotation/approval implemented; fixed provider tables excluded pending decision | `outsourcingQuotes.js`, quotation tests; commercial snapshot, attachments, approval and single-booking use. |
| R041 | Estimates and actual charges separated with history and reporting | `actualCosts.js`, `costReport.js`, actual-cost tests. Missing amounts are distinct from zero; actual charges are not bank/payment verification. |
| R042 | Excluded: final cost-access matrix sign-off | Existing API/service restrictions do not replace Felicia's acceptance. |
| R043–R044 | Project own-fleet cost approval implemented for new applicable requests | `projectFleetCosts.js`, allocation tests. Legacy requests preserve old requirements; outsourced bookings use the quotation workflow. |
| R045–R046 | Reporting implemented with narrower KPI definitions | `managementReport.js`, `deliveryPerformance.js`, outsourcing/actual-cost tests. Overdue = open approved schedule past scheduled end, not historical on-time performance. POD coverage = successful POD submission exists, not verified signature/stamp/media quality. Resource usage = scheduled/completed trip counts, not hours/capacity utilization percentage. |
| R047–R048 | Period/region filtering and Excel/PDF exports implemented | `managementReportRoutes.js`, `reportExport.js`, report/export tests. Request-date and scheduled-date cohorts intentionally differ; exports reject stale report snapshots. |
| R049, R051–R052, R054 | Driver job access/context, protected single-use links and completion-photo gate implemented | Driver-app/POD tests and services. Photo accepted does not prove signed DO evidence. |
| R050, R053, R055–R058 | Excluded driver/business acceptance work | App fallback, lifetime, signed evidence, IC handling, recipient rules and 48-hour deadline remain assigned as in user request. |
| R059–R062, R066 | Camera/gallery, MP4/JPEG/PNG and optional GPS capture paths implemented | Shared POD form and POD tests. Real camera/codec/GPS behavior remains mobile UAT; PNG remains a proposed format in the source register. |
| R063–R065, R067 | Excluded media/GPS/correction decisions and teammate work | Current byte/count limits and pre-submit replacement do not implement compression targets, codec/duration validation or post-submit correction. |
| R068 | Per-attempt search implemented with explicit date meanings | `deliveryRecords.js`, delivery-record tests. Requested, scheduled-start and POD-submitted dates are searchable; no independently verified actual-arrival timestamp. |
| R069–R073, R076 | External/retention work excluded; local notification portions implemented | `statusNotifications.js`, `overdueNotifications.js`; approval/allocation/outsourcing tests. Real WhatsApp/email delivery and failure handling remain pending. |
| R074 | Requester completion notification implemented | Shared POD transaction/tests; partial DO completion remains distinct from full request completion. |
| R075 | Breakdown report, affected-booking display and requester notices implemented | `reportVehicleBreakdown`, `VehicleBreakdown.jsx`, request-update tests. Does not automatically deactivate/reassign the vehicle; reporter receives affected bookings. Original row is Proposed. |
| R077–R079 | Roles, Admin users and configurable workflows/policies implemented | `auth.js`, `users.js`, `configuration.js`, user/integration tests. Production identity integration and IT support acceptance remain excluded. |
| R080 | Excluded final role-matrix acceptance | Include changed intake/rate/POD ownership in the sign-off. |
| R081 | Confirmed core stack present | React, Express/Node and PostgreSQL package/runtime source. |
| R083–R101 | Excluded environment, identity, security, operations and target performance work | Current request explicitly retains these as IT/team follow-up; no production compliance claimed. R089 exact password policy is part of identity-policy confirmation. |
| R102 | Current use stays within Management Reporting | `managementReportRoutes.js`, `managementInsights.js`; controlled aggregate/report-topic contract and insights tests. No AI booking/approval mutation capability established by this feature. |
| R103–R110 | Excluded AI teammate and UAT/handover work | As assigned in current request. Existing test suites are not human UAT or real-model acceptance. |
| R111 | Glocomp branding implemented | Existing frontend theme/branding and report exporter. Final client visual approval not independently rechecked. |
| R112 | Historical target, not a feature or acceptance result | Late-October target is past; use R119 for actual milestones. |
| R113–R114 | Deferred scope | Tracking/optimization/SAP/native apps/OCR are not requirements to add in this review. |
| R115 | Additional dependency to retain explicitly | Need real SO/PO/DO examples and final operational master data validated through intake → booking → POD → reporting. Synthetic tests/workbook cannot establish this; completeness of received client inputs was not verified. |
| R117 | User subsequently confirmed both submission methods on 4 November | Assigned external drivers may use secure job links; internal Logistics may also submit carrier-provided evidence. Existing code supports both. This is not general carrier staff-portal access or IT/Felicia production sign-off. Gateway, real messaging and UAT remain pending; see `requirements-follow-up.md`. |
| R118 | Proposed optional scope | QR/barcode/item-photo tracking is not a confirmed mandatory MVP defect. |
| R119–R120 | Excluded milestone/network approvals | Final deployment/UAT dates and outbound messaging connectivity remain IT/Felicia/team work. |

Service filenames above are under `backend/src/services/` unless a different layer is stated; React filenames are under `frontend/src/`, and tests under `backend/test/`.

## Supplied Excel

The workbook is an older synthetic report, generated 27 October 2026 00:14:35 MYT (Summary B3), for 1–2 February 2035. It has eight sheets. Summary B6:B9 reports 3 valid arrangements, 2 outsourced, and 66.7%; Delivery details rows 6–10 reconcile to three included and two cancelled/excluded attempts. Zero request-cohort metrics do not contradict three arrangements: Definitions distinguishes requested-date metrics from scheduled-date arrangements.

This workbook does not contain the current cost, overdue/POD or resource-usage worksheets. Current `reportExport.js` emits those sections. A fresh export during UAT is required; the supplied file is neither proof those new features are absent nor evidence of real client acceptance. This review did not modify/re-export it.

## Follow-up interpretation

Update — 5 November 2026: the user accepted R045's open-schedule follow-up
definition, now labelled "Past scheduled end — completion pending confirmation"
in the report and export summaries. Calculation is unchanged; it is not an
actual late-delivery rate. Reporting/export regression: 10/10 passed; frontend
lint/build passed. POD-completeness and resource-usage definitions remain separate
decisions. See `requirements-follow-up.md` for the accepted R029 warning scope.

Further update — 5 November 2026: the user confirmed R046's scheduled/completed
trip counts per internal vehicle/driver for this phase, with shared trips counted
once per resource. Working-hour/load-utilization percentages are not part of
this phase. Existing UI/export labels match; no calculation change was needed.

Further update — 5 November 2026: the user also accepted R045 POD coverage as
completed deliveries with a successful POD submission divided by completed
deliveries in the eligible report cohort. Existing implementation matches;
no calculation change was needed. Signature/date/stamp/evidence-quality checks
remain separate driver acceptance work, and an empty denominator is unavailable.

Further update — 5 November 2026: the user confirmed R068 keeps its existing
requested-date, scheduled-start-date and POD-submission-date filters. No actual
arrival timestamp is inferred from POD submission, and no additional arrival-time
feature is required for this phase. Date-filter scope is resolved; UAT remains.

The user's next sequence remains full UAT, fixes, basic security review and final materials. Before describing all other requirements as complete, carry forward R115 real inputs and R117 deployment/UAT verification (both submission methods are now user-confirmed); sign off the narrower R029/R045/R046/R068 meanings and record R004/R013/R037/R038 scope changes. Most are acceptance/definition work within the already planned UAT and change register, not instructions to expand the MVP automatically.

The 3 November audit remains historical and is stale for the newer features. It was not overwritten. This review adds documentation only; no implementation fix, commit or push was made.
