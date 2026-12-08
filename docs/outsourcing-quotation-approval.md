# Outsourcing quotation approval — R040 agreed workflow

Implemented locally on 4 November 2026 following explicit agreement:
**all new outsourced Normal and Project/Event bookings require Management
quotation approval before Logistics may confirm them.** Delivery-request
approval is still separately required. Admin cannot bypass either process.

## User workflow

1. Logistics saves an outsourced allocation with provider, outsourcing reason,
   delivery/work/arrival times and its delivery/DO scope. Drafts do not reserve
   transport. A plan with an existing non-cancelled booking cannot be quoted
   again as a new booking.
2. Under **Outsourcing quotation & Management approval**, Logistics enters
   amount in RM and a required validity date. Supplier quotation reference and
   notes are optional. Source may be a phone/WhatsApp quote; no attachment is
   required. Zero is allowed explicitly; unknown is not a quotation amount.
3. Submit creates a PENDING immutable proposal for the **saved** allocation,
   not unsaved edits in the form. Optional PDF/JPG/PNG files can be added or
   removed while pending. Up to five files, 10 MB each. These are technical
   limits, not a retention policy. MP4 belongs to the existing POD workflow,
   not supplier quotation attachments.
4. Management opens the quotation in Approval queue or the request, reviews
   the price/provider, order and batch references, quantities/weight, location,
   timing, equipment/manpower, reasons and any attachments, then approves or
   rejects. Rejection needs a reason. The issuer cannot decide their own
   proposal even if later promoted to Management.
5. Logistics confirms the saved allocation after quote approval **and** all
   delivery-request approvals/readiness/conflict checks. The booking records
   its exact approved quote ID/amount/reference/validity/approver and marks
   that quote USED in the same transaction.

Only Logistics submits quotations and confirms outsourced bookings; only active
Management decides them. Existing Management/Admin internal-fleet booking rights
are preserved, and operational roles can read quote history/files. Sales,
Procurement, Product and Driver cannot read/write these financial endpoints.
Approving a quotation does not auto-approve the request, reserve a provider,
send WhatsApp, create a driver link or record a payment. Existing driver UAT
message generation still happens only as part of a successful booking.

## Scope changes and approval validity

Each proposal captures its request approval-cycle ID, supplier snapshot, request
and batch/DO details, package/weight/site requirements and commercial allocation
plan. The server builds and checks this snapshot; callers cannot provide their
own approval status, scope/fingerprint, approver or quote ID for booking.

Changing supplier, quoted amount, delivery scope/timing, staffing/equipment or
other captured commercial facts requires a new proposal and Management review.
Saving changed allocation scope marks an active proposal SUPERSEDED. Returning
the allocation to earlier values does not reactivate a superseded proposal.
Request changes/new approval cycles also make an older snapshot unusable and
are rechecked before approval/booking. Provider identity/activity is rechecked.

A byte-equivalent commercial plan saved again does not lose approval merely
because the allocation version advances. Equivalent timestamp offsets are
normalized. Provider-availability flag, permit readiness, tracking reference and
the assigned external driver's contact are operational readiness details, not
new price proposals; their existing booking checks still apply. Moving an
external draft to an internal shared-trip allocation supersedes its quote.

A new proposal replaces any unused PENDING/APPROVED proposal on the same
allocation. Earlier proposals/decisions and attachments remain readable. Source
price/reference/validity/scope cannot be edited in place, including while pending.
Rejected proposals are not rewritten; submit a new one. Creation checks the
allocation version and last quote ID; concurrent/stale submissions return 409.

The expiry date is valid through the **end of that Malaysia calendar day for
accepting a booking**. It does not require the future delivery to finish before
that date. Expiry is checked against database time on approval and again at
final quote consumption. Expired quotes cannot approve/book new work. Existing
bookings/POD are not cancelled just because their source quote later expires.

One approved proposal funds one booking attempt. It cannot cross requests/DOs,
or be reused after cancellation/failure. A retry needs its own saved allocation
and new approved proposal. This avoids silently committing the same approved
amount to several delivery attempts.

## Evidence, audit and transactions

Attachment changes increment the quote revision. A Management page opened
before a file change cannot approve its old revision; it must refresh/review.
Decided/superseded/used attachments cannot be overwritten or deleted. Quote
content/decisions have database immutability/state-transition protection.
Uploader, creator, approver, time, remarks and quotation/allocation audit entries
are retained. Raw quotation files are private and served only as authenticated
attachments with sandbox/no-sniff headers; storage keys/checksums are not exposed.

