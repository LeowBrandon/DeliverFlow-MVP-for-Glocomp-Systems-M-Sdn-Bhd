# Driver integration review — 19 October 2026

Prepared locally on `codex/driver-integration`, combining frontend checkpoint `2a5bb73` with published driver branch commit `6696dcc`. Neither main nor the working database was migrated for this preparation. No GitHub changes were published.

## Combined and tested

- Both sets of routes and integration tests are preserved. `/api/pod/:secret` and `/api/pod/:secret/submit` precede staff bearer middleware and validate a single-use, expiring, revocable secret. `/api/driver/deliveries` remains DRIVER bearer-authenticated and restricted to that driver's assignments.
- Completed shared-trip deliveries retain their load/stop usage; cancelled attempts release their usage. Retry assignment consumes capacity again. Undoing a planned schedule invalidates its link through the schedule status check.
- Link creation, replacement, revocation and POD submission use the same scheduling transaction lock as staff scheduling/resource changes. Submission rechecks link validity after locking. Inactive drivers cannot use or receive links.
- Fixed the Markdown-shaped localhost default to a real URL. URL parsing rejects credentials/query/fragment and production requires configured HTTPS. Invalid expiry settings fail closed; 72 hours remains a provisional default, not a client-approved policy.
- POD input rejects unknown fields, incomplete/invalid coordinates, inactive failure reasons and missing required remarks. Existing completion/failure records remain the audit of each attempt.

## Phone storage and migrations

**012_unify_driver_contacts.sql** is a new additive migration. Existing 006, 007, 008, 009 and 011 files remain unchanged; 010 stays reserved for the teammate's unpublished work.

The live table is **driver_contacts** with a new **phone_e164** field, e.g. `+60123456789`. Staff API responses continue exposing the existing `phone_number` property, so the frontend contract remains unchanged. New staff writes use `phone_e164`; the database accepts legacy country-code/number pairs and keeps the full number consistent. Full-number updates clear outdated split components rather than guessing international calling codes.

Migration 012 imports numbers from 008. If the two tables disagree for a driver, it aborts instead of overwriting either number. Malformed combined international numbers also fail validation. Review the conflicting driver records with the responsible user, reconcile the authoritative number, then retry the migration. The old **driver_contact_details** table retains all records and becomes a read-only historical archive; it is no longer a live contact source.

Before either developer adopts 012, confirm the teammate's unpushed work uses `driver_contacts.phone_e164` or the supported legacy pair. Coordinate any new migration number beyond 012. Do not edit applied migration files.

## Actual verification

- 18 backend unit tests passed.
- 34 isolated PostgreSQL/HTTP scenarios passed (35 Node results including the parent suite).
- Retained schema: `df_test_1792394880367_87b008da`; separate `_phones` schema tests upgrades containing data in both old contact tables, conflicting-number rollback, preserved matching numbers and legacy/new writes.
- Combined tests include driver ownership/privacy, link lifecycle, duplicate submissions, strict failure/GPS validation, shared-trip completion/cancellation/retry capacity and revocation/undo behavior.
- Final combined-branch run: 11 frontend tests, lint and build passed. No browser POD walkthrough is claimed: the published branch has no POD page.

## Still needed from the driver teammate

The fetched branch does **not** contain migration 010, multer/photo upload routes, a driver/POD frontend page or another-day rescheduling. Do not describe those as integrated. The URL returned by the API is not yet a usable end-to-end driver page in this React application.

Review this branch and phone-store contract together; receive the remaining driver commits; resolve their package/route/schema changes; then run combined API tests and a browser walkthrough including photo upload, successful POD and failed-delivery rescheduling. No public release is ready yet.

## Applying locally later

Keep the current working database and regular server unchanged until the integration review is agreed. Before switching the running API to this branch, take a private backup and run migrations using the complete coordinated migration set. This branch's code requires 006 and 012; restarting it against the old public schema will cause missing-table/column errors. Keep the regular application on the original frontend checkpoint meanwhile. Never expose the local API/database publicly.
