# Verification receipt — 12 October 2026

Repository: `C:\Users\User\Projects\deliverflow`; branch: `chore/database-foundation`.

Update — 13 October 2026: the foundation was merged to main, and the user subsequently requested assisted API UAT. The expanded run passed 13 live-API checks, 20 isolated integration scenarios and 17 unit tests. See [the UAT results](uat-results-2026-10-13.md). The tables below preserve the original implementation verification.

## Actual results

| Check | Result |
| --- | --- |
| `backend: npm.cmd test` | 17 unit tests passed; no skipped tests, including migration line-ending portability |
| `backend: npm.cmd run test:integration` | 15 PostgreSQL/HTTP scenarios passed; Node reports 16 tests including the parent harness |
| `backend: npm.cmd run test:approval-demo` | Three expected workflow/role sequences asserted; missing Normal cost blocked |
| `backend: node scripts/smoke.js` | Local `/api/health` and `/api/db-health` returned 200/ok; unauthenticated requests returned 401; ledger contains 001-005 |
| `backend: npm.cmd run migrate` after application | Passed, no migrations reapplied |
| `frontend: npm.cmd run lint` | Passed |
| `frontend: npm.cmd run build` | Passed |
| `git diff --check` | Passed |
| Secret/exclusion review | `.env`, local backup and generated dist are ignored; no matching hardcoded credential patterns found in reviewed implementation/documentation files |

Functional scenarios cover server-side roles and ownership, expired/revoked/disabled identities, forged cost/identity rejection, all three requester roles, decimal server pricing, snapshot preservation, sequential and same-level approvals, optional-step semantics, rejection/audit history, duplicate-decision races, self-approval after role change, fault-injected multi-table rollback, configuration permissions, policy enforcement/disable, rule-priority conflicts, vehicle capacity, exact Malaysia departures, multi-day project scheduling, adjacent intervals and concurrent vehicle/driver conflicts.

Initial test runs found a test-pool password-copy problem and a PostgreSQL ambiguous parameter type in approval completion. Both were corrected before the successful runs. The intentional fault-injection scenario emits PostgreSQL code P0001; it returns a generic 500 and verifies that no partial records remain.

## Local database actions

- Verified the original public schema contained the ten expected tables and the existing approval examples ran.
- Created a custom-format public-schema backup before migration: `database/backups/before-005-2026-10-12T11-03-23-278Z.dump` (37,494 bytes). It is private and ignored by Git. Restore was not tested.
- Recorded checksums for already-applied 001-004, then successfully applied additive migration 005 to the existing local deliverflow public schema. No existing business rows were deleted or reset. Original migrations were not edited.
- Integration data lives only in generated `df_test_...` schemas. Failed and successful test fixtures are retained for inspection; no cleanup/drop was attempted. The final-run namespace is shown in the integration output. Each rerun creates another namespace.
- No production rates or identities were inserted into the public schema. Submission requires approved pricing and trusted operator-provisioned user access.

## Git review and remaining work

The starting checkout already had modified backend package/lock/server files and untracked database/src/scripts foundation files. These were preserved and extended. The backend dependencies (`pg`, `dotenv`) and existing migrations were already present in the starting workspace; no new package dependency was introduced by this implementation. Review untracked files as well as `git diff`, because Git's normal diff stat does not count untracked files.

At the initial verification, no commit, push, merge or remote PR had been performed. The user subsequently authorized publishing this branch for teammate development; consult Git history and the remote branch for current publication status. [pull-request.md](pull-request.md) is the prepared PR description, and [driver-handoff.md](driver-handoff.md) explains the driver integration boundary. Human UAT, frontend feature integration, actual business-rule approval, AD/Google SSO implementation, deployment/backup restoration and the 50-user load test remain unverified or pending. The architecture sizing is a proposed starting point, not a tested capacity result.
