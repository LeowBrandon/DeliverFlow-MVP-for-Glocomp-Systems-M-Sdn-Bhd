# Management reporting verification — 21 October 2026

This records tests run in this local checkout. It does not claim client
acceptance, production load capacity or a real-model benchmark.

| Check | Result |
| --- | --- |
| Backend rules/validation and reporting unit tests | 28 passed |
| Local PostgreSQL reporting and existing integration suites | 40 test results passed (7 reporting scenarios, 31 existing scenarios, plus their parent tests) |
| Frontend tests | 13 passed |
| Frontend lint | Passed |
| Production frontend build | Passed, including final report-card spacing correction |
| Isolated demo authentication, roles, CSRF and expiry suite | 1 passed |
| Local health/database health, unauthenticated access and migration smoke | Passed |
| Public-demo browser: Management report, known totals, fallback, feedback, date reset and empty period | Passed |

Retained test schemas:

- `df_ai_test_1792556089976_c9ed0bd4`
- `df_test_1792556089978_a4abbc2e`
- `df_demo_1792556210410_00c1aea0`

Database tests cover exclusions, missing estimates, requested-date bounds,
Malaysia midnight, cancelled schedule history, shared trips, server-enforced
Management/Admin permissions, rejection of client-supplied facts, model protocol,
invalid-output fallback, actor-scoped feedback, revocation and role changes.
The protocol test uses a controlled HTTP fixture. No real model was contacted.
Unit tests also cover timeout, bounded concurrency/cache, duplicate work,
allowlisted endpoints and audit failures.

Migration 015 was applied to public after a private backup and separately to the
existing isolated demo schema. Backup restore was not tested. Delivery records
were not modified by the migration. Demo records, passwords, public URL and
31 October 2026 23:59 Malaysia expiry were preserved; the demo server was resumed.

Public browser UAT compared the report with the synthetic workspace: 3 eligible
deliveries, 2 pending approvals, 0 approved without scheduling, RM900 estimates.
Generation returned **Standard summary** with **AI is not enabled**. Useful
feedback saved. Changing dates cleared the old report and feedback. An empty
period showed zero counts and unavailable completion rate/estimated cost.

Remaining: Brandon's approved model endpoint, actual model JSON compatibility,
usefulness/latency evaluation, client UAT and production authentication/network
testing. No delivery-risk assistant or individual-delivery AI ranking is included.
