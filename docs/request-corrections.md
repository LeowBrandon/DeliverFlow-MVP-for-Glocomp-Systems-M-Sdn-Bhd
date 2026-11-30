# Recovering from request and scheduling mistakes

## Correct a request without creating a duplicate

The requester can correct their own unscheduled request. Logistics, Management
and Admin can correct operational requests they can access. Open the request,
choose **Correct request**, update its fields, provide a reason, and save.
The existing request number and requester remain unchanged. Delivery type cannot
change through this action. Cancelled requests cannot be corrected.

Saving recalculates trusted pricing, reevaluates current policies/workflow using
the original requester role, and returns the request to Pending. It creates a
new approval snapshot rather than changing earlier requirements or decisions.
Current and earlier approval versions are distinguishable, and stale approval
steps cannot decide a newer version. A stale correction also fails rather than
overwriting another operator's changes. Normal delivery's UI now requires a zone.

`POST /api/requests/:id/correct` accepts `{request,reason,approval_instance_id}`.
`request` uses the submission field allowlist; server cost, identity and status
cannot be supplied. `approval_instance_id` must match the currently displayed
version. The operation is transactional and is audited as `request_correction`.

## Undo a mistaken planned booking

Logistics, Management or Admin can open **Undo planned schedule** on the request,
enter a reason and undo it. The old schedule becomes Cancelled and remains in
history; the reservation is released and an approved request can be scheduled
again. This does not change request details or invalidate its approval by itself.
To change its date, departure or zone, use Correct request afterwards and obtain
fresh approval.

Only PLANNED schedules can be undone. IN_PROGRESS, COMPLETED and already CANCELLED
schedules are rejected. Sales cannot undo resource bookings. For a shared trip,
undoing one request frees its load/stop but the trip's overall vehicle/driver
reservation remains; cancel the empty trip separately if the trip itself was a
mistake. No automatic cancellation of any actual booking occurs.

`POST /api/schedules/:id/undo` accepts `{reason}` and is audited as `schedule`.
Conflict messages identify the conflicting driver/vehicle, request and interval.

## Data and verification

Additive migration 009 preserves the existing approval instances and adds
superseded timestamps and request snapshots. It replaces the one-instance-per-
request constraint with one-current-instance-per-request, retaining all versions.
Previous applied migrations are unchanged. Migration 009 was applied locally
after a private database backup; no actual request was corrected or booking
undone during testing.

Verification on 18 October 2026: production build/lint, 9 frontend tests, 17 backend
unit tests and 23 isolated integration scenarios passed (24 results including
the parent suite). New scenarios cover ownership/role checks, same request ID,
original snapshots/decisions, stale/concurrent edits, reapproval before scheduling,
original requester role when Logistics corrects, undo authorization/state checks,
and retained cancelled schedules. Browser verification corrected a synthetic
approved request's zone and run, obtained fresh approval, scheduled it and undid
that booking while preserving history.

Before merging the driver's work, coordinate its rescheduling/POD lifecycle with
the new planned-booking undo route and the multiple approval versions. Driver
work must select the current approval instance (`superseded_at IS NULL`) where
applicable and retain existing schedule IDs for their associated POD records.
