# Frontend and scheduling handoff — 19 October 2026

Follow-up: a combined local review branch is now documented in [driver-integration-review.md](driver-integration-review.md). The unresolved items below describe the original frontend checkpoint; migration 012 and its phone-store adapter have since been prepared and tested on that separate branch, pending teammate review.

Branch: `codex/frontend-api-integration`. Local feature checkpoint; push and merge are separate actions.

## Scope

React portal integrated with the existing authenticated API: requests, approval/history, scheduling, configurable workflows/policies/pricing, Glocomp light theme, weekly Sales availability, shared trips, resource editing and deactivation, driver phone registration, same-number request corrections with fresh approval and planned-booking undo. Availability is advisory; submission/approval do not reserve capacity.

## Verification

- User reported completing the manual walkthrough: whole-vehicle booking visible to Logistics and Sales; create/approve/assign another request to a shared trip; remaining load/stops decrease. This is a user-reported local walkthrough, not client sign-off.
- Re-run on 19 October: 11 frontend tests, 17 backend unit tests and 27 isolated PostgreSQL/HTTP integration scenarios passed (28 Node results including the parent suite). Frontend lint and build passed.
- Integration schema retained: `df_test_1792394394912_2d4fcec6`. No public-schema delivery records were changed by this test run.
- Earlier synthetic browser checks and screenshots are documented in `frontend-verification.md` and `shared-trip-availability.md`.

## Driver/POD integration checklist before merge

1. Our additive migrations are **007 shared trips, 008 driver contacts, 009 approval versions, 011 availability settings**. Teammate owns **006 and 010**. Do not renumber or edit migrations already applied to any shared database; coordinate the final ordered migration set and checksums.
2. **Unresolved phone-table overlap:** this branch reads/writes `driver_contact_details` from 008. Teammate's 006 reportedly uses `driver_contacts`, but that migration is not present in this checkout. Inspect its actual schema first, agree one canonical store, then add a new migration/adapter to preserve existing numbers and resolve conflicting entries. This is not yet integrated.
3. Preserve driver link routes before the staff bearer-authentication middleware when combining routers. Those routes still need validated link-secret authentication, expiry and revocation. Confirm the mounted frontend/API prefixes from the teammate's code; this branch has no public POD routes yet.
4. Merge backend `package.json` and lockfile together for the teammate's multer addition. This branch does not add multer.
5. Shared scheduling and resource edits use `SCHEDULING_LOCK = 7512403`. Coordinate driver cancellation/rescheduling so cancelled schedules release capacity while completed schedules continue consuming their original trip budget. Cancelling a request's schedule does not cancel the parent trip's vehicle reservation.
6. Preserve approval-instance version filtering (`superseded_at IS NULL`), original snapshots and decision history when merging request routes/services.
7. Re-run tests on the combined branch and walk through POD completion, cancellation/reschedule, expired/revoked links, photos and shared-trip capacity before merging.

## Remaining work

Driver/POD integration and phone-store consolidation, approved real pricing/policies/zones, client UAT sign-off, corporate SSO and production deployment/security/load testing. AI remains separate pending evaluation. Infrastructure diagrams and draft hardware output are outside this feature checkpoint.

Deployment: take a database backup, run `npm.cmd run migrate` from `backend`, restart the API, and rebuild the frontend. Use the complete coordinated migration set; this checkout intentionally lacks the teammate's 006/010. Never commit `.env`, real access tokens or database dumps.
