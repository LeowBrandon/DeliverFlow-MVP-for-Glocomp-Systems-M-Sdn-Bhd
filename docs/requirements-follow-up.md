# Requirements follow-up

## R040 — Manual outsourcing quote with mandatory Management approval

Implemented locally on 4 November 2026 after explicit confirmation that all
new outsourced Normal/Project bookings need Management-approved quotations.
Logistics submits RM amount/validity and optional reference/notes/attachments
for a saved request/DO allocation; Management decides; only Logistics confirms
the external booking. Request approval remains independently required; Admin
cannot bypass or self-approve. Commercial scope changes/new proposals require
fresh approval, unchanged saves preserve approval, expired/cross-DO/used quotes
cannot book new work. Revision checks bind attachment review; immutable snapshots,
decisions, file history and atomic USED linkage are retained. Migration 035 is
additive and legacy bookings are not retroactively approved. See
`outsourcing-quotation-approval.md` for API, data separation and UAT. Automatic
supplier/tonnage/locality rate matrices (R038/R039 and remaining R040 scope)
remain separate. Business/demo migration, browser UAT, commit and push are pending.

## R068 — Per-delivery / DO search with distinct date meanings

Implemented locally on 4 November 2026. Delivery records now searches each
attempt, unscheduled DO or unplanned request through an ownership-scoped backend
endpoint. Filters include order/customer/destination, type, request approval,
overall progress, POD situation, transport mode, zone and inclusive requested /
scheduled-start / POD-submitted date ranges. Operational More filters add driver,
vehicle and provider without granting requester resource-directory access.
All conditions match the same attempt; failed/retry history and saved POD order
references remain distinct. Unknown historical fields are not fabricated.
Pagination and read indexes are added by migration 034; older request-list APIs
are preserved. See `delivery-record-search.md`. POD submission is not verified
arrival time; browser/client UAT, business/demo migration, commit and push remain
pending.

## R021 — Project / Event site, access and staffing needs

Implemented locally with additive migration `033_project_site_details.sql`.
Project submission/correction requires site name, ordered timezone access window
and Site PIC name/phone (reusing the existing contact fields). Requested manpower
and equipment are optional; Logistics records actual staffing/equipment through
the existing allocation planning process. New approval snapshots, staff amendment
notifications, driver/POD display and Excel/CSV validation carry the site details.
Normal and readable legacy records are preserved; no historical data is invented.
See `project-event-site-details.md`. R022/R023 permit/vetting rules remain separate,
and no additional time-window blocking or universal 48-hour rule was introduced.
Migration of business/demo, browser UAT, commit and push remain pending.

## R035 / R041 — Actual costs separate from estimates

Implemented locally with additive migration `032_delivery_actual_costs.sql`.
Logistics records billed RM amounts per schedule / DO, including retry or
cancelled-attempt charges. Management/Admin read current values and immutable
history; only Logistics can correct them, with a reason and version check.
Unknown is distinct from explicitly recorded zero. Estimates, approvals and
POD records are not changed. Management reports and PDF/Excel separate known
actual costs from estimates; variance is calculated only for completed requests
with estimates and fully costed attempts, counting each request estimate once.
Costs on excluded parent requests remain separately visible. See
`actual-delivery-costs.md` for definitions, verification and rollout limits.
Formal rate matrices/quotations and remaining R035 fields are not implied done.
Business/demo migration, browser UAT, commit and push remain pending.

## R037 — Internal Logistics upload of carrier POD

Implemented locally using the **same driver form, uploads, removals and final
submission transaction**, following the revised user approval. Logistics can
record photos/MP4 and COMPLETED/CANCELLED outcomes on approved internal or
outsourced attempts. Limits are shared across driver/staff: 5 photos (10 MB
each), 2 MP4 videos (50 MB each). Completion requires a photo; failure uses the
existing active reason/remarks rules. No separate PDF/review-note workflow.

Additive migration 031 adds staff upload attribution and optional submission
remarks; 030 remains unchanged, with its superseded PDF table unused and
preserved. Staff actor/time is recorded without impersonating the driver.
SO/all supplier POs/batch DO, partial fulfilment, requester notifications and
single-submission concurrency remain shared. Management/Admin read media but
cannot use the new Logistics submission path. See `carrier-pod.md` for API,
rollout and UAT. Business/demo deployment is not implied.

