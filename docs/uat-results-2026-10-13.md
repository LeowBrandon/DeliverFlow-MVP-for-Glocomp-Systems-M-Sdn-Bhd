# Assisted backend UAT results — 13 October 2026

**API result: PASS for U01–U24 within the documented demo/MVP scope. U25 was not executed.** This is agent-executed API acceptance verification, not client acceptance or frontend usability sign-off. Demo pricing and approval requirements still require business confirmation.

Executed by Codex at the user's request, continuing the user's existing local walkthrough. Tested checkout: `bb15476155b3ee9ef6e2d4daf8ff326c17f705df`, with additional local UAT tests and runner. Application code and migrations were not changed during this UAT.

## Execution evidence

| Run | Result | Scope |
| --- | --- | --- |
| `node scripts/runLocalUat.js --confirm-local-demo` | 13 checks passed | Real running API at 127.0.0.1:3001; existing public-schema demo |
| `npm.cmd run test:integration` | 20 scenarios passed; Node reports 21 including the parent harness | Real PostgreSQL and HTTP server in isolated schema `df_test_1791822661135_ec9817c8` |
| `npm.cmd test` | 17 unit tests passed | Typed rule operators, validation, scheduling and migration checksums |
| `git diff --check` | Passed | Local test and documentation changes |

The running-API evidence is saved in [local-api-latest.json](uat-evidence/local-api-latest.json). This run started at **00:29:34 Malaysia time on 13 October 2026** (16:29:34 UTC on 12 October). The expanded isolated suite ran at approximately 00:31 Malaysia time. A compact isolated-suite receipt is saved in [isolated-2026-10-13.json](uat-evidence/isolated-2026-10-13.json).

The intentional rollback test emits `API operation failed: P0001`; this is the injected failure whose full transaction rollback is asserted, not an unresolved application error.

## Completed live walkthrough

- Verified existing Sales user 1, Logistics user 2 and Management user 3 through `/api/me` using temporary credentials.
- Verified request **1**, `UAT Demo Customer`, Project/Event, 10 kg, server cost **RM300**, status **APPROVED**, and the two original approval records created during the user's walkthrough.
- Created schedule **1** for request **1**, vehicle **1 / UAT-VAN-001**, **14 October 2026, 09:00–17:00 Malaysia time**, status **PLANNED**, scheduled by Logistics user 2. The database/API UTC interval is 01:00–09:00Z. Driver assignment is empty, which the current MVP permits.
- Verified Sales cannot schedule (403), duplicate scheduling is blocked (409), unauthenticated reads are blocked (401), Sales cannot read workflow configuration (403), and client-submitted approval cost is rejected (400).
- Created a clearly labelled **UAT Conflict Probe request 2**. Early Management approval was blocked (409), then Logistics and Management approved in order. Booking the same vehicle for 12:00–13:00 on 14 October was blocked (409), with no schedule inserted for request 2.
- Re-read request 1: both original decision records were unchanged, and exactly one active schedule exists.
- Revoked only the three temporary tokens created by this runner and verified each now returns 401. The user's earlier tokens were not modified. No token values or hashes are included in this report.

## Checklist mapping

“PASS” below means the described API behavior was observed and asserted against demo fixtures. It does not certify that the underlying business rule is approved by Glocomp.

| ID | Result | Observed evidence |
| --- | --- | --- |
| U01 | PASS — isolated | Sales, Procurement and Product each submit; server requester/cost and approval steps checked |
| U02 | PASS — isolated + live | Missing, expired, revoked and disabled-user credentials return 401 |
| U03 | PASS — isolated + live | Client role, requester ID, status and cost properties return 400 |
| U04 | PASS — isolated | Missing Normal run, invalid calendar date, zero/negative weight return 400; row count unchanged |
| U05 | PASS — isolated | Missing pricing and disabled/no-match workflow return 422; no partial submission |
| U06 | PASS — isolated | RM499.99 selects one-step flow; RM500.00 selects two-step flow; winning-priority tie is blocked |
| U07 | PASS — isolated + live | Management cannot act before Logistics; returns 409 |
| U08 | PASS — isolated + live | Logistics then Management transitions request/instance to APPROVED with actor/time history |
| U09 | PASS — isolated | Admin cannot substitute for Logistics; changed requester role still cannot self-approve |
| U10 | PASS — isolated | Rejection requires remarks, skips later steps, blocks later approval/scheduling and preserves one decision |
| U11 | PASS — isolated | Concurrent same-step decisions yield one 200, one 409 and one history record |
| U12 | PASS — isolated | Old instance retains Logistics/Management after workflow edit; new instance uses Admin; disabled flow blocks new requests |
| U13 | PASS — isolated + live | Requester/Logistics configuration writes are denied; configuration row count unchanged |
| U14 | PASS — isolated | Urgent contact is required; configured weight limit accepts 100 kg and rejects 100.01 kg with the configured message |
| U15 | PASS — isolated | Unknown condition, unsupported operator and invalid action return 400; invalid rules not stored |
| U16 | PASS — isolated | Disabling policy permits future matching requests; audit contains creator/editor, timestamps and before/after flags |
| U17 | PASS — isolated | Other team's request detail returns 404; Sales list contains only Sales-owned requests |
| U18 | PASS — isolated | Pending/rejected requests cannot be scheduled; 409 |
| U19 | PASS — isolated | Normal MORNING 10:00 and AFTERNOON 15:00 succeed; wrong run/date/time is rejected |
| U20 | PASS — isolated + live | Live Project delivery accepts 09:00; isolated Project interval spans multiple days |
| U21 | PASS — isolated | Inactive/insufficient/unknown-capacity vehicle, wrong type, non-driver and inactive driver return 422 |
| U22 | PASS — isolated + live | Vehicle/driver overlap blocked, including concurrent requests; adjacent intervals accepted |
| U23 | PASS — isolated + live | Duplicate active schedule returns 409; live request retains exactly one schedule |
| U24 | PASS — isolated | Injected failure after request/instance insertion rolls back request, instance and steps |
| U25 | NOT EXECUTED | Production firewall, HTTPS and real SSO require deployed infrastructure and IT validation |

## Retained test data and remaining acceptance work

Public demo request 1 is approved and scheduled. Public demo request 2 is approved but intentionally unscheduled after the conflict test; it is not a real delivery. Vehicle 1 remains the UAT vehicle. No existing records were deleted, no public pricing or workflow configuration was changed by this run, and the isolated schema is retained for inspection. Cleanup requires a separately approved action.

The local UAT runner is deliberately opt-in because it mutates the public demo: it requires `--confirm-local-demo`, a loopback database, the exact demo identities/request markers and the expected date. It reuses an existing matching request-1 schedule, but creates a new conflict probe on each successful rerun. Do not run it against production.

Before business acceptance, confirm actual rates, approval roles/thresholds, policy values, optional-driver behavior and whether multiple deliveries should share a vehicle run. Frontend walkthrough, driver functionality, production deployment/SSO, backup restore and 50-user load verification remain separate work. No human or client acceptance is asserted here.
