# Edit, deactivate and reactivate resources

Logistics/Management/Admin open Resources and choose Edit or Deactivate/Reactivate next to
a vehicle or driver. Editing opens a prefilled form; status changes require a
reason. Cancel closes the form without saving. Logistics/Management/Admin can see inactive
drivers as well as active ones so they can reactivate them. All three roles share resource-management controls; Sales, Procurement, Product
and Driver cannot manage resources. No physical-delete endpoint is provided.

Vehicle edits cover plate number, type and load capacity. Driver edits cover full
name, email and phone. Roles, identifiers and active flags cannot be injected via
the edit endpoints. Existing email uniqueness and phone normalization apply.

Status changes and edits are transactional, audited, and serialized with resource
scheduling through the existing scheduling lock. Deactivation is blocked for
planned bookings whose end time is still in the future, in-progress bookings,
and open trips whose interval has not ended (or whose deliveries remain in
progress). The error identifies a request or trip to resolve first. Past completed
records remain intact. Empty shared trips must be cancelled even after their
individual planned assignments are undone.

Vehicle capacity cannot be reduced below the aggregate load already booked on an
open active/upcoming shared trip or the load of an active/upcoming exclusive
delivery. Vehicle-type edits cannot invalidate an assigned request's required
type. A concurrent booking and deactivation cannot create a new schedule on an
inactive resource. Editing names/contact details keeps the same resource IDs.

Driver deactivation also revokes existing bearer tokens. Reactivation restores
assignment eligibility, but does not restore old sign-in tokens; access is issued
separately through the operator workflow. Disabled resources are rejected by the
scheduling backend and omitted from new assignment choices.

## API

- `GET /api/config/drivers`: Logistics/Management/Admin only; returns active/inactive driver
  names, email, phone and status. Existing `/api/drivers` remains an active-only
  operational list.
- `PUT /api/config/drivers/:id`: `full_name`, `email`, `phone_number`.
- `PUT /api/config/vehicles/:id`: `plate_number`, `vehicle_type`, `max_load_kg`.
- `PATCH /api/config/drivers/:id/status` and `/api/config/vehicles/:id/status`:
  boolean `is_active` and required `reason`.

All writes require Logistics/Management/Admin. The existing schema supports these actions;
no additional migration is required beyond the already-applied contact migration.

## Verification (18 October 2026)

Build/lint and 10 frontend tests passed. 17 backend unit tests and 26 isolated
integration scenarios passed (27 results including the parent suite). New
coverage checks authorization, driver-only editing, invalid inputs, duplicate
email, before/after audit, token revocation, inactive-list visibility, empty-trip
reservation blocking, shared aggregate load boundaries, required vehicle types,
preserved schedule history and booking/deactivation concurrency.

Browser verification with synthetic resources checked vehicle editing,
deactivation/reactivation and refreshed status, and driver name/phone editing.
No actual resource was edited or deactivated during testing. Coordinate driver
token revocation and inactive-resource handling with the pending driver/POD work.

Logistics resource access is explicitly separated from Management configuration: workflow, policy, pricing and configuration-audit endpoints remain restricted to Management/Admin. The dedicated permission regression scenario verifies this boundary.
