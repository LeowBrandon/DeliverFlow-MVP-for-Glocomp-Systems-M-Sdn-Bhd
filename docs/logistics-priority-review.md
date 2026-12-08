# Priority and Urgency — Logistics and Management

Agreed responsibility: Logistics and Management may both set request Priority and
Urgency. Sales, Procurement and Product describe timing needs in Requirements.
Admin cannot edit request-level priority or urgency. Management/Admin rule
configuration authority still does not grant a right to bypass approvals.

## Operation

- New requests receive server-controlled `NORMAL / NORMAL` and **Awaiting
  Logistics / Management review**. Client-supplied priority, urgency or review metadata is
  rejected, including on corrections.
- Logistics or Management opens the request and uses **Priority & urgency review**.
  Select Low/Normal/High and Normal/Urgent, enter a reason and confirm.
- Confirmation holds the configuration and scheduling locks, validates the
  current business policies, selects the current matching workflow and creates
  a new approval snapshot. The existing trusted cost/pricing snapshot is retained.
  Conditions use the original requester role, never the reviewer's editor role.
- Every explicit review starts a fresh approval cycle, including confirming Normal.
  Earlier steps, decisions and request snapshots are retained; nothing is silently
  carried forward as an approval. An audit records actor, reason, previous/new
  values, the reviewer role and both instance IDs. Packaging remains intact.
- New/corrected requests cannot be approved or scheduled until the Logistics / Management
  priority review is complete. Rejection remains possible without a review.
- An allocation draft tied to an earlier snapshot must be reviewed and saved
  against the current snapshot before confirmation. The existing allocation UI
  saves the current form against the latest instance before confirming.
- Request corrections preserve the last reviewed values, reset the review
  requirement and restart approval. The requester cannot downgrade the values.
- Logistics or Management can re-review pending or approved requests with no active booking.
  A planned booking must be undone with its normal audited action first. Started
  and completed deliveries, rejected and cancelled requests cannot be reprioritized.
- Concurrent/stale reviews return 409. Invalid policy/workflow or failed audit
  rolls back values, review status and approval supersession together.

## Migration and legacy records

Additive migration: `020_logistics_priority_review.sql`. Apply with
`npm.cmd run migrate` in `backend` after a private backup; build `frontend` and
restart the service. Migrate an isolated demo schema separately if used.

Historic requests retain their values and existing approval requirements. They
are not silently labelled as reviewed: the UI says the review was
not recorded. They do not gain a retroactive approval blocker. New requests and
any subsequent correction explicitly require the new review. A voluntary
Logistics / Management re-review of a historic unscheduled request starts fresh approval.

The initial Normal values still undergo the existing submission validation and
workflow selection. Keep a valid initial Normal workflow configured; an authorised reviewer
then re-evaluates using confirmed values. This is not a permission to ignore
configured rejection policies during submission.

## UAT

1. Sales/Procurement/Product: no Priority/Urgency controls on new/correction forms.
2. Submit a request: Normal/Normal, Awaiting Logistics / Management review.
3. Try forged fields through the API: 400; other roles on the review API: 403.
4. Logistics or Management confirms Normal or sets High/Urgent with a reason.
5. Verify current policy validation, chosen workflow and new approval instance.
6. Verify historical snapshots and decisions have not changed; packaging remains.
7. Complete required approvals and allocate resources as before.
8. Correct an unscheduled request: priority values remain, a new review is required again.
9. Started/completed requests stay locked; planned bookings require audited undo.

Tests: `node --test test/priority.integration.test.js` plus the existing regression
suites. Tests cover role enforcement, forged fields, policy rollback, workflow
selection, correction behavior, concurrency, history and audit failure.

Verified on 23 October 2026: 116 backend test results and 17 frontend tests passed;
frontend lint/build passed. Browser UAT submitted a Sales request without priority
controls, verified Normal/Normal awaiting review, switched to Logistics, saved
High/Urgent with an audited reason, completed packaging and advanced the new
Logistics approval to Management. Migration 020 was applied to the backed-up
local and demo schemas without changing historic request values. Demo reviewer
accounts, existing data and public tunnel were retained.

Management permission update: both fields are now editable by Logistics and
Management, enforced independently in the API route, service and frontend.
No migration after 020 is needed for this permission change. Tests additionally
verify Management policy rejection, recorded reviewer identity, preservation of
packaging/decisions, fresh approval after Management edits and scheduled-record
locks. Concurrent Logistics/Management edits accept exactly one current snapshot.

Verified for the Management permission update: 117 backend test results and 18
frontend tests passed; frontend lint/build passed. Browser UAT signed in as
Management, changed Normal/Normal to High/Urgent with a reason, and confirmed
that the request remained Pending with Logistics approval first. The audit
record identifies the Management actor. No new migration or data rewrite was
required. The existing demo was updated and both reviewer accounts rechecked.
