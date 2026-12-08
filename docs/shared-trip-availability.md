# Sales availability and shared trips

> **Superseded status guidance, 3 November 2026:** Sales departure labels are now
> published manually by Logistics/Management per date, departure and zone.
> `runs[].capacity_status` and trip figures retain the previous calculation.
> The older status descriptions below document the calculated-capacity model,
> not current published Sales labels. See [manual-departure-status.md](manual-departure-status.md)
> for migration 027, role permissions, stale-plan review and the API change.

Implemented locally on 18 October 2026. This is a tested MVP, not client UAT sign-off.

## Daily operation

1. Logistics opens **Delivery Schedule**, selects a date, and expands **Plan a shared trip**.
2. Set the 10:00 AM or 3:00 PM departure, zone, vehicle, driver, maximum delivery stops, and return/end time. The entire interval reserves both resources, including an empty planned trip.
3. Sales opens the same page (read-only) to see a Monday-to-Sunday weekly schedule with both departures each day. Previous/next week and This week controls navigate the calendar. Zone, shipment weight and vehicle-type filters apply across the week. Select a day for per-trip capacity, then **Request this departure** to prefill the Normal request's date, run, zone, weight and vehicle type. The page refreshes every 30 seconds and can be refreshed manually.
4. Sales discusses a provisional date with the customer and submits a Normal request with the same zone and departure. Submission and approval alone do not reserve space.
5. After approval, Logistics opens the request and selects **Assign to a shared trip**. Saving rechecks capacity and resource validity inside a database transaction.

Each request represents **one delivery stop**. Multiple requests at the same address still count separately. There is no assumed maximum stops value: Logistics must enter one. Vehicle maximum load comes from the existing vehicle record. Capacity is checked per vehicle, not by adding spare capacity across trips. Zones match case-insensitively with surrounding whitespace removed; aliases and route compatibility are not inferred.

## Status meanings — updated 24 October 2026

The page and navigation are **Delivery Schedule**. Figures describe
remaining load and unallocated planned stops, not acceptance of another delivery.
There is no automatic distance, travel-time, unloading or customer-time-window
calculation, and no stored route-approval state. Logistics must review the route.
A zone match alone does not prove the locations are close enough.

- **Capacity remains**: load and stop capacity remain. Always shows **Route check required**.
- **Limited capacity**: load or stop capacity reaches the configured Limited threshold. Always shows **Route check required**.
- **Full — planned trips**: matching planned shared trips have exhausted load or stops; this does not mean the whole fleet is full.
- **Schedule not confirmed**: no matching trip is planned. Capacity is unknown; check Logistics.
- **Capacity not confirmed / Check with Logistics**: unusable or unconfirmed resources. Unconfirmed load is shown as **Not confirmed**, not 0 kg.
- **Vehicle fully reserved**: an exclusive booking exists, without confirmed shared capacity. Other vehicle availability remains a Logistics decision.
- **Load does not fit**: the entered shipment does not fit a matching trip's remaining load.
- **Departure closed**: the departure time has passed.

Trip details are expanded for Sales and show **Remaining load** separately from
**Unallocated planned stops**, marked **planning limit only**. Three unallocated
stops do not promise three more accepted deliveries. Route availability is
explicitly subject to Logistics confirmation. Existing Glocomp colours remain.

Sales selects the customer's zone before **Request review for this departure**
becomes enabled. Submission still creates a request; it does not reserve a
vehicle, guarantee a route or confirm delivery. Blank zone permits overview of
all zones but prevents this request-prefill action.

Underlying API codes and backend booking/capacity validation are unchanged.
AVAILABLE and LIMITED remain compatibility codes for load/stop arithmetic;
the UI never calls them route-approved. No migration or new route-confirmation
API has been added. A future persisted route-approval workflow needs separate
business rules; this change only makes the current manual process explicit.

Project/Event requests retain flexible scheduling. Each assigned batch uses one
planned stop. A cancelled attempt releases its shared-trip stop and load;
a completed attempt remains counted against its original trip. Vehicle/driver
return intervals and conflicts are still checked by the backend.

## API and authorization

- `GET /api/availability?date=YYYY-MM-DD&zone=Local&weight_kg=100&vehicle_type=VAN`: Sales, Procurement, Product, Logistics, Management, Admin. Optional filters; returns both departures and per-trip capacity. No customer information is returned. Vehicle plate and driver name are returned only to operational roles.
- Add `days=7` to retrieve seven consecutive Malaysia calendar days in one database snapshot. `date` is the first included day. The frontend sends Monday as the start. The default remains one day for assignment compatibility; only 1 or 7 is accepted. Weekly results use the `days` array; the first day's `runs` is retained for existing callers.
- `POST /api/trips`: Logistics, Management, Admin. Body: `date`, `run` (`MORNING` / `AFTERNOON`), `delivery_zone`, `vehicle_id`, `driver_id`, `max_stops`, `scheduled_end` (ISO timestamp with timezone).
- `POST /api/requests/:id/trip`: operational roles; body `{ "trip_id": "1" }`. The approved request supplies trusted weight, date, zone, departure and vehicle requirement. Each request can have only one non-cancelled schedule.
- `POST /api/trips/:id/cancel`: operational roles; body `{ "reason": "..." }`. Future empty trips only. Cancel/recreate an empty trip to change its plan; occupied-trip editing is not included.

