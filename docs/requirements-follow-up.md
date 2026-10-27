# Requirements follow-up

## R009 — Management-controlled booking changes

Implemented locally with migration `025_schedule_change_controls.sql`. Logistics
may correct an internal, exclusive booking's vehicle or driver within 30 minutes
of its original creation, before its scheduled departure, provided no POD link
(including a revoked/expired one), submission or uploaded evidence exists. The
date and time cannot change. The original creation time is never reset.
Capacity, vehicle type, driver status and overlapping schedules/trips/external
driver phone reservations are rechecked. Changes, allocation updates, audit and
requester notification commit together; stale/concurrent edits are rejected.

Other changes use a Management approval request containing the reason and
proposed replacement plan. Pending/rejected requests retain the original
reservation. Approval releases the booking for Logistics to arrange again and
revokes the old driver links; it does **not** automatically book the proposed
replacement or reserve its capacity. Existing scheduling/approval rules still
apply when Logistics confirms the replacement. An empty shared trip must be
cancelled separately if its vehicle reservation should also be released.

Only Management can decide; Admin cannot bypass it and nobody approves their
own adjustment request. Started/completed attempts remain protected. The old
direct `/schedules/:id/undo` operation now rejects cancellation. Driver failure
submission and legitimate retry flows retain their existing behavior.

Confirmed allocations currently generate driver links immediately, so they
require Management approval even during the initial 30 minutes. The quick
correction exception applies only to bookings with no generated link.

Migration 025 has been exercised in isolated test schemas; do not assume the
business database or existing demo has been migrated or restarted.

## R054 — POD photos required

Pending driver teammate implementation. Photo upload exists, but mandatory photo
enforcement at final submission is not verified complete. This item is outside
the current requester's work scope and is deferred from the R015 change.
Do not mark it complete until the driver submission transaction and its tests
reject completion without the required evidence.

## R015 — Main customer contact phone required

Normal and Project/Event submissions and request corrections require a nonblank
customer contact phone, alongside the existing required customer name. The shared
form and server validation enforce this requirement. Existing records remain
readable; their missing contact numbers are not filled with invented values.
No new migration or historical data update is needed. Local and international
numbers remain supported; this change does not introduce a new numbering format.

UAT: attempt a new submission without a phone, enter a phone and submit, then
attempt to clear the phone during correction. Verify the missing-phone cases
are rejected and the entered contact is visible in request details.