## R013 / R082 — Validated Excel / CSV intake

Implemented locally with migration `029_request_imports.sql`, following the
multi-PO migration 028. The user explicitly confirmed Sales, Procurement and
Product import their own requests; this replaces the older Procurement/Logistics
ownership wording. One row creates one new request; any validation or confirmation
failure blocks/rolls back the entire file. Preview and confirmation reuse manual
validation/pricing/policies/approvals, with owner-bound references and retry-safe
receipts. No automatic approval or reservation. See `request-imports.md` for
fields, limits, verification and UAT; existing business/demo schemas are not
assumed updated. SAP direct integration remains outside this feature.

## R116 — Human-published Delivery Schedule labels

Implemented locally after the user approved per-date/departure/zone labels,
Logistics and Management publishing, requester read-only access, audit history
and re-review after plan changes. Migration `027_manual_departure_status.sql`
is additive. Unpublished slots remain Not planned yet; changed plans require
review; past departures close in Malaysia time. Calculated load/stops remain
separate and all existing allocation/approval checks remain authoritative.
See `manual-departure-status.md` for rollout and UAT. This does not claim the
business database, current demo or customer environment has been updated.

## R009 — Management-controlled booking changes

Implemented locally with migration `025_schedule_change_controls.sql`. Logistics
may correct an internal, exclusive booking's vehicle or driver within 30 minutes
of its original creation, before its scheduled departure, provided no POD link
(including a revoked/expired one), submission or uploaded evidence exists. The
date and time cannot change. The original creation time is never reset.
Capacity, vehicle type, driver status and overlapping schedules/trips/external
driver phone reservations are rechecked. Changes, allocation updates, audit and
requester notification commit together; stale/concurrent edits are rejected.

Other changes use a Management approval request containing the reason and
proposed replacement plan. Pending/rejected requests retain the original
reservation. Approval releases the booking for Logistics to arrange again and
revokes the old driver links; it does **not** automatically book the proposed
replacement or reserve its capacity. Existing scheduling/approval rules still
apply when Logistics confirms the replacement. An empty shared trip must be
cancelled separately if its vehicle reservation should also be released.

Only Management can decide; Admin cannot bypass it and nobody approves their
own adjustment request. Started/completed attempts remain protected. The old
direct `/schedules/:id/undo` operation now rejects cancellation. Driver failure
submission and legitimate retry flows retain their existing behavior.

Confirmed allocations currently generate driver links immediately, so they
require Management approval even during the initial 30 minutes. The quick
correction exception applies only to bookings with no generated link.

Migration 025 has been exercised in isolated test schemas; do not assume the
business database or existing demo has been migrated or restarted.

## R054 — POD photos required

Initially deferred to the driver teammate. The user subsequently authorised
fixing it during driver-app integration. Successful completion now requires at
least one accepted, pending JPEG/PNG photo for the same schedule, inside the
shared submission transaction. Video alone is insufficient. Deleting the final
photo blocks completion. A failed delivery still uses the existing failure
reason/remarks rules and does not issue a completion notification.

This photo rule also applies to Logistics using the shared R037 form.
PDF is not supported; MP4 alone never satisfies the required-photo check.

Both the logged-in app and WhatsApp link enforce the same requirement and
competing submissions cannot create duplicate attempts. These checks do not
certify that an image contains a signed/stamped DO; those business acceptance
rules remain separate. See `driver-app-integration.md` for the migration and UAT
handoff. Local code/tests do not imply the shared demo has been updated.

## R015 — Main customer contact phone required

Normal and Project/Event submissions and request corrections require a nonblank
customer contact phone, alongside the existing required customer name. The shared
form and server validation enforce this requirement. Existing records remain
readable; their missing contact numbers are not filled with invented values.
No new migration or historical data update is needed. Local and international
numbers remain supported; this change does not introduce a new numbering format.

UAT: attempt a new submission without a phone, enter a phone and submit, then
attempt to clear the phone during correction. Verify the missing-phone cases
are rejected and the entered contact is visible in request details.
