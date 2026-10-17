# Initial backend UAT scenarios

Status: proposed, not yet signed off by Glocomp. Execute through an API client until frontend integration is available. Use approved test identities, a development database, configured pricing and reviewed demo workflows. Keep tokens private. Record actual result, tester, time, request ID and evidence for each row; no row is marked business-accepted by automated testing alone.

Execution update — 13 October 2026: assisted API verification of U01–U24 passed using the running local demo and isolated PostgreSQL fixtures. U25 remains unexecuted. See [the results and evidence](uat-results-2026-10-13.md). Client acceptance remains pending.

| ID | Scenario / action | Expected result |
| --- | --- | --- |
| U01 | Sales, Procurement and Product each submit a valid Normal request | 201; server requester ID; trusted calculated cost; one approval instance per request |
| U02 | Submit without a token, with expired/revoked token or disabled user | 401; no data inserted |
| U03 | Supply role, requested_by, status or approval cost in the request body | 400; no impersonation or cost bypass |
| U04 | Normal request omits run, has invalid date or nonpositive weight | 400; no partial records |
| U05 | Pricing is missing or no enabled workflow matches | 422; request/instance/steps unchanged |
| U06 | Test cost immediately below and equal to the reviewed workflow threshold | Correct lower-priority-number matching workflow; tie at winning priority fails closed |
| U07 | Management attempts second-level approval before Logistics | 409; no decision history added |
| U08 | Logistics approves, then Management approves a two-level request | Sequential READY transitions; final request and instance APPROVED; two actor/timestamp records |
| U09 | Wrong role/Admin attempts to bypass the configured role; requester later becomes approver | 403; no bypass or self approval |
| U10 | Reject first step, supply a reason, then attempt later approval | REJECTED; remaining steps SKIPPED; history retains rejection; later action blocked |
| U11 | Two reviewers approve the same step simultaneously | Exactly one success and one 409; exactly one decision record |
| U12 | Management edits/disables a workflow after submission | Existing snapshot remains unchanged; only later submissions use new settings |
| U13 | Non-Management/Admin tries configuration or pricing writes | 403; original settings unchanged |
| U14 | Configure a required contact policy and a maximum-weight rejection policy | Matching invalid submissions return configured 422 messages; valid submissions pass |
| U15 | Configure an unknown operator/field or invalid action | 400; invalid configuration not saved |
| U16 | Disable a policy; view configuration audit | Future submission no longer enforces that policy; before/after values identify actor and timestamp |
| U17 | Sales attempts another team's request detail/list | Detail is 404; list contains own requests only |
| U18 | Schedule pending or rejected request | 409; no schedule inserted |
| U19 | Schedule Normal MORNING at 10:00 and AFTERNOON at 15:00 Malaysia time | Accepted for correct run/date; 11:00 or wrong run/date rejected |
| U20 | Schedule a Project/Event across multiple days | Accepted on requested start date with end after start |
| U21 | Use inactive/insufficient-capacity vehicle, wrong vehicle type or non-driver user | 422; no schedule inserted |
| U22 | Schedule overlapping work for the same vehicle or driver, including simultaneous calls | One succeeds and conflicting call returns 409; adjacent [start,end) intervals allowed |
| U23 | Repeat scheduling for the same request | 409; no duplicate active schedule |
| U24 | Confirm failures midway through submission roll back all tables | No orphan request, approval instance or steps; covered by automated fault injection |
| U25 | Verify production firewall and SSO with IT | Only HTTPS web ingress; API/DB private; identity integration remains pending implementation |

Business decisions needed before sign-off: actual price formula/rates, approval thresholds and required roles, policy values, whether driver assignment is mandatory, and whether multiple deliveries should share a run. Current scheduling reserves the whole vehicle per request; batching is outside this MVP. Approvals use demo configurations until Glocomp reviews them. Functional automated tests are complete as recorded separately; human UAT and a 50-user load test are pending.
