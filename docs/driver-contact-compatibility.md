# Driver contact integration review — 21 October 2026

Migration 012 makes `driver_contacts.phone_e164` authoritative and turns
`driver_contact_details` into a read-only archive. Resource lists must keep
the API alias `phone_number` and the newer `preferred_name` field.

Checked and corrected these other paths on the business-data branch:

- Active driver dropdown (`GET /api/drivers`).
- Resource list (`GET /api/config/drivers`).
- Driver creation (`POST /api/config/drivers`).
- Driver edit and current values used in edit/status audit history.
- Private business-resource import (already compatible, now uses the same helper).

`backend/src/services/driverContacts.js` centralizes store selection and phone
reads/writes. After 012 it never falls back to an archived phone when a canonical
row is missing. Before 012 it supports this branch's existing 008 table. The
choice is checked against the current database schema on every operation, so a
running process does not cache the old store across a migration. SQL identifiers
come from fixed code descriptors; phone and actor values remain parameterized.
Driver creation/edit and their audit records retain the existing transactions.
Existing permissions and the frontend `phone_number` response field are preserved.

Remaining archive references in runtime code are confined to the explicit
pre-012 compatibility descriptor. Migration 008 and test assertions legitimately
still reference the old table. No applied migrations were edited and no new
migration is needed for this code fix. Driver public-route placement is unchanged.

## Verification

Passed 28 backend unit tests and 41 PostgreSQL/integration/demo test results.
The contact regression executes the actual 012 SQL (copied from the driver
branch to `backend/test/fixtures/012_unify_driver_contacts.sql`) after creating
the 006 contact-table shape in an isolated schema. The fixture is not a new
application migration. On a merged checkout that already applied 012, the test
uses that resulting store instead of reapplying the fixture.

The test covers creating a driver after 012, imported driver names/phones,
both list endpoints, editing a migrated driver's phone while its archived value
stays stale, audit before/after values, deactivation, and unchanged archive rows.
It confirms the actual archive trigger rejects writes. Existing regression
scenarios before that migration switch exercise the pre-012 path as well.

Retained schema: `df_test_1792560883085_d2213b8b`. Only isolated test schemas were
changed; no contact consolidation was applied to the business or demo schema.

When resolving the teammate's merge, retain the canonical live-table behaviour,
the `preferred_name` field and the public driver routes before bearer middleware.
