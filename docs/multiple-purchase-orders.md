# Multiple Glocomp purchase orders

Agreed 3 November 2026: the PO references are **Glocomp purchase orders issued
to suppliers**, not customers' PO/reference numbers. One request may reference
multiple procurement POs; they remain optional. SO remains one required sales
order reference. Logistics still records a DO for each delivery batch.

## Request entry and visibility

- Normal and Project/Event forms show **Glocomp Purchase Order No. (optional)**.
  Add PO creates another input; Remove removes a mistaken entry. Blank form rows
  are ignored. Removing all values submits an empty list.
- The server trims leading/trailing spaces and removes case-insensitive
  duplicates, preserving the first spelling and input order. It does not split
  identifiers on commas, slashes or other punctuation, infer a number format,
  or treat the same PO on another request as a duplicate delivery.
- Input is bounded to 50 values of at most 100 characters each. Malformed arrays,
  non-string elements, blank API elements, mixed scalar/array input and oversized
  payloads are rejected. The 50-value bound is an implementation input limit,
  not a confirmed business maximum.
- Lists, details, schedule adjustments, requester notifications, report details
  and Excel export display every reference. Search matches secondary POs and
  retains the existing ownership, filters and cursor rules.
- The PDF Management export remains the existing aggregate summary. It does not
  have individual order rows; full order references are in the report's detail
  view and Excel export. No new PDF order appendix was added.

These references belong to the request, not individual product or packaging
lines. A batch inherits the request's reference list; this does not claim every
item in that batch came from every PO. No purchasing/accounting workflow, item
matching, order import, PDF extraction or customer-PO field is introduced here.

## Compatibility and history

Migration **028_multiple_purchase_orders.sql** adds canonical `po_numbers TEXT[]`
to `delivery_requests` and backfills each existing `po_number` as a one-element
array. Requests without a PO get `[]`. The original scalar remains as the first
PO projection, or NULL when no POs exist. A database trigger keeps direct legacy
scalar writes and array writes synchronized; database validation also rejects
invalid arrays. Existing applied migrations are unchanged.

The API accepts **either** `po_numbers: ["PO 1061443", "PO 1061445"]` or the old
`po_number` scalar, never both in the same input. New clients use the array.
On corrections to an existing multi-PO request, a legacy client submitting the
unchanged first PO preserves the rest. A legacy attempt to change/clear that
reference is rejected with 409 and must use the multi-PO form, preventing silent
loss of references the old client cannot display.

Corrections retain the existing eligibility, reason, concurrency and fresh
approval requirements. Audit before/after values and staff amendment notices
carry the full array. No general editing privilege for scheduled/completed
requests was added.

New approval snapshots, POD submissions and completion notices capture the
complete array from trusted database values. Historical approval/POD/notification
JSON is never migrated or rewritten. Displays fall back to the historical scalar
when an old snapshot has no array; they do not substitute the current request's
POs into an older completed POD. Driver lists/pages and UAT message previews only
gain complete reference display; driver authentication and delivery rules are
unchanged. WABA remains simulated.

## Rollout and verification

Migration 028 was exercised in isolated test schemas, including a pre-028
fixture with approval, POD and completion-notification snapshots. Existing
business/demo schemas were not migrated. Back up the intended database and
inspect all pending migrations before the normal migration command; do not
assume it is already at 027. Deploy the matching backend/frontend together.

```powershell
# From backend
npm.cmd run db:status
npm.cmd run db:backup
npm.cmd run migrate
npm.cmd run test:integration
```

Verified locally: full backend regression 202/202; frontend 24/24; lint and build
passed. Tests cover optional/multiple/duplicate POs, legacy compatibility,
secondary search/privacy, corrections and original approval snapshots,
transaction rollback, driver reference output, new immutable completion evidence
and real Excel export. Split-batch evidence also retains all request PO references.
Client/device UAT and production deployment are separate.

UAT: add/remove two supplier POs on each request type; save and search by the
second PO; correct an eligible request; check old/new approval values and the
Sales notice; split and complete batches; inspect full references in completion
notifications and Excel. Confirm older completed PODs still show their original
reference values. Use synthetic data for shared demos rather than importing the
provided business PDFs into Git or public fixtures.
