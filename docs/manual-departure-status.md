# Manual Delivery Schedule status — R116

Implemented locally on 3 November 2026. Requires migration
`027_manual_departure_status.sql`; existing migrations are unchanged. This is
local implementation and automated verification, not client/device UAT or
production deployment acceptance.

## Operation

1. Logistics or Management opens **Delivery Schedule**, selects a date and a
   configured Delivery Zone, and reviews the 10:00 AM / 3:00 PM arrangement.
2. Review the resources, route, travel/unloading time and customer windows. Open
   **Publish status for Sales** under the relevant departure.
3. Choose **Available**, **Limited**, **Full**, **Unavailable** or **Not planned
   yet**, enter a note for Sales, and publish. The note is visible to requester
   teams; do not include internal/confidential commentary there.
4. Sales, Procurement and Product see the published label, note and time. They
   cannot edit it. Admin can read/history but cannot publish. All zones shows a
   separate label per zone; it does not combine them into one Available label.
5. Logistics/Management/Admin can expand publication history (latest 50;
   complete records remain in configuration audit).

Available means Logistics/Management has reviewed the departure and is open to
more requests; it does not approve a request, book a vehicle, or guarantee that
an individual shipment fits. Limited requires checking with Logistics. Full
means the current plan cannot take more deliveries for that zone/departure.
Unavailable means delivery is not offered. With no publication, the status is
Not planned yet, even if an empty shared trip has calculated capacity.

The existing Normal and Project/Event submission processes are unchanged.
Labels are advisory and do not introduce a server-side ban on submitting
requests for a Full departure. Allocation still enforces approvals, authoritative
weights, resource activity, conflicts and the existing zone rules. No town-level
automatic route restrictions or travel-time estimates were added.

## Plan changes and expiry

Each publication stores the fingerprint of the reviewed fleet and bookings/trips
overlapping that Malaysia operating date. If the current plan no longer matches, the label becomes
**Needs review**, including for Sales. The old label, note and publication time
remain available for context. Logistics/Management must refresh, review and
republish. No label is automatically upgraded to Available after a cancellation.

Bookings and trips on an affected operating date can require re-review of both
departures across zones, because the fleet and return journeys are shared. This
also catches reservations starting after the exact departure instant. It does
not impose a new route duration or town grouping rule. Vehicle type/load/confirmed capacity/activity,
driver role/activity, or destination-zone configuration changes affect the fleet
fingerprint and may require re-review for multiple published departures. Cosmetic
staff/contact text is not treated as route/capacity input. Fingerprints compare
current planning inputs: returning exactly to the reviewed plan restores its
matching state; they are not an event-by-event change notification queue.

The server closes a departure at its exact Malaysia-time start. Closed labels
cannot be republished. The original publication and audit remain intact.

Automatic refresh runs every 30 seconds, pausing while an availability form has
focus. Conflicting publishers or a plan change since page load receive 409 and
must refresh; a stale draft cannot overwrite a newer publication.

## API contract

- `GET /api/availability`: `runs[].status` now means the **published** status
  when a zone is selected. With all zones, consume `runs[].zone_statuses` instead
  of treating the aggregate placeholder as a fleet-wide label.
- `runs[].capacity_status` preserves the earlier aggregate calculation;
  `trips[].status`, remaining kilograms and stops remain calculated. Optional
  weight and vehicle-type filters affect those figures, not manual labels.
- `publishable_zones` contains active configured zones. Historical publications
  may still be visible for disabled/renamed zones, but cannot be newly published
  unless the zone is active again.
- Operational callers receive `runs[].plan_signature` for optimistic concurrency;
  requester callers do not receive it or publication-author identity. Sales sees
  the note/time. Existing trip privacy restrictions remain.
- `PUT /api/availability/status`: Logistics/Management only. Body fields:
  `date`, `run`, `delivery_zone`, `status`, `note`, `expected_version`,
  `plan_signature`. Use the selected run's current version/signature; version 0
  creates a first publication. Unknown/server-controlled fields are rejected.
- `GET /api/availability/status/history?date=YYYY-MM-DD&run=MORNING&delivery_zone=South`:
  Logistics/Management/Admin only; latest 50 entries with actor, timestamp,
  previous/new status, note and revision.

Publication and audit commit in one transaction, using configuration/scheduling
locks in the existing order. Audit failure rolls back the update. Status updates
never alter requests, approval instances or schedules. The driver/session/POD
routes remain mounted before staff bearer authentication.

## Rollout and verification

Back up the intended database and inspect pending migrations before running the
normal migration tool. Do not assume a customer's database is already at 026.
From the backend directory:

```powershell
npm.cmd run db:status
npm.cmd run db:backup
npm.cmd run migrate
npm.cmd run test:integration
```

Deploy/restart the backend and rebuild the frontend together: consumers using
the old aggregate `runs[].status` need the new contract. Existing databases/demo
schemas were not migrated as part of this implementation; migration 027 was
tested only in isolated test schemas. Coordinate this new number with teammates
before sharing it.

UAT:

1. Plan a future shared trip; Sales must still see Not planned yet until staff
   publishes. Confirm calculated kilograms/stops remain visible separately.
2. Logistics publishes Available for one date/run/zone with a note. Sales sees
   it, while another zone/day/run stays independent. All zones shows each zone.
3. Management changes the label. Confirm both publications appear in history;
   Sales, Admin and Driver cannot write through the API.
4. Allocate/cancel a relevant booking or edit vehicle capacity. Confirm Needs
   review appears and stale publication attempts fail. Review and republish.
5. Enter an overweight request: manual Available must not bypass allocation
   capacity or approval. Optional weight/type filters do not rewrite the label.
6. Check a closed departure, simultaneous staff edits, and mobile readability.
   Real browser/mobile layout UAT has not been claimed by automated tests.
