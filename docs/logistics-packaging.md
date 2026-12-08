# Logistics packaging handoff

Sales, Procurement and Product enter an estimated total shipment weight when
submitting or correcting a delivery request. They cannot submit package rows.
Logistics records package units (BX, PL, CTN), counts, dimensions and gross/net
weights per package type in the request's **Destination & packaging** section.
Dimensions remain optional, but all three are required if any is entered.

The estimate and packaging weights are separate. Pricing, approval conditions
and scheduling capacity continue to use `shipment_weight_kg`, the requester's
estimate. Saving packaging never recalculates it. Corrections preserve existing
package rows and create fresh approvals as before. Existing records are retained;
no migration is needed.

`PUT /api/requests/:id/packaging` accepts `packages`, `expected_packages` and
`approval_instance_id`. Only an active Logistics account may call it. The request
must be pending and Logistics must not already have approved the current
instance. An outdated instance or package list returns 409 instead of overwriting
another reviewer's work. All updates and their before/after audit records commit
in one transaction. Submission snapshots and approval requirements stay intact.
Workflows without a Logistics approval step retain their configured steps;
Logistics may still enter packaging while the request is pending.

Logistics approval requires at least one saved package row. Rejection is still
possible without packaging. After approval, use the existing correction flow for
a new review rather than editing an already approved shipment silently.

## UAT

1. As Sales, Procurement or Product, open either delivery request form. Confirm
   it asks for estimated total weight and has no packaging editor.
2. Submit a request with an estimate of 25 kg. As Logistics, open its details;
   approval is disabled until packaging is saved.
3. Save two boxes, each 10 kg gross / 8 kg net, dimensions 50 × 40 × 30 cm.
   Confirm the requester estimate remains 25 kg and package total is 20 kg.
4. Confirm the price and approval levels stay the same; approve the request.
   The packaging editor closes, and the request's change history records the edit.
5. As the requester, view the saved packaging read-only. A request correction
   must preserve it and require fresh approvals.
6. In two Logistics sessions, edit the same package list. After one saves,
   the second must refresh rather than overwrite the first edit.

Verified locally on 23 October 2026: 69 backend test results passed, 13 frontend
tests passed, lint and production build passed. A browser walkthrough with
synthetic data verified the Sales form, Logistics packaging save, separate
25 kg estimate / 20 kg package weight, approval and editor locking. This is not
client acceptance or verification against the teammate's latest driver branch.
