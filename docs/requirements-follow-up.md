# Requirements follow-up

## R116 — Human-published Delivery Schedule labels

Implemented locally after the user approved per-date/departure/zone labels,
Logistics and Management publishing, requester read-only access, audit history
and re-review after plan changes. Migration `027_manual_departure_status.sql`
is additive. Unpublished slots remain Not planned yet; changed plans require
review; past departures close in Malaysia time. Calculated load/stops remain
separate and all existing allocation/approval checks remain authoritative.
See `manual-departure-status.md` for rollout and UAT. This does not claim the
business database, current demo or customer environment has been updated.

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

Initially deferred to the driver teammate. The user subsequently authorised
fixing it during driver-app integration. Successful completion now requires at
least one accepted, pending JPEG/PNG photo for the same schedule, inside the
shared submission transaction. Video alone is insufficient. Deleting the final
photo blocks completion. A failed delivery still uses the existing failure
reason/remarks rules and does not issue a completion notification.

Both the logged-in app and WhatsApp link enforce the same requirement and
competing submissions cannot create duplicate attempts. These checks do not
certify that an image contains a signed/stamped DO; those business acceptance
rules remain separate. See `driver-app-integration.md` for the migration and UAT
handoff. Local code/tests do not imply the shared demo has been updated.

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
