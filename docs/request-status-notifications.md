# Request status notifications

Migration 040 adds immutable, recipient-scoped in-app event notices alongside existing completion and amendment notices.

| Event | Recipient | Contents |
| --- | --- | --- |
| All required request approvals completed | Original requester | Request references, final approver and scheduling message |
| Request rejected | Original requester | Rejection reason and decision maker |
| Outsourcing quotation / Project fleet cost approved or rejected | The submitting Logistics user, if still active in that role | Amount, saved SO/PO/DO references, decision maker and remarks |
| Failed delivery attempt | Original requester and all active Logistics users | Attempt / DO, failure category and remarks |

Request notices are emitted at the final decision, not after each intermediate approval level. Cost notices use the immutable submitted quotation/cost scope. Failure notices use the recorded POD attempt snapshot and saved failure label. Earlier notices retain the references captured when the event happened.

The event record and operational change use the same database transaction. Unique event/recipient keys prevent duplicate notices for one approval cycle, cost decision or failed attempt. Notification failure rolls back the decision or POD submission. Successful retries can then emit the event once.

The server filters by the signed-in recipient and current access. Financial notices require a current Logistics role. A former Logistics user cannot read other requesters' events after losing operational access. Client-supplied recipient filters are rejected.

Request notifications is available to requester and operational staff roles. The workspace refreshes status notices every 30 seconds and displays the most recent update. The page combines the latest 100 status notices, latest 100 amendment notices and completion records. Notices are informational; no acknowledgement is required.

This stage provides in-app delivery. Glocomp email service configuration, real email sending, mail-failure handling, automated overdue alerts and broader department recipient mappings remain separate work.

## UAT

1. Submit a request as Sales and complete only its Logistics step. Verify no final approval notice yet.
2. Complete all required steps. Check Sales receives Request approved and another Sales user sees none.
3. Reject a Procurement request with a reason. Verify only its requester receives that reason.
4. Submit fleet cost or an outsourced quote as Logistics, then decide as Management. Verify the submitting Logistics user receives amount, decision and DO, while Sales sees no financial notice.
5. Record a failed attempt using the driver or Logistics POD page. Check the requester and Logistics receive one failure notice with reason and the correct SO/PO/DO.
6. Repeat the same final submission and verify no duplicate. Verify operational history remains accessible through View request.
