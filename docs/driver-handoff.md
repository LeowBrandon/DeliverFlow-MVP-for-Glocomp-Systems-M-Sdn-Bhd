# Driver development handoff

Start from `origin/chore/database-foundation`, which includes the database and backend MVP. Work on your own branch; do not start from main until this foundation has been merged.

```powershell
git fetch origin
git switch -c codex/driver-features origin/chore/database-foundation
Set-Location backend
npm.cmd ci
```

Follow [setup.md](setup.md) for private environment configuration, migration and local access. A fresh database uses `npm.cmd run migrate`; an existing database with 001-004 already applied uses the one-time baseline procedure. Do not copy another developer's database backup or credentials. Do not edit applied migrations; add migration 006 or later if driver work needs new fields.

## Existing integration points

- `app_users` supports role DRIVER and `is_active`.
- `delivery_schedules.driver_id` references `app_users.id`; scheduling checks that the assigned user is an active DRIVER.
- Schedules have scheduled_start, scheduled_end and status: PLANNED, IN_PROGRESS, COMPLETED, CANCELLED. Logistics assigns an approved request to a vehicle and optionally a driver.
- `backend/src/auth.js` supplies authenticated database identity as `req.user`; use this identity for access checks.
- `/api/me` works for active DRIVER tokens. Existing `/api/requests`, `/api/schedules`, `/api/drivers` and `/api/vehicles` deliberately do not permit DRIVER access. Driver-specific endpoints and frontend screens are **not implemented** yet.

## Suggested driver implementation boundary

Implement assigned-delivery list/detail endpoints scoped in SQL by `delivery_schedules.driver_id = req.user.id`, joining the request for necessary address/contact information. Never accept a client user ID or role as authorization. Keep workflow configuration, costs and unrelated customers inaccessible.

Agree on delivery lifecycle/POD requirements with the team before adding write endpoints. If implementing PLANNED → IN_PROGRESS → COMPLETED, enforce assignment and allowed transitions server-side, use a transaction and row lock, and record actor/time. Existing status columns alone do not implement that behavior. Changing a schedule's end time or assignment also needs the resource conflict safeguards in the scheduling service.

Add tests for two drivers being unable to view/update each other's assignments, unauthorized roles, invalid/repeated transitions and transaction rollback. Coordinate the next migration number with the backend owner.

See [api.md](api.md) for the current API and [architecture.md](architecture.md) for production identity/security design. Local development uses operator-issued expiring tokens; AD/Google SSO remains planned.
