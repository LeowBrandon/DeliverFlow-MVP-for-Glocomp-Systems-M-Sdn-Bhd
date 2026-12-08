# Local backend setup and migrations

Use the existing `C:\Users\User\Projects\deliverflow` checkout and branch. Do not overwrite an existing `.env`. Prerequisites: Node.js 24, npm, PostgreSQL 18 and the existing deliverflow database/user.

```powershell
Set-Location C:\Users\User\Projects\deliverflow\backend
npm.cmd ci
# Only if .env does not already exist:
Copy-Item .env.example .env
# Edit .env privately with local credentials.
npm.cmd run db:status
```

The app reads environment configuration from the backend working directory. `.env`, tokens and passwords are excluded from Git. `.env.example` is a placeholder only. Private database TLS uses DB_SSL=true and optionally DB_SSL_CA_FILE; local loopback development can leave DB_SSL=false.

## Existing schema with migrations 001-004 already applied

Take a database backup first. Verify that 001-004 match the existing schema and were all executed; the baseline command validates table presence and representative new columns, not every constraint. It records checksums for 001-004 without executing them again, then applies 005 in the same transaction.

`npm.cmd run db:backup` creates a private, Git-ignored custom-format dump of the public schema in `database/backups/`. It defaults to the PostgreSQL 18 Windows installation; set PG_DUMP_PATH for another location. Backup creation alone does not prove restore readiness; test restore separately without overwriting the existing database.

```powershell
npm.cmd run migrate -- --baseline-existing
```

Run this only once when there is no schema_migrations ledger. Afterwards:

```powershell
npm.cmd run migrate
```

The migration runner uses a transaction and advisory lock, verifies checksums, and fails if an applied file changes. Do not edit 001-005 after applying them; add 006 and later files for future changes. Migration 005 adds token/pricing/config-audit storage, snapshot fields and conflict safeguards; it does not replace tables or seed production rates. If unique-index creation finds existing duplicates, migration fails and rolls back; investigate the data rather than deleting it.

## Fresh database (separate environments only)

Create the database and migration owner through an authorized DBA. Set the backend DB environment to that new database, then run `npm.cmd run migrate` without a baseline. Existing local deliverflow does not need recreation. Demo workflow seeds are illustrative and must be reviewed before production; the migration runner does not automatically seed them. To seed a separate development database, execute `database/seeds/001_demo_approval_workflows.sql` through a trusted SQL client. It updates configurations with matching demo names, so never run it blindly in production.

## Provision local development access

Use Glocomp-approved identities/roles. CLI access is equivalent to trusted operator access; it must not be exposed through the frontend or unauthenticated API.

```powershell
npm.cmd run access -- create-user manager@example.test MANAGEMENT Demo Manager
npm.cmd run access -- create-user sales@example.test SALES Demo Sales
npm.cmd run access -- create-user logistics@example.test LOGISTICS Demo Logistics
npm.cmd run access -- issue manager@example.test
```

Issue prints one private bearer token with an eight-hour expiry; only its SHA-256 hash is stored. Do not paste tokens into Git, screenshots, shared logs or documentation. `issue` does not modify the user's role. Revoke all issued tokens for an identity with `npm.cmd run access -- revoke email@example.test`. Deactivating app_users also blocks tokens on subsequent requests. There is no password login or AD/Google SSO in this local MVP.

Start the backend in one terminal:

```powershell
npm.cmd run dev
```

In another terminal, configure approved pricing before submitting. The example below prompts for the token rather than saving it to shell history. RM300 is illustrative, not a confirmed rate.

```powershell
$managementCredential = Read-Host 'Management bearer token' -AsSecureString
$managementToken = [System.Net.NetworkCredential]::new('', $managementCredential).Password
$managementHeaders = @{ Authorization = "Bearer $managementToken" }
Invoke-RestMethod -Method Put -Uri http://127.0.0.1:3001/api/config/pricing/NORMAL -Headers $managementHeaders -ContentType application/json -Body '{"base_cost_rm":300,"per_kg_rm":0}'
# Configure PROJECT separately using approved values.
```

Request a Sales token using `access -- issue`, then use the same secure prompt pattern to make a POST `/api/requests` with the body in [api.md](api.md). Get the resulting request, act on READY steps using the correct Logistics/Management tokens, and schedule only after APPROVED. Existing frontend functionality is a backend health check; the new request/approval/configuration screens still need frontend integration.

## Automated verification

```powershell
Set-Location C:\Users\User\Projects\deliverflow\backend
npm.cmd test
npm.cmd run test:integration
npm.cmd run test:approval-demo
Set-Location ..\frontend
npm.cmd run lint
npm.cmd run build
```

Integration tests require local PostgreSQL access and CREATE SCHEMA privilege. Each run creates a uniquely named `df_test_...` schema in the configured database, applies migrations there and exercises real HTTP routes with synthetic users/tokens. It never drops schemas or clears existing data. Retained fixtures are not production data; a DBA can inspect them and approve later cleanup. The tests are opt-in (`npm test` runs only unit tests). Run them against a dedicated test database in CI. The intentional transaction-fault test emits `API operation failed: P0001`; a passing test proves all inserted request/instance/step rows rolled back.

If Codex reports `connect EACCES 127.0.0.1:5432`, run the commands above in your own PowerShell terminal, or allow the specific local database test command. This is an execution sandbox restriction, not evidence of an incorrect password. Actual SQL permission errors require the DBA to grant the required test schema or migration permissions. Never work around the problem by exposing PostgreSQL publicly.
