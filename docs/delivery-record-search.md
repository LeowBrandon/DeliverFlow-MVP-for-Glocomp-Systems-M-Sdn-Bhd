# Delivery / POD record search — R068

Implemented locally on 4 November 2026 after agreement on date/operational
filters and per-delivery / DO results. The Delivery records page now uses a
dedicated, read-only server search rather than loading all requests into a
client-side filter. Dashboard and approval request lists retain their existing
request-level presentation and API contract.

## Filters and date meanings

Main filters: order/customer/destination search, delivery type, request approval
status, overall request delivery progress, POD situation, internal/outsourced
method, zone, date basis and optional inclusive From/To dates.

| Date basis | Meaning |
| --- | --- |
| Requested delivery date | Original request's requested date. A batch's separate requested date is displayed but does not replace this filter definition. |
| Scheduled start date | Malaysia calendar date of this attempt's start/departure. It is not an occupancy-overlap search for a multi-day project. |
| POD submitted date | Malaysia date when the delivery result was recorded. It is not a verified arrival/completion timestamp. |

Open-ended ranges are supported. A selected date basis without date bounds does
not require a schedule or POD. With bounds, missing dates do not match. Today
sets both bounds for the selected basis. From cannot be after To. Apply filters
runs the search; Clear filters and Refresh return to the first page.

Overall request progress is separate from a particular attempt's status:
Not scheduled, Scheduled, Partially completed, Fully completed. It follows
the existing batch/request progress model, including the latest attempt on
each open batch. The request can be partially/fully complete while an older
failed attempt remains in history. Approval status is shown separately.

POD situation means no result submitted, completion submitted, or failed attempt
submitted. Uploads alone do not count as a submission. A completed legacy schedule
without a POD remains explicitly "No POD submitted". This does not establish
whether a signed/stamped DO or all required media are present or authentic.

## Entry granularity and order references

- One row for each recorded schedule / delivery attempt, including cancelled
  and failed history and retries. Unscheduled open DOs have their own rows.
- A request with no schedules and no open batches has one unplanned-request row.
  Unscheduled rows are labelled "No delivery attempt yet", not overdue POD.
- All attempt-level conditions must match the **same row**. A DO on one batch
  cannot match a driver's name, date, vehicle or POD from another batch.
- A saved POD order snapshot supplies its SO, complete supplier-PO array (or
  legacy scalar PO) and DO. Missing keys inside a snapshot stay unrecorded;
  later request values are not silently substituted into a partial snapshot.
- If a legacy POD has no object snapshot, current request/batch references are
  used and explicitly labelled as current rather than captured with that POD.
- Search covers the displayed SO/PO/DO, customer/address/zone, request ID and
  complete DF number. PO strings containing quotes/backslashes remain literal.
  A hidden current DO does not override a different saved POD DO.

Results show the original request date, separate DO requested date when different,
scheduled start, POD recorded time, request approval/overall progress and the
individual schedule/POD outcome. Clicking the request opens its existing detail
and media/history view; this search does not grant new download permissions.

## Roles and pagination

Sales, Procurement and Product see only their own requests and zone choices.
Logistics, Management and Admin retain operational visibility. Driver accounts
cannot call this staff search. Actor scope comes from server bearer authentication;
caller role/requested_by overrides and unknown query fields are rejected.

Operational roles additionally have **More filters**: driver name/ID, vehicle
plate/ID and outsourced provider (case-insensitive literal substring matches).
Requester roles cannot use those filters or receive driver/vehicle/provider
identifiers/names through this new endpoint. No phone, token, pricing/policy
snapshot, actual cost or storage reference is returned.

Default page size is 50 (API accepts 1–100), with Previous/Next controls and an
exact matching-entry count. Sorting is descending request ID, row kind, entry ID.
The cursor preserves bigint IDs as strings. Filters and facets are server-side;
one database statement supplies each page, count and ownership-scoped zones.
Pages show current state, not a frozen cross-page audit snapshot. Refresh resets
pagination after changes; applying new filters never reuses the previous cursor.

## API and migration

`GET /api/delivery-records`, after staff bearer authentication:

- `q`, `approval_status`, `delivery_type`, `progress`, `pod_status`,
  `transport_mode`, `zone`.
- `date_type`: REQUESTED (default), SCHEDULED or POD; optional `from` / `to`.
- Operational only: `driver`, `vehicle`, `provider`.
- `limit` and opaque `after` cursor.

Response: `rows`, `next_after`, string `total_records`, scoped `zones`,
`date_type`, `timezone`. No requests or scheduling state are modified.
The existing `/api/requests` list remains available for other pages.

Additive **034_delivery_records_indexes.sql** adds request/batch/POD attempt
history indexes. Earlier migrations are unchanged. Only isolated test schemas
have received it; business/demo databases and services have not been updated.
Coordinate pending 028–034, back up, inspect migration status, then use the normal
migration runner. This is not a 50-user load-test or production acceptance claim.

## Verification and UAT

Tests cover ownership/facet privacy, operational filters, mixed split/failed/retry
and unplanned rows, intersection on one attempt, MYT midnight, open/inclusive
date ranges, saved/partial/legacy order snapshots, literal PO text, bigint-safe
pagination, invalid/forged parameters and deactivated access. Frontend tests
cover the filter-query allowlist/date semantics and role-specific resource fields.
Full backend regression: **248/248**. Frontend: **32/32**. Lint/build passed.

Client/browser UAT remains pending: search the same split order as Sales and
Logistics; combine one DO with a different driver's name and confirm no match;
compare requested/start/POD dates; inspect a failed attempt beside its retry;
clear/apply filters and page forward/back; verify saved POD references and that
POD submitted is not labelled actual arrival. No commit/push or demo refresh
has been performed for this change.
