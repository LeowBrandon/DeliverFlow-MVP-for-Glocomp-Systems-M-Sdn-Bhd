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
Malaysia time, with stale-write protection and audit history (037). The
subsequent R029 advisory-warning decision below extends this planning reference.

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

## R069 — Waiting for Felicia / IT retention policy

Status confirmed by the user on 4 November 2026 — 等待 Felicia／IT 确认保留政策.

Confirm whether the proposed five-year period applies to delivery records,
POD photos and MP4 videos, how records/media are archived after that period,
and who approves deletion. The stated 1 TB capacity and estimated five-year
record-keeping horizon do not yet define an approved retention/deletion policy.

## R101 — Waiting for Glocomp IT operations and recovery requirements

Status confirmed by the user on 4 November 2026 — 等待 Glocomp IT 确认运维及恢复要求.

IT must confirm database/POD backup scope, backup frequency/location/retention,
acceptable data-loss and recovery-time targets, and operational ownership.
Validate restoration of the database together with its referenced POD media
in the target environment once these arrangements are available.

## R092 — Waiting for Glocomp IT staging domain and HTTPS configuration

Status confirmed by the user on 4 November 2026 — 等待 Glocomp IT 提供固定测试域名及 HTTPS 配置.

IT must confirm the staging hostname, DNS, HTTPS certificate and access scope.
The current temporary Cloudflare demo supports interim review. Formal UAT and
the later production-domain release require the approved IT configuration.

## Deployment requirements — Waiting for Glocomp IT environment

On 4 November 2026, the user confirmed the shared status for R083, R084,
R086, R087 and R093–R100 — 等待 Glocomp IT 环境就绪后，由我们配合部署和验证.

IT must provide/confirm VM resources, IPs, supported operating system and
runtime versions, VPN/firewall/HTTPS configuration, staff-internal and
driver-external access boundaries, database/POD/backup storage allocations,
and operational owners.

The project team will configure and verify the application deployment with
IT, including private backend/database access, service credentials, startup
and recovery, monitoring and support handover. Code/design preparation,
deployed configuration and acceptance remain distinct milestones.

## R103–R106 — Waiting for AI teammate

Status confirmed by the user on 4 November 2026 — 等待 AI 队友.

R103/R105/R106 await the teammate's model selection/evaluation, grounded
report-summary accuracy and usefulness results, measured latency and memory
requirements, and agreed acceptance criteria with Management.

R104 production AI endpoint integration requires the selected model/service
and IT hosting details, followed by integration verification with the project
team. The agreed AI use case remains Management Reporting.

## R055 / R057 / R058 — Driver teammate follow-up

On 4 November 2026, the user confirmed that these remaining items belong with
the driver teammate: signed/dated/stamped DO evidence linked to its delivery,
recipient/proxy receipt details, and the 48-hour POD submission process.
The teammate must confirm outstanding business rules with Felicia and verify
the implementation. This assignment joins R065 post-submission corrections.

## R091 — Security verification deferred

The user deferred the proposed local dependency, secret and basic access/upload
security review on 4 November 2026. Formal target-environment penetration
testing, access allowlisting and client UAT sign-off remain pre-release work.

## R117 — Both outsourced POD submission methods allowed

On 4 November 2026, the user confirmed both methods are in scope:

- An assigned external driver opens the secure job-specific link and submits POD.
- The carrier provides evidence to internal Logistics, who submits it through
  the authenticated Logistics POD workflow.

Existing code supports both paths. External-driver allocations require driver
name/phone and generate a job link; courier/freight allocations do not generate
a driver link. Logistics can submit evidence for either outsourced arrangement.
This decision does not grant carriers staff-portal or general account access.
Both submission paths retain the shared evidence and single-final-submission
controls; current accepted files are JPEG/PNG/MP4, with a photo required for
successful completion. PDF support is not added by this decision.

R117 business scope is now confirmed by the user; it is not an IT/Felicia
production sign-off. Real WhatsApp delivery, approved external HTTPS/gateway
configuration, link lifetime, driver evidence rules and actual mobile/UAT
verification remain under their existing pending requirements. No application
code change was needed for this scope decision.

