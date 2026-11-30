# Delivery area suggestions by state / region

## Agreed scope

Normal and Project / Event request forms show only suggestions explicitly linked
to the selected state / region. Users can still type an unlisted area. Changing
the selected region clears the area field to avoid carrying a different state's
area into a submission. Region-to-zone mapping remains server-controlled.

A successful new submission or request correction remembers its nonblank area
under its selected region. This happens in the same transaction as the request,
approval snapshot and audit record: failed validation or a failed audit creates
neither a request nor a new suggestion. Without a selected region, the request
can still use the existing manual-zone flow but teaches no area suggestion.

Names are trimmed and deduplicated case-insensitively per region, with a database
unique index protecting concurrent submissions. Different states may have the
same area name. Names are user-entered suggestions, not verified geography or
route approval. For International, suggestions are grouped under that region;
the existing destination-country field is still required.

## Management / Admin

Business details contains a Delivery areas / localities section: filter by
region, add, edit name / region, and delete with an explicit confirmation.
Only Management / Admin can write these configuration endpoints. Requester
teams learn suggestions only as part of their normal authorized submission.
All changes are audited with actor and before / after values.

Deletion removes a suggestion only. Existing requests and their approval / POD
snapshots retain their recorded text. Later successful submission of the same
area may add it again, as agreed. Users can still type a deleted area manually.

## Migration and deployment

New file: `023_region_locality_suggestions.sql`. No applied migration is edited.
Coordinate number 023 with the driver teammate before integration; this feature
does not change driver authentication or the batch / DO interface.

The migration adds stable IDs and a nullable region reference to the existing
locality table, replaces its global name primary key with the ID primary key,
and adds a normalized per-region unique index. Original workbook suggestions
are retained as unassigned because the source did not define state mappings.
Management / Admin can assign them by editing. They are not shown as suggestions
for every state. Existing requests with an explicit known region and nonblank
area seed distinct region / area pairs; their stored contents are not changed.

Before updating an existing installation, back up its database and apply the
normal migration runner from `backend`:

```powershell
npm.cmd run db:backup
npm.cmd run migrate
npm.cmd run db:status
```

Use application code and frontend build from this feature together with 023.
Do not deploy the new catalog API before the migration. No production database
or public demo schema was migrated during this implementation's isolated tests.

API (all paths below have the `/api` prefix):

- `GET /business-details`: assigned suggestions for active regions only.
- `GET /config/business-details`: all suggestions, including unassigned rows.
- `POST /config/business-details/localities`: `{name, destination_region}`.
- `PUT /config/business-details/localities/:id`: `{name, destination_region}`.
- `DELETE /config/business-details/localities/:id`: delete the suggestion only.

## UAT

1. Submit a Normal request to Johor with a new area, e.g. Skudai. Reopen the form:
   Johor includes that suggestion; Pahang does not. Manual typing remains usable.
2. Repeat with a Project request and Procurement / Product accounts. Repeated
   capitalization / outer-space variants create one suggestion per state.
3. Submit an invalid request with a new area: no suggestion should appear.
4. As Management, add an area; as Admin, edit its name / state. Verify the
   original submitted request and approval snapshot still show the old text.
5. Delete the suggestion, verify it disappears, then submit that area again:
   it returns. Check Configuration audit for add, edit and delete records.
6. Sales, Procurement, Product, Logistics and Driver cannot call area-management
   endpoints. Unauthenticated requests are denied.
7. Assign an unassigned workbook area to a state. It appears only for that state.

Verification on 26 October 2026: 145 backend results (40 critical-workflow,
104 regression and 1 migration preservation test), 21 frontend tests, lint and
build passed. Coverage includes cross-role authorization, concurrent
deduplication, re-add after delete, audit rollback and historical snapshots.
Browser UAT verified Management add / edit / filter / cancel deletion, Sales
state changes, successful Normal submission and correction, and the learned
area appearing in the Project form. It used a separate synthetic schema, not
live Glocomp records. Actual deletion and re-add were verified by HTTP tests.

The subsequent region / transport management feature also requires migration
024; see [business-details-management.md](business-details-management.md).

## Focused review of migration 023 — 26 October 2026

The published 023 SQL was left unchanged. Two focused migration tests pass:

- Existing suggestions and request text are retained. Only explicit recorded
  state / area pairs are backfilled; state renaming in 024 moves suggestions
  without rewriting historical requests.
- A real pre-023 schema and ledger are upgraded through `scripts/migrate.js`.
  Legacy case / outer-space duplicate names intentionally make the new unique
  index fail. The runner rolls back the entire upgrade: original rows and name
  primary key survive, no new ID column or 023/024 ledger entry remains.
  Correcting only that synthetic fixture permits retry. A second successful run
  skips applied files, preserving both rows and ledger unchanged.

Read-only preflight of the existing local business schema found zero normalized
duplicate-name groups and zero incoming foreign keys to the old locality key.
023 / 024 were not applied there by this review. These observations are specific
to that database at review time; run equivalent checks on the actual deployment
target before its backed-up upgrade:

```sql
SELECT lower(btrim(name)), count(*)
FROM delivery_localities GROUP BY lower(btrim(name)) HAVING count(*) > 1;

SELECT conrelid::regclass AS referencing_table, conname
FROM pg_constraint
WHERE contype='f' AND confrelid='delivery_localities'::regclass;
```

Resolve unexpected duplicate data / external dependencies explicitly before
migrating. Do not delete rows automatically or edit an applied migration.

Run the focused verification from backend:

```powershell
node --test test/localities.migration.test.js
```
