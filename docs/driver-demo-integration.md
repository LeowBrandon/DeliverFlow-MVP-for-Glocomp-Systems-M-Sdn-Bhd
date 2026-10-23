# Driver/POD demo integration

Selectively integrated the new driver services and unchanged migrations from
`feature/driver-pod` commit `e882a0b`, preserving the packaging handoff and Admin
user-management work on this branch. This is not a Git merge of that branch.

## Routes and CSP

- `GET /pod/:secret`: server-rendered driver page in both the normal backend and
  the isolated demo. The Vite development proxy also forwards `/pod`.
- `GET /api/pod/:secret`: delivery JSON. No doubled `/api/api` prefix.
- `POST /api/pod/:secret/photos`, `/videos`, `/submit`: capability-link access,
  mounted before bearer authentication. Invalid, expired, revoked or consumed
  links cannot access active delivery data or submit uploads.
- `GET /api/driver/deliveries` and `/:id`: bearer-authenticated Driver endpoints,
  scoped to the verified driver's own assignments.
- `POST` / `DELETE /api/schedules/:id/pod-link`: Logistics/Management/Admin.
- `GET /api/schedules/:id/media`, `GET /api/pod-media/:id`: staff-only metadata
  and private bytes, with Logistics/Management/Admin authorization.

The page renderer accepts the response nonce. Its inline style/script use the
same value as the response CSP. Invalid-link pages receive the same protection.
No `unsafe-inline` exception is added. POD responses use `no-store` and
`no-referrer`. The script sends requests to `/api/pod`, rounds device GPS values
to the API's supported precision, and disables submission while uploads run.

## Demo behavior

After protected demo login, selecting **DRIVER** returns a relative POD URL for
the reviewer's assigned synthetic delivery. The client cannot choose another
driver or schedule. Valid links are cached only in server memory, stored hashed
in PostgreSQL, and capped by demo expiry. Existing role accounts and passwords
are retained.

If there is no current open assignment, the demo-only fixture builder creates
a synthetic Project delivery using the normal pricing, packaging, approval and
scheduling services. The mapped role accounts must remain active with their
expected roles; configured validation and approval rules are not bypassed. A
fresh vehicle and a free driver interval avoid conflicting reservations. An
independent schema-scoped lock serializes fixture preparation.

Completed attempts remain closed. Selecting DRIVER again chooses another open
assignment or prepares a fresh synthetic attempt; it does not reset history.
The POD page provides **Back to demo roles** before and after submission.

For Logistics, open the request under **Delivery records**, expand **POD photos /
videos** for its schedule and select **View media**. The UI fetches bytes with
bearer authorization and creates a temporary browser object URL, revoked when
closed. The demo CSP allows these image/video previews without exposing storage
paths or creating public media URLs.

## Migrations and storage

Migrations 006, 012, 014 and 016 were copied unchanged. They were tested alongside
017, then applied to the local and isolated demo schemas after private backups.
Existing requests were retained. Migration 012 keeps the canonical driver phone
contract used by Resources and Admin.

`pod_photos.storage_ref` is a server-generated relative key, not a public URL.
The current adapter stores private files under `POD_STORAGE_ROOT`; the live demo
uses its ignored private directory. Standard backend uploads are Git-ignored.
Only the storage adapter needs replacement for Glocomp's approved private store.

Uploads and final submissions share the scheduling transaction lock. The file
count cannot be exceeded by concurrent uploads, and a successful upload cannot
race submission and remain unbound. Failed database writes can leave an orphaned
private file; automated orphan-file cleanup is not implemented. JPEG/PNG/MP4 are
recognized by headers with size/count checks, not full media decoding. Production
malware scanning and actual device testing remain deployment/UAT work.

## Verification — 23 October 2026

- 90 backend test results passed: existing rules, reporting, packaging, Admin,
  protected demo and the new end-to-end POD suite.
- 15 frontend tests, lint and production build passed.
- Browser: protected role picker → DRIVER → actual nonce-protected page → file
  upload → completion → Logistics → authenticated photo preview. Image decoding
  was confirmed in the browser. GPS-unavailable fallback remained usable.
- Public HTTPS demo: both reviewer logins, all seven roles, Driver redirects,
  page/CSP nonce matching, JSON route, reporting and Admin APIs passed. Fresh
  synthetic driver assignments are ready for reviewer testing.

The browser evidence uses a synthetic PNG, not a real delivery photo. Real phone
camera capture, GPS permission/accuracy and video playback need device UAT.
Backups were created; backup restore was not tested. The temporary public demo
still depends on this computer, PostgreSQL, the demo process and its tunnel.

Backend verification:

```powershell
node --test test/pod.integration.test.js test/demo.test.js test/users.database.test.js test/unit.test.js test/integration.test.js test/insights.test.js test/insights.database.test.js
```
