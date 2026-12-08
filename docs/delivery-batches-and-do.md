# Delivery batches and DO numbers

## Agreed behavior

Sales submits one request with SO (required), PO (optional), customer, destination
and estimated shipment weight. Logistics records packaging and reviews priority;
all required approvals must finish before creating a delivery batch plan.

One approved request can have multiple batches. Logistics enters the actual DO
number, package counts, allocated weight, target date and Normal departure for
each batch. The system does not generate a real business DO or change SO/PO.
Each batch can use Internal transport, an existing shared trip, or the existing
Outsourced transport flow. Batch dates may differ from the requested date without
restarting approvals when customer, shipment and destination stay unchanged.

Example: 10 boxes, 10 kg → batch 1: 6 boxes / 6 kg / DO-001; batch 2: 4 boxes /
4 kg / DO-002. Completing batch 1 means **Partially completed**. Only completing
both batches makes the whole request **Completed**. Approval remains a separate
status, so an approved request need not be fully delivered.

## Safety and quantity accounting

- Only Logistics can define/revise unused batch plans and DOs. Existing planning
  roles may allocate resources against a saved batch; no approval bypass added.
- All package-type quantities must be allocated exactly once, with at least one
  package per batch. Each row carries its original package-type index, dimensions
  and per-package weight to distinguish otherwise similar package types.
- Batch weights must sum exactly to the approved estimated shipment weight and
  cover package gross weight. If the estimate is insufficient, correct that same
  request and complete its approval cycle before planning. No fabricated capacity.
- Shared trips consume this batch's weight and one stop, not the entire request's
  weight. Exclusive reservations retain full-vehicle conflict semantics. Vehicle
  capacity editing uses batch weights too.
- A batch has at most one non-cancelled schedule, including COMPLETED. Different
  batches can overlap only with distinct available resources. Scheduling, shared
  trip assignment, external driver conflicts and return buffers retain validation.
- Mutations and requester notifications commit together under the scheduling
  transaction lock. Replacements check current approval and expected batch IDs.
- Batch DO numbers are case-insensitively unique among retained OPEN batches;
  completed batches stay OPEN for identity purposes, so their DO cannot be reused.
- An unused plan can be revised or cancelled from the same request. Cancellation
  retains plan/audit history; it does not delete the request. A plan with any
  schedule attempt cannot be replaced. Undo a mistaken PLANNED booking, or retry
  a failed batch, preserving that batch's DO, quantities and prior attempt.
- A failed POD closes only that attempt. A later-date retry can use a different
  vehicle/driver or provider with the same batch/DO. Completed batches cannot retry.
- POD captures immutable DF/SO/PO/DO, batch ID/number, weight and package snapshots.
  Drivers see only the cargo for that batch. Each successful batch creates a
  requester completion notification indicating partial versus full completion.
- The management report counts a batched request complete only when all retained
  batches are complete. It still counts costs once per request, not once per DO.

## Pages and endpoints

Dashboard and Delivery records show customer, location/address summary, SO/PO,
batch DOs, actual/latest attempt date, approval and overall delivery progress.
Multiple batches expand inline. Small screens use readable request cards rather
than hiding the progress columns. Search matches DO and location as well as the
existing customer/DF/SO/PO fields, preserving requester ownership.

Request details contain **Delivery batches & DO numbers**. Add all batch rows,
enter a reason and save the plan. Each uncompleted batch then has its own
Allocate resources form and shared-trip option. Scheduling and plan changes
notify the original requester without requiring acknowledgement.

- `PUT /api/requests/:id/batches`: Logistics only. Body: `approval_instance_id`,
  `reason`, `expected_batch_ids` (empty for initial creation), `batches` array.
- Each plan row: `do_number`, `weight_kg`, `requested_date`, `preferred_run` for
  Normal, `quantities` in the request packaging order.
- `DELETE /api/requests/:id/batches`: Logistics only; body `reason`; unused plans.
- Existing allocation save takes an optional top-level `batch_id`; confirmation
  resolves the batch from the saved allocation, never client-provided weight.
- Existing `/trip`, `/trip-allocation` and `/schedule` take `batch_id` as well.
- New requests must select a batch for scheduling. Legacy requests keep their
  old flow; they cannot bypass a batch plan once one exists.
- GET request detail/list includes batches and `fulfilment_status`.

## Migration and deployment

New migration: **022_delivery_batches.sql**. Applied migrations 001–021 are
unchanged. It adds the batch table and foreign keys, and replaces request-only
schedule/draft uniqueness with per-batch uniqueness plus retained legacy indexes.
No historical DO numbers, cargo splits or POD snapshots are invented or changed.

Existing requests receive `requires_batch_plan=false`. Newly submitted requests
default to true; callers cannot set this through the request API. Legacy
regression suites explicitly use the pre-022 fixture default, while the new batch
suite tests the true new-request default and rejects bypass attempts.

Back up each target schema, apply migrations before running the new backend, and
build the frontend. From `backend`: `npm.cmd run migrate`. From `frontend`:
`npm.cmd run build`; restart the backend. PUBLIC_BASE_URL must be the actual HTTPS
host for shareable Driver links. This change does not activate real WhatsApp.

Local public-schema backup was created before applying 022 on 24 October 2026;
restore has not been tested. The public UAT demo stays pinned to committed
release **5237b0a**, separate from these uncommitted sources and test builds.
Its schema has not received 022. Renewing that tunnel does not publish this work.

## Verification and UAT

- **137 backend results passed**, including new-request DO requirements, roles,
  package/weight conservation, stale plans, rollback on notification failure,
  parallel resources, foreign-batch denial, duplicate confirmations, partial POD,
  shared-trip accounting and later-date Outsourced retry under the same DO.
- **20 frontend tests**, lint and build passed.
- Browser UAT used isolated synthetic data: Sales sees customer/address/SO/PO and
  DO batches; one completed batch shows partial overall completion. Logistics
  created a DO plan and confirmed a different-date Internal booking through UI.
- Real phone camera/GPS/video behavior remains device UAT as documented previously.

Suggested client UAT: plan 6 + 4 boxes; check Sales notification; assign first
batch; complete its POD; verify Partial; fail the second batch; retry it on another
date under the same DO; complete; verify Full and report totals. Try excessive
counts, wrong roles, duplicate DOs and overlapping resources to confirm rejection.

MVP boundary: all batches are defined before the first delivery attempt. This is
planned split delivery, not an inventory/line-item system that accepts a partial
quantity inside one driver's POD. Courier/freight retains tracking-only behavior
and does not fabricate a successful POD or automatically complete a batch.
