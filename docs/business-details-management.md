# Management / Admin business catalog

## Scope

Management and Admin can add destination regions, edit region names and their
Zones, and enable / disable them. Zone stays a text field within the region form
with suggestions from existing Zones; there is no separate Zone settings page.
An existing Zone spelling is reused case-insensitively to avoid accidentally
creating `local` alongside `Local`.

They can also add and edit transport categories, provider names, company names
and active status. Existing category spellings are suggested and reused. A
provider name cannot be duplicated in the same category (case-insensitive), but
the same provider may offer different categories. Transport codes are generated
on the server and remain stable when the provider details change.

The existing locality add / edit / delete feature remains in the same page;
see [region-locality-suggestions.md](region-locality-suggestions.md). Drivers and
vehicles remain in Resources; prices remain in Delivery pricing. Region and
transport rows have no hard-delete endpoint: disable them instead.

## Historical data and security

All configuration writes enforce Management / Admin on the server, run under
the configuration transaction lock, reject unknown / privileged fields and
record actor plus before / after values. Audit failure rolls the entire write
back. Normal submissions hold the shared configuration lock, so they see one
consistent catalog version.

Region rename moves associated locality suggestions through an ON UPDATE
CASCADE reference. It does not update delivery requests, approval snapshots,
trips, schedules, allocation snapshots or POD history. Old request text remains
the old name. When correcting a request whose region was renamed or disabled,
the form flags that recorded region as unavailable and the user must select
an active region (or explicitly use the existing manual-zone flow).

The region's `requires_country` setting preserves international validation
across a rename. It is shown as “Require destination country (international
deliveries)” in the region form. Migration 024 enables it on the existing
International region. Disabled regions / providers disappear from new request
choices and are rejected server-side, while saved snapshots remain intact.

## Migration and deployment

Apply 023 before new `024_business_catalog_management.sql`. No previously
applied migration was changed. Coordinate both numbers with the driver
teammate before integration. Back up the target database, apply migrations via
`npm.cmd run migrate` from backend, verify `npm.cmd run db:status`, then deploy
the matching backend and frontend build. Both migrations have been tested in
isolated schemas; neither has been applied to the existing business database
or public demo during implementation.

The new migration updates only the locality reference constraint, adds
case-insensitive catalog uniqueness indexes, and adds the region country
requirement flag. Existing request and schedule records are preserved.

API paths (under `/api`, Management / Admin only):

- `POST /config/business-details/regions`:
  `{name, delivery_zone, is_active, requires_country?}`.
- `PUT /config/business-details/regions/:currentName`: same fields; omitting
  `name` / `requires_country` preserves their current values for older clients.
- `POST /config/business-details/services`:
  `{category, provider_name, company_name?, is_active}`.
- `PUT /config/business-details/services/:code`: same editable fields;
  the existing internal code cannot be replaced by the client.

## UAT and verification

1. Management adds a region and Zone. Sales sees it for both request types.
2. Add an area under it, submit and approve a delivery, then schedule it.
   Rename the region / change Zone as Admin: existing request, approvals and
   booking stay unchanged; suggestions follow the renamed region. A new request
   receives the new Zone.
3. Disable a region: it disappears from requester choices and forged submissions
   fail. Re-enable it: it returns. Its old requests remain available.
4. Add a provider, submit a request with it, then edit its category / company /
   provider name. Existing provider snapshots stay unchanged; a new request gets
   the current values. Disable / re-enable and check the same access behavior.
5. Check required values, duplicate names, concurrent duplicate creation,
   unauthorized roles and before / after audit history. An audit failure must
   not leave a partial create or rename.
6. Rename an international region: destination country stays required in both
   the UI and API.

26 October 2026: 145 backend results, 21 frontend tests, lint and build passed.
Database tests use isolated synthetic schemas and preserve their fixtures for
inspection. No production deployment or physical-device behavior is implied.
Browser UAT verified Management region creation / rename / disable and provider
creation, Admin region re-enable and provider rename, and Sales receiving the
current region, Zone, provider and required destination-country field. New
edit forms focus their first field so an edit opened from a long list is visible.
