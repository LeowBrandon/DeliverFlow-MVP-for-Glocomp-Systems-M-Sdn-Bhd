# Project / Event own-fleet cost approval

For new requests submitted after migration 039, Internal Project / Event bookings require a separate Management cost decision. Earlier requests retain their original requirements, recorded by the server-controlled requires_project_cost_approval field. Existing bookings and approval instances are preserved.

Logistics completes request approvals and priority review, defines the DO / batch plan, then saves the Internal allocation with its selected vehicle, driver and server-calculated own-fleet estimate. The Submit saved cost action records an immutable copy of the amount, rate breakdown, request, DO, resources and allocation scope. Management reviews it from Approval queue or the request.

Only Logistics submits and confirms these bookings. Only Management approves/rejects costs. Admin can read history. A rejection needs a reason. The submitter cannot decide their own submission even if their account role later changes.

Changing the saved cost or allocation scope supersedes an unused pending/approved submission. A no-op save preserves it. A new submission needs a new decision. Card updates leave saved estimates intact until Logistics recalculates and saves a revised plan. Management approval is independent of request approval and resource conflict, capacity, contact, permit and time checks.

Confirmation consumes the approved cost once, binds it to the exact schedule / DO, and records the decision and booking in the audit trail. Failure anywhere in booking, link generation, notification or audit rolls back cost consumption and reservations. Concurrent confirmations produce one booking. A used approval cannot authorize another DO or a retry.

The earlier direct scheduling endpoint directs new Project requests to Allocate resources. Normal scheduling retains its supported paths; Project/Event shared trips remain unsupported. Outsourcing retains its independent quotation approval flow.

The reference amount uses the confirmed Subang fleet rate card. Equipment, outskirts and other unpriced extras still require agreed pricing rules. Staff-recorded actual billed cost is separate from this approved planning estimate.

## UAT

1. Submit a new Project request after migration 039. Complete request approval and the DO plan.
2. Save an Internal allocation with its estimate. Confirm should require Management cost approval.
3. Submit as Logistics. Review the amount, SST, DO and resources from Management Approval queue.
4. Reject with a reason and verify confirmation remains blocked. Submit again and approve.
5. Change attendant count or equipment scope and save. Verify the earlier cost is superseded, its decision retained and a new approval required.
6. Approve and confirm as Logistics. Check one schedule and one USED cost linked to that DO.
7. Check a second DO/retry needs its own approval. Check Admin and requesters cannot submit/decide these costs.
8. Verify earlier requests and existing POD links remain usable under their recorded requirements.
