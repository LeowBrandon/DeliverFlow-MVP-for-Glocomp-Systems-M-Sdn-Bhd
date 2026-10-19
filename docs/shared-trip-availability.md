# Sales availability and shared trips

Implemented locally on 18 October 2026. This is a tested MVP, not client UAT sign-off.

## Daily operation

1. Logistics opens **Delivery availability**, selects a date, and expands **Plan a shared trip**.
2. Set the 10:00 AM or 3:00 PM departure, zone, vehicle, driver, maximum delivery stops, and return/end time. The entire interval reserves both resources, including an empty planned trip.
3. Sales opens the same page (read-only) to see a Monday-to-Sunday weekly schedule with both departures each day. Previous/next week and This week controls navigate the calendar. Zone, shipment weight and vehicle-type filters apply across the week. Select a day for per-trip capacity, then **Request this departure** to prefill the Normal request's date, run, zone, weight and vehicle type. The page refreshes every 30 seconds and can be refreshed manually.
4. Sales discusses a provisional date with the customer and submits a Normal request with the same zone and departure. Submission and approval alone do not reserve space.
5. After approval, Logistics opens the request and selects **Assign to a shared trip**. Saving rechecks capacity and resource validity inside a database transaction.

Each request represents **one delivery stop**. Multiple requests at the same address still count separately. There is no assumed maximum stops value: Logistics must enter one. Vehicle maximum load comes from the existing vehicle record. Capacity is checked per vehicle, not by adding spare capacity across trips. Zones match case-insensitively with surrounding whitespace removed; aliases and route compatibility are not inferred.

## Status meanings

Updated on 19 October 2026: the Sales calendar now uses these five display labels:

- **Available:** white on Glocomp teal `#007C93`; confirmed usable capacity.
- **Limited:** dark grey on pale blue `#A4DBE6`; capacity remains but reaches a configured low-capacity threshold. Requests remain allowed.
- **Full:** Glocomp red `#C8102E` text and border on white; matching planned shared trips have exhausted load or stops. Logistics may still add another trip.
- **Unavailable:** white on dark grey `#404040`; departure passed, resources unavailable, shipment does not fit, or whole-vehicle reservations exist without confirmed shared capacity. Details explain the reason. One booked vehicle never implies that the whole fleet is Full.
- **Not planned yet:** dark grey on light grey `#E8E8E8`, with a dashed border; no matching confirmed schedule exists. This does not guarantee that vehicles are free.

Default Limited thresholds: **20% or less remaining vehicle load**, or **one or fewer remaining stops**. These are initial operational settings, not client UAT sign-off. Management/Admin can edit them under **Availability settings** without code changes; zero disables that criterion. Changes are validated and audited server-side. If any matching trip is Available, the departure is Available; otherwise a usable Limited trip makes it Limited. Exhausted capacity and shipment-fit checks take precedence at trip level.

The API retains detailed internal codes (`RESERVED`, `NO_FIT`, `DEPARTED`, resource failures and `CHECK_LOGISTICS`), displayed as Unavailable with a reason. Calendar booking counts sum assigned request stops and whole-vehicle reservations; an empty planned trip is not a booking. Sales sees trip details collapsed by default; operational roles see them expanded.

The following describes the earlier detailed labels and the underlying cases; the five labels above supersede their display names:

- **Available:** a matching, future planned trip has a valid vehicle and driver, a free stop, and enough remaining kilograms for the entered load (or positive remaining load if none entered).
- **Full — planned trips:** all matching planned trips have exhausted stops or load. This does not claim that the whole fleet is unavailable; Logistics may be able to add another trip.
- **Shipment does not fit:** capacity remains, but no matching trip can carry the entered shipment weight.
- **Check with Logistics:** no matching trip has been planned, or a trip resource is unavailable. Do not interpret missing planning as either empty capacity or full capacity.
- **Departure closed:** the departure time has passed.
- **Vehicle booked:** whole-vehicle schedules overlap this departure, but no
  matching shared trip is open. This is not a claim that every vehicle is full.
  The weekly grid counts shared trips and whole-vehicle bookings separately.
  Departure details show reservation times and type; only operational roles see
  the request reference, plate and driver. Multi-day reservations are included
  on each departure they overlap, including those starting before the displayed
  week. Cancelled schedules are excluded. Approval alone does not reserve capacity.

Project/Event requests continue to use exclusive flexible scheduling. An exclusive schedule cannot overlap a shared trip's vehicle or driver, and vice versa. Occupied trips cannot be cancelled via the empty-trip cancellation action. Driver/POD cancellation and rescheduling must be coordinated with the teammate's feature; no driver endpoints were changed. A cancelled schedule releases its stop and load; a completed schedule continues counting against its original trip.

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
