# SO / PO and completed POD traceability

Agreed rules: SO Number is required for new delivery requests and corrections;
Glocomp purchase order references are optional. One request has one SO and can
reference multiple Glocomp supplier POs. See [multiple-purchase-orders.md](multiple-purchase-orders.md)
for migration 028, canonical array input and historical snapshot compatibility.
A single SO
can appear on multiple requests for split deliveries. This applies to the shared
Sales / Procurement / Product request form and API. References are trimmed,
limited to 100 characters, and searched case-insensitively; no unconfirmed order
format or uniqueness rule is imposed.

## Database and rollout

New migration: `019_delivery_order_references.sql`. Never change applied SQL.
Back up the existing database, then run `npm.cmd run migrate` from `backend`.
Build the frontend from `frontend` with `npm.cmd run build`; restart the service.
An isolated demo schema needs the same migration before its server is restarted.

Old requests remain NULL and show **Not recorded (legacy)**. Old POD rows have
no order snapshot and show that the identifiers were not captured. No SO/PO is
invented or inferred from the latest request. Correcting a legacy request now
requires its real SO and restarts the existing approval workflow.

## End-to-end behavior

- Request form / details / Delivery Records: display SO and PO alongside the DF ID.
- Search: customer, raw request ID, `DF-0001`, SO and PO. The API supports `q`
  alongside existing cursor pagination and server-side requester ownership.
- Approval snapshots automatically include the recorded identifiers.
- Corrections audit previous and new SO/PO and create a new approval snapshot.
  Existing restrictions on correcting scheduled/completed requests remain in force.
- Driver bearer API, POD page and UAT driver-message preview show those identifiers.
- Final POD submission derives the order identifiers from the database, never
  from driver-submitted fields. It snapshots DF, SO and PO for that attempt.
- Completed POD snapshots cannot be updated; a database trigger enforces this.
  Request details list the POD ID, schedule ID, outcome, timestamp and captured
  identifiers. Staff media previews identify the POD submission they belong to.
- On `COMPLETED`, the same transaction creates one **in-app completion notification**
  for the request's original submitter. It contains the POD ID and identical order
  snapshot. Failure / cancellation does not produce a false completion notice.
- Requesters open **Completion notifications** in the sidebar, then **View delivery
  & POD record**. The notification list refreshes every 30 seconds and has manual
  Refresh. Notification data is restricted to the authenticated recipient.
- No WhatsApp or email completion message is sent. The existing driver-message
  preview remains `UAT_SIMULATED`; real WABA integration is still pending.

## UAT

1. As Sales, try submitting without SO: browser/API must reject it.
2. Submit SO and PO; confirm both display on the same DF request.
3. Create another request using the same SO, leaving PO empty: allowed.
4. Search by SO, PO and DF number; check other filters still intersect.
5. Logistics records packaging; complete required approvals and allocate resources.
6. Check the UAT driver message and POD page show the same DF/SO/PO.
7. Submit POD success. Sales' Completion notifications must show exactly one
   completion, its POD ID, and matching SO/PO. Open the associated record.
8. A different requester must not receive or retrieve that notification.
9. Failed POD attempt must remain in attempt history without a completion notice.
10. Legacy requests/PODs must show unknown historical references honestly.

Automated tests additionally verify immutable snapshots, correction audit,
duplicate-submit rejection and rollback when notification creation fails.
Run `node --test test/orders.integration.test.js` from `backend` with local
PostgreSQL available. Tests create isolated schemas and synthetic orders.

Verified on 23 October 2026: 109 backend test results and 16 frontend tests
passed; frontend lint/build and local smoke passed. Browser UAT confirmed
required-SO validation, a successful request with PO omitted, PO search,
the completion-notification identifiers and navigation to the matching POD.
The existing demo was updated after private backups, preserving its records
and reviewer accounts. Both reviewers' role access was rechecked.
