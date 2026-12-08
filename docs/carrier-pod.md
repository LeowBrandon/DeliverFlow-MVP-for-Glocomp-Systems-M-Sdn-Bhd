# Logistics POD — shared driver workflow (R037)

Updated locally on 3 November 2026 after the user explicitly requested the
same driver functionality for Logistics, including MP4. This supersedes the
previous separate PDF/review/select-evidence design. The former `/files` and
`/complete` staff endpoints are no longer mounted. PDF is not accepted.

## Workflow and limits

On a request, Logistics expands **Logistics POD** for the corresponding
schedule / batch DO. Internal and outsourced attempts use the same form,
media records and transaction as the driver WhatsApp link and logged-in app.

- Attach JPEG/PNG or MP4, take a photo, or record an MP4 video.
- Up to **5 photos, 10 MB each**, and **2 videos, 50 MB each** per attempt.
  The limit counts all staff and driver uploads together, not separately.
- Remove an incorrect pending file before submitting. Submitted evidence and
  closed attempts cannot be removed through this workflow.
- Uploading alone does not close the attempt or notify the requester.
- Completing requires at least one pending JPEG/PNG photo for this attempt.
  Video-only completion is rejected. Recipient is optional, matching the
  current driver implementation; no extra review note/checkbox is imposed.
- Failed attempts use the same active failure reasons, conditional remarks,
  CANCELLED status and retry process. A success photo is not required to
  record failure; failure does not send a completion notice.
- Location is attempted but not required, exactly as in the driver form.
  For staff submissions it is the operator device's reported position, not
  proof of the driver's location or independent proof of delivery.

The shared markup comes from `podPage.js`, shared browser interactions from
`shared/podForm.js` and shared styling from `shared/pod-form.css`. The driver
HTML serializes that initializer into its existing nonce-protected script;
the React staff panel imports the same initializer and uses a bearer-authenticated
transport. Tokens never appear in form HTML, attachment URLs or browser storage.
The staff form does not register the driver service worker.

## Authorization, attribution and consistency

Only an active **LOGISTICS** account may use the added staff POD operations.
Its role and request approval are rechecked inside the shared scheduling
transaction. Management/Admin retain their existing read-only media access;
this change does not grant them staff submission rights. Requester access to
its own POD outcome and notifications remains unchanged.

Staff uploads record `pod_photos.uploaded_by`. Upload and pending-file removal
have configuration audit records. Staff submissions create an immutable
`carrier_pod_confirmations` attribution row (the historical table name is
retained for compatibility), for COMPLETED or CANCELLED outcomes. Remarks are
optional unless the failure reason requires them. Staff submissions set POD
`driver_id` to null rather than impersonating the assigned driver. Schedule
assignment is preserved. The request history shows the Logistics actor/time;
media history shows the staff uploader/time. Legacy/driver uploads with no
staff uploader are not retroactively attributed.

The driver link and logged-in session continue to work alongside the staff
path. All use `podUploads.js`, `podAccess.js` and `podSubmission.js`, with the
same scheduling lock and closed-attempt checks. Only one final submission can
win. Completion binds pending media, snapshots SO/all supplier POs/batch DO,
closes the attempt, consumes/revokes links and sends one requester notification
in a single transaction. Split-DO partial/full completion remains unchanged.

Private storage, signature detection and cleanup are the existing driver
implementations. Detection is not malware scanning or complete media decoding;
MP4 device codec compatibility and actual mobile camera behavior still need
UAT. The app does not verify that a photo contains a signed/stamped DO. Local
storage is not a deployed private file service. Upload rollback may leave an
unreferenced private file, as in the driver implementation; deletion cleanup
only follows a successful metadata commit.

## Migrations and deployment

**Keep 030_carrier_pod_evidence.sql unchanged.** It was already exercised in
isolated test schemas. Additive **031_logistics_shared_pod.sql** adds staff
uploader attribution and allows optional staff submission remarks. The unused
`carrier_pod_files` table from the superseded design is preserved; no records
are dropped, migrated or deleted. Do not expose it through a new PDF endpoint.
Any retained rows from earlier testing remain untouched.

028–031 have been tested only in isolated schemas for this work. Do not assume
the business or demo database has been migrated, or its services restarted.
Coordinate migration numbers before sharing. Back up and check status before
applying the normal migration runner. Deploy `shared/` alongside `backend/`;
the server reads the shared CSS/module relative to the repository layout.
The frontend build bundles these shared assets.

Authenticated routes (mounted after staff bearer middleware):

- `GET /api/schedules/:id/carrier-pod`: same delivery/failure-reason/media data.
- `GET /api/schedules/:id/carrier-pod/form`: shared escaped markup/config JSON.
- `GET /api/schedules/:id/carrier-pod/media/:file`: same-attempt private bytes.
- `POST /api/schedules/:id/carrier-pod/media`: raw octet-stream upload.
- `DELETE /api/schedules/:id/carrier-pod/media/:file`: remove pending evidence.
- `POST /api/schedules/:id/carrier-pod/submit`: driver-compatible outcome,
  notes, recipient_name, failure_reason_id and optional GPS fields.

Keep these staff routes internal / VPN-only. They do not belong in the public
driver gateway allowlist. Existing driver middleware ordering is preserved.

## Verification and UAT

Backend regression **228/228**, frontend **29/29**, lint/build passed.
Tests cover real HTTP/auth/database operations, shared HTML fields and CSP,
MP4/photo limits across staff/driver, pending removal, required photo/failure
reason, optional recipient/GPS validation, split DOs, actor attribution,
concurrent submissions, immutable staff attribution and audit/notification
rollback. Shared client interactions are exercised with simulated DOM roots,
including upload/remove/complete/fail, in-flight upload blocking and safe unmount.
These are not a physical-phone or real-browser UAT sign-off.

UAT: open one approved internal job and one outsourced batch as Logistics.
Attach photo + MP4, remove a mistaken file, refresh and verify attachments
remain. Complete and check Sales notice, SO/PO/DO, Logistics actor and evidence.
Record a failed attempt using a reason requiring remarks, then arrange a retry.
Repeat with two DO batches and competing driver/staff submission; only one
submission per attempt may succeed. Check that Management/Admin cannot submit
through this staff path and that submitted evidence cannot be removed.

No commit, push, migration of business/demo data or demo refresh is implied by
these local implementation results.
