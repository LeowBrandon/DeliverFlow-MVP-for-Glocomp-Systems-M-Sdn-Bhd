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
## R038 / R039 — Own-fleet reference rates

Implemented locally from Local Transporter Rate (3).xlsx with the client's
confirmation of own-fleet use, RM, 4 November 2026 effectiveness, Klang Valley
mapping, 6% SST, extra address and attendant charges. See
own-fleet-rates.md. Migration 038 seeds the 11 destinations. Management/Admin
maintain versioned configuration; allocations preserve server-calculated
breakdowns. Equipment/outskirts/dimensional adjustments still need confirmed
rules. Original submission estimates retain their own approval meaning.

## R043 / R044 — Project / Event own-fleet cost approval

User confirmed inclusion. Migration 039 requires Management approval of the
saved Internal allocation cost for newly submitted Project/Event requests.
Earlier requests preserve their original requirements. Logistics submits and
books, Management decides, Admin reads. Costs and scope are snapshotted,
changes require a new approval, and one approval covers one booking / DO.
See project-fleet-cost-approval.md for UAT and the remaining unpriced-extras boundary.

## R073 — Additional in-app progress notifications

Approved scope implemented locally in migration 040. Final request decisions
notify the original requester; outsourcing and own-fleet cost decisions notify
their Logistics submitter; failed attempts notify the requester and all active
Logistics users. These recipient-scoped snapshots commit with their originating
events. See request-status-notifications.md. Real email delivery still requires
Glocomp's email service configuration.

The agreed English overdue follow-up alert is also implemented locally in
migration 041. The API/demo server checks open approved schedules at startup
and every minute. One reminder per attempt goes to its requester and active
Logistics users. See overdue-delivery-alerts.md for operations and UAT.

## R088 / R090 — Waiting for Glocomp IT information

Status confirmed by the user on 4 November 2026 — 等待 Glocomp IT 资料.

R088 company-account authentication and R090 MFA await IT confirmation of
the identity provider (Entra ID / AD / Google Workspace), application
registration and integration settings, account-to-role mapping, and MFA
coverage for staff and driver access.

Current employee access uses development tokens / demo sessions. Corporate
sign-in and MFA remain implementation and verification work before production
release once the required IT information is available.

## R071 / R076 — Waiting for Glocomp messaging information

Status confirmed by the user on 4 November 2026 — 等待 Glocomp 提供资料.

R071 requires authorised WABA/API integration details, the sending number and
approved message templates. R076 requires the approved email service, sender
address, connection settings and authorisation details.

In-app notifications are implemented locally. WhatsApp delivery is currently
UAT-simulated and email sending awaits integration. Real sending, failure
feedback, retries and manual fallback verification remain work after Glocomp
provides the required information.

## R065 — Post-submission POD corrections assigned to driver teammate

On 4 November 2026, the user assigned the remaining post-submission evidence
correction / supplementation work to the driver teammate. Pending uploads
already support removal and replacement. The completed-evidence correction
workflow remains pending in that teammate's scope.

## R085 — Local 50-user API baseline recorded

The user resumed performance testing on 4 November 2026. The completed local
baseline used 50 authenticated virtual users and 2,000 seeded requests, with
zero HTTP failures in the final measured run. All 100 new requests completed
both approval levels and produced exactly one final approval notice each.
See performance-baseline-2026-11-04.md for observed latency, resources,
preparatory corrections and the reproducible runner.

Status remains partially verified. Target-VM acceptance, media-transfer load,
longer-duration tests and an agreed response-time SLA remain outstanding.

## R029 / R045 / R046 / R075 — Local MVP additions

Resources now holds Logistics-maintained weekly driver working hours in
Malaysia time, with stale-write protection and audit history (037). This
stage provides a planning reference in Resources.

Delivery Reports now includes overdue schedules, approved unscheduled
deliveries, successful-POD coverage and missing-POD details. Vehicle and driver
usage counts shared trips once per resource. Outsourcing rates/reasons remain
visible with the same period and optional region filter. PDF and Excel exports
use the same report snapshot.

Logistics can record vehicle breakdowns and see affected open bookings (036).
The original requester receives one notice per affected request, listing its
bookings. Resource reassignment/rebooking follows the existing controls.

## Confirmed scope decisions — 4 November 2026

R006 automatic booking cut-off is excluded from this MVP by user decision;
business teams judge submission timing manually.

R022/R023 retain existing Permit status and notes. Pending permits block
confirmation. Additional permit fields, automated site lead times and driver
vetting workflows are deferred.

R108 user-manual consolidation is deferred until the final handover stage.