Scheduling operations share a transaction-scoped database lock to prevent concurrent capacity and resource reservations from overselling. Trip creation, assignment and cancellation are audited in `configuration_audit_records` with entity type `delivery_trip`.

## Migration and teammate coordination

The five-status update adds `011_availability_status_settings.sql`. Migration 010 remains reserved for the driver/POD teammate. Migration 011 was applied locally after a private database backup; restore was not tested.

Management/Admin only: `GET /api/config/availability` and `PUT /api/config/availability`, with body `{ "limited_load_percent": 20, "limited_stops": 1 }`. Integers 0–100 and 0–1000 respectively are accepted. Availability returns the active settings within its database snapshot.

New additive migration: `database/migrations/007_shared_delivery_trips.sql`. Number 006 is reserved for the driver/POD teammate. Migration 007 does not depend on 006. It adds `delivery_trips` and a nullable `delivery_schedules.trip_id`; historical schedules stay intact. All applied migration files remain unchanged.

From `backend`, run `npm.cmd run db:backup`, then `npm.cmd run migrate`. Restart the backend after migration. Local migration 007 was applied after a successful private public-schema backup; a restore was not tested in this task.

Integration tests now compare the ledger to discovered migration files, rather than hard-coding five migrations. Before merging the driver's migration, review for conflicts with `delivery_trips` or `delivery_schedules.trip_id` and rerun the tests.

## Verification

24 October 2026 wording update: 20 frontend tests, lint and a separate production
build passed. Synthetic browser UAT verified the renamed navigation/page, positive
load with Route check required, Limited based on a single planned stop, blank-zone
request button disabled, selected-zone button enabled, and preserved zone/date/run
prefill. Sales sees capacity details without staff driver/vehicle identities.
Screenshot: ignored `tmp/remaining-capacity-uat.png`. No migration, backend capacity
algorithm change, actual route calculation or public demo deployment was made.

Five-status update (19 October): frontend build and lint passed, 11 frontend tests passed, and 27 isolated integration scenarios passed (28 Node results including the parent suite). Tests cover settings authorization, validation and audit; both thresholds and configuration changes; shipment-fit precedence; booking Limited capacity to Full; and past departures. Browser verification using synthetic accounts showed all five statuses, booking counts and collapsed Sales details. Requesting a Limited departure correctly prefilled its date, morning run and zone. No real delivery records were modified for these checks.

- Frontend build and lint passed; 8 frontend tests passed.
- 17 backend unit tests passed.
- 21 integration scenarios passed (22 Node test results including the parent suite), in isolated schema `df_test_1792252639264_f8bba730`.
- New coverage: read/write authorization, Sales response privacy, invalid inputs, empty/unplanned departures, shipment fit, zone/date/run/type checks, approval requirement, duplicate assignment, concurrent last-stop booking, load rejection, legacy scheduling conflicts, cancellation, audit and inactive resources.
- Browser verification used only synthetic accounts and an isolated schema: Logistics created a two-stop 1,000 kg trip; Sales saw Available; after two 100 kg requests were assigned, Sales saw Full with 800 kg and zero stops left. The unplanned afternoon departure showed Check with Logistics. Sales had no trip-writing controls.

Remaining scope: multi-zone routing, volume/packaging constraints, multiple stops inside one request, editing occupied trips, and coordinated driver/POD rescheduling. Availability is advisory and never a reservation.

Update: planned schedule mistakes can now be undone from request details, and
unscheduled requests can be corrected under their existing request number with
fresh approval. See `request-corrections.md`. Started/completed delivery handling
and editing occupied trip plans remain outside this recovery action.

Weekly-view verification: 9 frontend tests (including Monday/Sunday, year boundary and leap-day arithmetic), build and lint passed. Backend unit and integration tests passed with weekly range inclusion/exclusion and Sales privacy checks. Browser verified selecting a Friday afternoon trip prefills the exact date, afternoon run, zone and entered weight; no request was submitted during this check. No additional database migration is needed for weekly viewing.

Exclusive-booking regression fix: the API now returns `reservations` alongside
`trips` in each departure, reading both under a repeatable-read snapshot. Build,
lint, 9 frontend tests and 24 isolated integration scenarios passed (25 results
including the parent suite). Added tests for exclusive Normal schedules,
multi-day Project overlap and exact end boundaries, cancellation, unscheduled
approved requests, and Sales privacy. A read-only check against the actual local
database verified DF-0004's 19 October 2026 morning booking is represented as
one whole-vehicle reservation. No booking was modified by this fix.
