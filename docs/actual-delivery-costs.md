# Actual delivery costs — R035 / R041

Implemented locally on 3 November 2026 after agreement that Logistics records
the actual billed amount for each delivery attempt / DO and Management reviews
it separately from the estimate. This is manual recording, not invoice
verification, payment confirmation or automatic costing.

## Operational workflow

Open a request and expand **Actual delivery cost** under the relevant schedule.
Logistics enters an RM amount, optional invoice reference and optional notes.
Unknown amounts stay unrecorded; zero must be entered explicitly when confirmed.
For shared trips, enter only the amount allocated to this delivery, never repeat
the whole-trip invoice on each stop. The system does not guess an allocation.

There is one current total per schedule/attempt, not one per request. Split DOs
and retries have separate records; cancelled/failed attempts can retain billed
charges. No new attempt is created by entering a cost. Entry can be made on an
approved arrangement while open or closed, or its cancelled parent history;
it cannot bypass request approval. It does not modify the estimate, approval,
POD or delivery status, and does not send a new requester notification.

Only active Logistics accounts may create/correct costs. Existing operational
read access is retained for Management and Admin. Requester and Driver roles
cannot access the actual-cost endpoints. Management reporting remains limited
to Management/Admin. Costs are not added to driver pages or requester detail
payloads. A correction requires a reason and the current version; a stale or
concurrent correction returns 409 and must be reviewed after refreshing.

Every version retains amount, invoice reference, notes, reason, actor ID and
timestamp. History rows reject UPDATE/DELETE. The current value, immutable
history and configuration audit commit in one transaction. No delete/reset
endpoint is provided. Optional invoice/notes fields are replaced by the supplied
values on correction; the form prepopulates the current values.

## Management report definitions

Cost reporting uses the **requested delivery date** cohort, matching existing
request metrics. It includes the lifetime attempts of each scoped request,
even if an attempt was scheduled outside the reporting dates. Outsourcing-rate
analysis still uses scheduled start dates; these are different denominators.

- Main cost totals use PENDING/APPROVED requests, like existing request metrics.
- Known actual cost is the sum of recorded amounts, not an assumed final total.
  Missing amounts remain unknown; no recorded amounts produces null, not zero.
  Attempt coverage and unscheduled-request counts are shown alongside totals.
- Failed/cancelled attempts and retries on an eligible request remain included.
- A request is comparable only after recorded completion of the whole request,
  with an estimate and a cost for every historical/current attempt. Each request
  estimate is counted once regardless of its number of batches/DOs.
- Variance is **actual minus estimate**, restricted to that comparable subset.
  It is not a savings measure, an actual payment total or proof of overspending.
  Missing estimates, uncosted attempts, unscheduled requests and incomplete
  batches do not receive a variance.
- Charges on cancelled/rejected/draft parent requests are shown in a separate
  excluded-parent total and the detailed evidence, rather than silently lost
  or mixed into the eligible-request comparison. They do not create a variance.

Money is validated as plain nonnegative decimal strings (maximum
9,999,999,999.99 RM per attempt); calculations use exact cents. API IDs remain
strings and report monetary totals remain strings. Negative variances are
displayed correctly, including a difference smaller than RM1.

Report cost data and existing aggregates come from one SQL statement/snapshot.
A limit of 10,000 cost requests/attempts fails explicitly rather than returning
truncated totals. Cost corrections change the report reference; exporting an
older reference returns 409 until refreshed. Model prompts remain limited to
the existing aggregate topic candidates; invoice notes/customer details are
not sent to the AI service by this feature.

Both PDF and Excel include cost summary and definitions. Excel additionally
includes complete costs-by-request and costs-by-delivery/DO, invoice references,
notes, recorder and version. User-entered invoice references are literal cells,
not spreadsheet formulas. PDF remains a summary report, not an invoice archive.

## Schema, API and rollout

Additive migration **032_delivery_actual_costs.sql** creates
`delivery_actual_costs` and `delivery_actual_cost_history`. Earlier migrations,
existing estimates and completed delivery records are unchanged.

- `GET /api/schedules/:id/actual-cost`: Logistics/Management/Admin; current value
  and immutable history, read in a consistent statement snapshot.
- `PUT /api/schedules/:id/actual-cost`: Logistics only; JSON decimal-string
  `actual_cost_rm`, integer `expected_version` (0 for first record), optional
  `invoice_reference`/`notes`, required `change_reason` for later versions.

Only isolated local test schemas have received migration 032 in this work.
Business/demo databases and services have not been updated. Inspect migration
status, back up, and coordinate pending 028–032 with teammates before applying
the normal migration runner. This feature has not been committed or pushed.

## Verification and remaining work

Full backend regression: **236/236**. Frontend tests: **30/30**; lint/build
passed. Coverage includes role/deactivation enforcement, forged fields, exact
amounts, zero versus unknown, immutable history, optimistic concurrency,
transaction rollback, cancelled/retry costs, split DOs, missing estimates/costs,
date cohorts, protected real XLSX/PDF and stale-export rejection. Generated PDF
text was also checked for the cost summary and missing-data explanation.

Browser/client UAT remains pending: record a first invoice amount, correct it
with a reason, check Management read-only access/history, and compare a request
split into two DOs. Leave one DO unrecorded to verify no variance is shown, then
enter its cost after completion and verify the request estimate counts once.
Check an explicit zero, a billed failed attempt with retry, and PDF/Excel exports.

This does **not** complete the formal rate matrix, provider quotation workflow,
tracking-reference gaps, tax/currency conversion, actual invoice/payment
integration, shared-trip charge allocation, resource utilisation or invoice
attachments. R035 remains partial where those separate requirements apply.
