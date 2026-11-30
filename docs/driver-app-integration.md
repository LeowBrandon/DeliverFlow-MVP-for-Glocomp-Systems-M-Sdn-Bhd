# Driver app integration and repair

Source reviewed: `feature/driver-pod` at `c5c547b`. This integration selectively
adapts its login-link/session and delivery-list work onto the current branch.
It does not replace the current router or POD services with the older branch.
SO/PO/DO snapshots, batch weights/packages, partial completion notifications,
shared-trip capacity and Management-controlled schedule changes are retained.

Follow-up source reviewed: `feature/driver-pod` at `cadfa7b`. The UAT
integration uses `codex/glocomp-business-data` as the baseline and adapts
driver branding, installation guidance, session expiry feedback and upload
retry. The driver gateway continues to use the existing route paths.

## Database

New additive migration: `026_driver_sessions.sql`. Existing migration
`017_admin_user_contacts.sql` remains unchanged. The teammate's earlier
`017_driver_sessions.sql` is not introduced with a second 017 prefix here.
Migration 026 uses the same session/login table structure and `IF NOT EXISTS`
statements, so a teammate who already applied that driver 017 need not rename,
delete or undo the applied file. Retain that ledger entry and apply 026 next.
If their migration runner requires all historical applied filenames locally,
reconcile that ledger policy before deployment; never rewrite an old checksum.

Back up the intended database first. From `backend`, run:

```powershell
npm.cmd run migrate
```

The migration has been exercised in isolated test schemas. Applying code or
committing it does not apply the migration to the business database or demo.

The follow-up adds no database migration. The live feature branch's driver
017 has the same SQL as 026. Its recipient-phone 018 imposes a rule on
historical completed POD rows. A mandatory recipient name and phone would
require an agreed rule for both staff and driver POD, plus an upgrade plan for
existing rows. Verify the target database's migration ledger before rollout.

## Login and access

- Logistics, Management and Admin: `POST /api/drivers/:id/login-link` with a staff
  bearer token. A saved canonical `driver_contacts.phone_e164` is required.
- The response returns the login URL once. Copy it privately to the intended
  driver. It is a credential: never log it or store it in browser localStorage.
  This endpoint does not send a real WhatsApp message.
- A login link is single-use, defaults to 15 minutes and redirects to
  `/api/driver/app`. Opening it creates a session that defaults to 12 hours.
- Cookie: HttpOnly, SameSite=Strict, `/api/driver` path, Secure for production or
  a configured HTTPS public origin. Session/link values are stored only as hashes.
- Configure `PUBLIC_BASE_URL` for the externally reachable HTTPS origin.
  Optional settings: `DRIVER_LOGIN_TTL_MINUTES`, `DRIVER_SESSION_TTL_HOURS`.
  The session setting permits up to 720 hours. Confirm the UAT session policy
  before configuring a 30-day session.
- `POST /api/drivers/:id/revoke-sessions` is staff-only. Lost-phone revocation
  invalidates existing sessions, unused login/POD links and legacy bearer tokens
  for that driver. Resource deactivation, phone changes and Admin role/status
  changes also revoke old access; reactivation never revives it. Logistics must
  issue fresh links when access is restored. Logout affects the current session
  only. The independently issued job-specific POD link keeps its own lifecycle.
- Today's date and delivery tabs use Malaysia time. Drivers only see assigned
  deliveries; prices, rule snapshots and internal storage keys are excluded.

Cookie-authenticated routes are mounted **before** staff bearer authentication,
including `/api/driver/deliveries/:id/page`. Existing bearer-driver read APIs are
preserved for compatibility; session writes require a matching Origin and the
`X-Requested-With: driver-app` header. Assignment/session checks run again inside
mutation transactions, after the scheduling lock, to reject stale ownership.

## POD and PWA

The same protected form and services support the driver session,
per-delivery POD links and Logistics submission. The external carrier job
link and staff submission remain supported. Closing an attempt invalidates
remaining links. Concurrent submissions create one attempt and one completion
notification. WhatsApp delivery is outside the current UAT scope.

R054: successful completion requires an uploaded JPEG/PNG photo for this schedule.
No photos, videos only, deleted photos and another delivery's photos do not
qualify. Server validation occurs before inserting a POD or consuming a link.
Uploads/deletions and submission share the scheduling lock. A failed attempt
retains the existing reason and remarks rules without requiring a success photo.

The driver shell and detail form use the exact response CSP nonce, also when
mounted in the protected demo. Manifest, icons and service worker have working
paths. The service worker only provides an offline message: it does not cache
customer deliveries, credentials, media or API responses. Submission/uploading
requires Internet. Real Android/iOS installation and camera behaviour remain
device UAT, not proven by server tests.

The shared form keeps failed uploads in memory and lets the user retry a
temporary failure per file. An uncertain response prompts the user to check
whether the server received the attachment before retrying. Invalid files
can be dismissed and reselected. Refreshing the form reloads server-confirmed
pending evidence.

## UAT checklist

1. Issue a login link to a driver with a saved phone, open it once and verify
   Today/Upcoming/History and the Malaysia dates. Reusing the login link fails.
2. Open a listed delivery without a staff token. Verify customer/address,
   SO/PO/DO and this batch's weight/packages. Another driver cannot open it.
3. Complete without a photo, with video only, and after removing the last photo:
   each is rejected without closing the attempt or consuming its POD link.
4. Upload a photo, reload the form and verify the pending attachment remains
   visible. Complete it and check immutable order snapshots, correct batch
   progress and the requester's completion notification.
5. Submit through a session and a per-delivery POD link concurrently: exactly one succeeds.
   Closed history is read-only and submitted evidence cannot be removed.
6. Check expired login/session, logout, lost-phone revocation and driver
   deactivation/reactivation. Old access must remain invalid.
7. On real devices, verify installation, camera/gallery/video, upload limits,
   denied GPS and reconnect behaviour. Check that only the failed file is
   retried after reconnecting. Submission requires internet access.

The isolated `remoteDemo` launcher enables the new DRIVER app shortcut. It
reuses/provisions an assigned synthetic delivery, issues a single-use driver
login link and opens the app list. Missing demo-only driver contact numbers use
an explicitly synthetic number; existing saved numbers are preserved. Demo
logout revokes the driver sessions it issued, even though the driver cookie's
path prevents the browser sending it to `/demo/logout`.

Other test/demo launchers retain the old POD shortcut unless `driverApp:true`
is selected. Updating source alone does not migrate/restart a running demo.