The existing private storage adapter is reused under a `quotations/` key prefix.
Magic/header checks reject unsupported types; these are not full PDF/media
decoding or malware/signature verification. Approval and booking verify attached
bytes against their saved size/hash. Missing/tampered files block those actions.
No external provider/WhatsApp call, signature validation or antivirus integration
has been invented.

Booking, USED quote linkage, allocation confirmation, request notices, generated
POD links and audit commit/rollback together under the existing scheduling lock.
Only one concurrent decision or confirmation succeeds. Upload audit failure may
leave an inaccessible unreferenced file, never a committed missing-file reference.
Pending-file bytes are removed only after metadata/audit successfully commit;
cleanup failure does not remove committed evidence. No destructive cleanup job
or archival-retention policy is introduced.

## Data separation and migration

Quotation, original server estimate and actual billed cost are distinct records.
This feature does not overwrite estimates or actual costs, verify payment, apply
tax/currency conversion, or implement automatic supplier/locality/tonnage rates.
Actual billed differences remain visible through the existing actual-cost
workflow; no new invoice-variance approval rule is assumed.

Additive **035_outsourcing_quotation_approval.sql** adds `outsourcing_quotations`,
`outsourcing_quotation_files` and nullable `delivery_schedules.outsourcing_quote_id`.
The nullable historical field preserves existing bookings/POD. It does not
retroactively invent a Management approval for a legacy booking. Earlier applied
migrations are unchanged. The API gates new external bookings in their sole
application creation path; existing internal scheduling paths remain internal.

Only isolated local test schemas have received this migration. Business/demo
databases have not been migrated and no service/demo refresh, commit or push was
performed. Coordinate pending migrations **028–035**, back up and inspect status
before running the normal migration runner. Real client/browser UAT is pending.

## Staff API

All mounted after staff bearer authentication; do not expose through the public
driver gateway allowlist:

- `GET /api/outsourcing-quotes`: operational read; default pending queue, optional
  request/batch/allocation filters and descending-ID pagination (20 default,
  1–100 maximum). Request-filtered reads include history.
- `GET /api/outsourcing-quotes/:id`: immutable proposal, current compatibility,
  usability and private attachment metadata.
- `POST /api/requests/:id/outsourcing-quotes`: Logistics; allocation ID/version,
  expected last quote ID, decimal-string RM amount, validity, optional reference
  and notes. Provider/scope come from the saved plan, not this body.
- `POST /api/outsourcing-quotes/:id/decision`: Management; APPROVED/REJECTED,
  expected revision and remarks (required for rejection).
- `POST /api/outsourcing-quotes/:id/files`: Logistics raw octet-stream;
  URI-encoded X-File-Name and X-Quote-Revision headers.
- `DELETE /api/outsourcing-quotes/:id/files/:file`: Logistics, pending only,
  JSON expected_revision.
- `GET /api/outsourcing-quotes/:id/files/:file`: operational authenticated file.

The existing allocation confirmation API selects and validates the compatible
approved quote itself. Supplying a client `quotation_id`/approved payload is
rejected. Readiness, request approvals, capacity/time conflicts and permissions
continue to be checked server-side.

## UAT sequence

Local verification: full backend **264/264**, frontend **33/33**, lint/build
passed. The quotation suite covers role/self-approval boundaries, missing/pending/
rejected/expired quotes, both delivery types, immutable scope and files, DO/retry
separation, unchanged saves, readiness versus commercial edits, concurrent
decisions/uploads/bookings, internal-trip conversion, real PDF/photo files and
audit/storage rollback. These results do not prove real-browser/client sign-off.

Try Normal and Project/Event, including two DOs: save an external plan, submit
a quote, confirm it cannot book while pending, then approve as Management and
confirm as Logistics. Check the saved amount/approval and independently entered
actual cost. Reject one quote with a reason and submit a new proposal; inspect
history. Change time/provider/equipment and verify reapproval is required, while
unchanged saves preserve approval. Try an expired quote, a second DO, a retry,
Admin approval and simultaneous confirmation; none may reuse/bypass approval.
Upload/remove a pending PDF/photo, refresh Management review after edits, approve
and verify files become read-only. Finally confirm legacy driver/POD and internal
fleet flows still work. Automated test results do not constitute this sign-off.
