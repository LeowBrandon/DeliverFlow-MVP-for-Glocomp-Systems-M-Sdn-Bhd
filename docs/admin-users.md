# Users & access

Admin opens **Administration → Users & access**. The page lists all seven roles,
supports name/email/phone search and role/status filters, and provides:

- Add user: name, email, role and optional staff phone (required for drivers).
- Edit details: name, email and phone; this cannot change role or status.
- Change role: explicit role selection and a required reason.
- Deactivate/reactivate: required reason; no hard-delete endpoint.
- History: latest 100 account/driver changes, actor, time and before/after values.

Only active Admin accounts can call these APIs. Management, Logistics and all
other roles are denied. Existing Management/Logistics driver-resource endpoints
still create only Driver accounts and cannot grant other roles. Admin access does
not bypass approval-step roles or modify completed delivery records.

## Data and access safeguards

Apply the additive `017_admin_user_contacts.sql` migration from `backend` using
`npm.cmd run migrate`, after a private database backup. Earlier migrations are
unchanged. Migration 017 adds nullable `app_users.staff_phone_e164` for staff.
Drivers continue to use `driver_contacts.phone_e164` after 012 (the existing 008
store is supported before 012). No second editable driver phone column is added.
On role transitions the current phone is copied to the destination store; a
former driver's contact row remains as history and is not read as a staff phone.
Resources and Admin both use the same authoritative current driver contact.

Writes lock the configuration and scheduling paths, recheck the requesting
Admin, validate the last-seen user values, and commit account/contact/audit changes
together. A stale edit returns 409. Concurrent demotions or deactivations cannot
remove the final active Admin. An assigned driver cannot be deactivated or moved
to a non-driver role until their current/future bookings have been handled.

Role changes and deactivation revoke existing API access tokens. Reactivation
does not revive revoked tokens. Every request reads the active account and current
role. Creation does not issue a token, send email, set a password or integrate SSO;
the trusted operator still issues access using the existing access CLI. Account
history, delivery ownership and prior decisions retain their original user IDs.

## API

All routes below require Admin authorization:

- `GET /api/config/users?after=<id>`: up to 100 users, ordered by ID. The page
  loads subsequent pages with the existing bounded pagination helper.
- `POST /api/config/users`: `full_name`, `email`, `role`, `phone_number`.
- `PUT /api/config/users/:id`: `full_name`, `email`, `phone_number`, `expected`.
- `PATCH /api/config/users/:id/role`: `role`, `reason`, `expected`.
- `PATCH /api/config/users/:id/status`: `is_active`, `reason`, `expected`.
- `GET /api/config/users/:id/history`: latest 100 account/driver audit records.

`expected` contains the previous `full_name`, `email`, `role`, `is_active` and
`phone_number`. The server rejects unknown input properties. Account creation
forces active status; only the dedicated status endpoint changes it.

## Verification and UAT

From `backend`:

```powershell
node --test test/users.database.test.js test/unit.test.js test/integration.test.js test/insights.test.js test/insights.database.test.js
```

From `frontend`: `npm.cmd test`, `npm.cmd run lint`, `npm.cmd run build`.

On 23 October 2026, 80 backend test results and 14 frontend tests passed; frontend
lint and production build also passed. These cover all role guards,
creation validation, duplicate-email races, stale edits, token revocation,
reactivation, preserved request history, active driver reservations, audit-failure
rollback, the canonical 012 phone contract and concurrent last-Admin protection.

The browser walkthrough used synthetic accounts in a separate test schema and
verified create, edit, role change, deactivate, reactivate, readable history and
rejection of the only Admin's deactivation. Client acceptance and verification
against the teammate's newest driver branch remain separate integration steps.

Suggested client UAT: repeat those actions as Admin, verify that Management and
Logistics have no Users & access menu, confirm API denial for those roles, and
compare a driver's phone between Resources and the Admin directory. Check that
prior requests and approvals remain visible after their user is deactivated.

Migration 017 was applied only to the normal local schema after an ignored private
backup. A separately hosted or remote-demo schema needs its own migration and
backend restart when that deployment is approved. The backup restore was not tested.