## R029 — Warn outside driver working hours, allow scheduling

On 4 November 2026, the user chose a non-blocking working-hours warning.
Implemented locally in Internal allocation, shared-trip creation, shared-trip
assignment and quick driver/resource correction. The form compares the entire
reserved interval with the driver's configured weekly hours in Malaysia time;
Internal allocations include the return/recovery buffer. Days off, early starts,
late finishes and intervals crossing workday boundaries warn. Exact start/end
boundaries within the shift are allowed without a warning. Missing hours show
an explicit availability-check reminder rather than claiming a day off.

The warning updates with form selections and says the operator can proceed.
No extra approval, acknowledgement or override reason is required. Existing
approval, load, permit and overlapping-resource checks remain authoritative.
External drivers have no configured employee workweek and do not receive an
invented working-hours check. Weekly hours remain one same-day period per day;
this change does not add overnight-shift configuration or leave calendars.

The advisory uses the loaded form data; reload after another operator changes
the driver's hours. The protected driver directory and operational availability
response supply hours; requester availability does not expose them. There is
no new database migration or server-side out-of-hours booking rejection.

Verified: frontend 36/36 tests, affected backend allocation/departure-status/
schedule-change tests, frontend lint and build. Backend checks include a valid
booking/trip on a configured day off and requester privacy. Browser/client UAT,
deployment, commit and push remain pending.

## R045 — Agreed past-scheduled-end reporting definition

On 5 November 2026, the user agreed to retain the current calculation and label
it "Past scheduled end — completion pending confirmation". It counts approved
requests' PLANNED/IN_PROGRESS schedules only when their scheduled end is strictly
before the current time. It is a follow-up indicator: goods may already have
arrived while POD/completion recording is pending. It is not proof of actual
lateness and does not calculate an actual late-delivery rate.

The report UI and PDF/Excel summary wording now use this label. The Excel detail
tab uses "Past scheduled end" to stay within Excel's worksheet-name limit;
report definitions carry the full meaning. Calculation and API field names are
unchanged. Actual late-delivery rates remain outside this metric until reliable
actual delivery timestamps and agreed delivery deadlines are available. This
decision does not sign off the separate POD-completeness or resource-usage KPIs.

## R046 — Retain resource trip counts for this phase

On 5 November 2026, the user confirmed keeping scheduled and completed trip
counts per internal vehicle/driver for this phase. Shared trips count once per
resource; cancelled attempts are excluded. Working-hour and load-utilization
percentages are not included in the agreed phase scope.

Existing report UI and PDF/Excel headers already say "Scheduled trips" and
"Completed trips"; no calculation or application code change was needed.
This resolves the resource-usage metric scope, not client UAT or production
acceptance. POD-completeness and delivery-date meanings remain separate items.

## R045 — Retain successful-submission POD coverage for this phase

On 5 November 2026, the user confirmed this phase's POD coverage definition:
completed deliveries with a successful POD submission divided by all completed
deliveries in the report's eligible scheduled-start-date cohort. The unit is
a delivery schedule/attempt, not a whole SO/request; parent requests must be
APPROVED. A successful submission has outcome COMPLETED. With no completed
deliveries, coverage is unavailable rather than zero percent.

Existing code and report/export labels already implement this definition;
no application code or calculation change was needed. The metric does not
verify signatures, signing dates, company stamps or evidence quality. Those
remain the driver teammate's business/device acceptance work. This confirms
metric scope only, not full R045 UAT, evidence compliance or production readiness.

## R068 — Keep the existing date filters

On 5 November 2026, the user confirmed keeping requested delivery date,
scheduled start date and POD submission date as the date filters for this phase.
Existing SO/PO/DO/customer search remains unchanged. POD submission time is not
treated as actual arrival time, and no separate actual-arrival-time feature is
added. Existing implementation matches this decision; no code change was needed.
This resolves the date-filter scope while actual user acceptance remains part
of R107 UAT.
