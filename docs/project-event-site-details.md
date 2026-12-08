# Project / Event site details — R021

Implemented locally on 3 November 2026 following approval of the requester /
Logistics responsibilities and the first three mandatory information groups.

## Requester information

New Project/Event requests and corrections require:

1. Event / site name, up to 200 characters.
2. Permitted site-access start and end, with full dates and timezones. End must
   be later than start. The browser displays/enters Malaysia time; server data
   is normalized to UTC ISO timestamps. A window may span days. It is site
   access information, not an automatically reserved delivery interval.
3. Site PIC name and phone. The existing `customer_contact_name` and
   `customer_contact_phone` fields are reused, avoiding competing contact
   records. Phone validation remains the existing local/international text
   contract, not a new E.164-only rule.

Optional requests are manpower (integer 0–9999; null means unknown) and equipment
description (up to 1000 characters). These are declared needs, not staff counts
or equipment reservations. The upper count is a technical input limit, not a
client-approved staffing policy. Requesters cannot submit confirmed staffing
or other Logistics-controlled fields through this object.

Normal requests keep their existing fields/departures. They do not need a PIC
name or site window and cannot attach Project details. Existing Project records
have null details and remain readable; no invented site/PIC values are backfilled.
A correction to a legacy Project must provide the newly required information.
Existing restrictions on correcting booked/batched/completed requests remain.

## Review, snapshots and driver visibility

The request detail page shows the site/window/PIC and requested manpower/equipment.
The allocation form displays the requested needs and lets the existing authorized
planning roles record **confirmed manpower** and equipment/handling arrangements.
Logistics remains the operational owner; existing Management/Admin planning
permissions are preserved, without granting requester access to allocation writes.
The allocation draft/confirmation version, audit and approval checks are unchanged.
Staffing can remain unconfirmed; no new scheduling block is introduced for it.
The equipment notes do not reserve an equipment inventory.

Site details are included in new approval request snapshots. Corrections create
fresh approval requirements without rewriting earlier snapshots. Staff site/PIC
amendments use the existing notification-only requester feed; the changed object
is displayed as site/window/manpower/equipment text rather than `[object Object]`.

Driver delivery data and the shared driver/Logistics POD page show the site access
window and existing contact/PIC. Customer-provided strings are escaped in rendered
HTML. Costs, internal policies and private storage information remain excluded.
The isolated demo fixture builder supplies explicitly synthetic site/PIC/window
data; this is not a default applied to real customer requests.

## Excel / CSV

Templates now have 20 supported columns: the existing 15 base fields plus:

| Column | Meaning |
| --- | --- |
| `project_site_name` | Required for PROJECT. |
| `project_access_start` | Required for PROJECT. `YYYY-MM-DD HH:mm` means Malaysia time; a full ISO timestamp with timezone also works. |
| `project_access_end` | Required for PROJECT; later than start. |
| `requested_manpower` | Optional integer 0–9999. |
| `requested_equipment` | Optional equipment request text. |

`contact_name` becomes mandatory as Site PIC for PROJECT; `contact_phone` is
already required. Leave Project columns blank on NORMAL rows. Older 15-column
Normal files still work; a Project row needs the site columns and values.
Do not use Excel date objects for the new window columns: use the template's
text cells and the explicit format above. No time is inferred from a filename.

Preview and confirmation use the same validation as the manual form. Any error
still blocks the whole file. Previously saved previews may require re-upload
after deployment because validation/configuration signatures have changed.
The 200-row / 2 MB / 8 MB expanded-data protections are preserved, with the
column bound extended from O to T. Unknown headers/formulas remain rejected.

## Migration and remaining decisions

Additive **033_project_site_details.sql** adds nullable `project_details` JSONB
to requests, constrained to Project objects. Applied migrations and old approval/
POD snapshots are unchanged. API JSON accepts `project_details` with only
`site_name`, `access_start`, `access_end`, `requested_manpower`, `requested_equipment`.
The existing allocation details accept optional `manpower_count` independently.

This does **not** implement R022/R023 site-specific permit lead times, driver
vetting or warning-versus-blocking matrices. Existing PENDING permit blocking
remains. Site-access compliance is reviewed by Logistics; no new automatic
arrival/window rejection, universal 48-hour deadline or inventory reservation
has been invented. Formal resource pricing also remains separate.

Only isolated test schemas have received this migration. Business/demo services
and databases have not been migrated or restarted. Coordinate pending migrations
028–033 with teammates and back up before applying the normal migration runner.
No commit or push has been made for this work.

## UAT

Local verification: full backend **240/240**, frontend **31/31**, lint/build
passed. Tests cover required/invalid site and PIC data, ordered timezone windows,
all requester roles, approval snapshots, separate confirmed staffing, escaped
driver display, amendment notifications, Project imports and legacy Normal files.

- Try each requester role: missing site, window or PIC must block submission.
- Enter a Project with a multi-day window and optional requested manpower/equipment;
  verify the saved request and approval snapshot.
- As Logistics, record different confirmed staffing/equipment in the allocation;
  verify the request's original needs remain unchanged and normal booking checks
  still apply. Check driver POD site/PIC display after confirmation.
- Correct an eligible Project site/PIC as staff: verify fresh approval, requester
  notification and preservation of the earlier snapshot.
- Preview Project imports with missing/reversed windows and verify no partial
  import; confirm a valid Project and an old-format Normal file.
- Read a legacy request with missing site details; ensure it is labelled as legacy,
  not filled with fabricated values. Real browser/device/client sign-off is pending.
