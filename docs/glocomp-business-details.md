# Glocomp business details — 20 October 2026

Implemented locally on `codex/glocomp-business-data` from frontend checkpoint `2a5bb73`. Source workbook: `Delivery flow _Driver detail, Zoning.xlsx`. The original workbook is unchanged. This branch does not contain the separate POD integration or its migration 012.

## Source mapping

| Workbook location | Implemented behavior |
| --- | --- |
| `driver!A3:D6` | Full name, preferred name, email and normalized international phone for three drivers. Imported locally without issuing login tokens. Contact data is excluded from source control. |
| `driver!A8:B11` | Three in-house vehicles. Plate matching ignores spaces/case to avoid duplicating VCN 9815. Source descriptions Van / 1 Ton / 3 Ton are retained. |
| `driver!A14:C26` | Twelve transport options including Own, grouped by local transportation, local courier, international courier, air freight and sea freight. Company names are retained where supplied. No rates or external carrier APIs were supplied. |
| `Delivery Zone!A1:B18` | Seventeen destination-region mappings, including Cyberjaya and Labuan. Choosing a region applies its zone server-side. |
| `Delivery Zone!F1` | International destination option, with country entry. The application uses International as the zone label for this option. |
| `Delivery Zone!A20:A33` | Fourteen area suggestions, including Klang Valley. No additional locality-to-zone mapping is invented; the selected state/region supplies the zone. |
| `Delivery Zone!F3:I15` | BX / Box, PL / Pallet, CTN / Carton; quantity; length/width/height in cm; gross/net weight in kg. |

The user confirmed **all three vehicle capacities remain unconfirmed**. The importer leaves new numeric limits null. When an existing vehicle matches, its earlier numeric value is retained for traceability but marked unconfirmed and excluded from new bookings. Existing schedules are not cancelled or rewritten. Logistics/Management/Admin can use Resources → Edit vehicle to enter a confirmed load limit. A later identical import does not undo that confirmation. The workbook's “1 Ton / 3 Ton” labels are not treated as verified load limits.

The user confirmed **details per package type**: each row describes identical packages, quantity, dimensions and gross/net weight per package. Separate rows support different sizes or weights. Total shipment gross weight = sum(quantity × gross weight per package), calculated in hundredths of a kilogram on the server. Approval pricing and capacity checks use this derived total. Dimensions and net weight are optional; if any dimension is supplied, all three are required. Net weight cannot exceed gross weight. Legacy requests can still use total shipment weight without package rows. No volumetric-weight or pallet-fit limits are assumed.

## Screens and authorization

- Normal / Project request forms: destination region, mapped zone, locality, optional international country and preferred transport option, plus package rows and derived total gross weight.
- Request details and corrections preserve packaging and the selected provider snapshot. Earlier approval versions retain their original submitted details.
- Management/Admin → **Business details**: edit and enable/disable existing destination mappings and transport options. Changes are audited and apply on new submissions/corrections. Historical request zones and provider snapshots stay unchanged. Adding wholly new catalog entries is outside the current editor.
- `/api/business-details`: authenticated requester and operational roles; excludes driver identities/phones and inactive choices. Driver accounts cannot access it.
- `/api/config/business-details`: Management/Admin only, including inactive entries; `PUT /api/config/business-details/regions/:name` and `/services/:code` use strict validation, configuration locking and audit.
- Destination region, country and transport option code can be used by existing configurable workflow/policy conditions. No approval thresholds, prices, service restrictions or maximum stops were inferred from this workbook.

Transport choices are **preferences**, not confirmed carrier assignments, quotes or bookings. The current scheduling endpoints continue to allocate in-house vehicles/drivers. External-carrier fulfillment remains a separate feature.

## Database and private import

Additive migration: `013_glocomp_business_details.sql`. Migrations already applied remain unchanged. Numbers 006/010 belong to the driver teammate, and 012 is the separately prepared phone consolidation; 013 does not depend on them.

The local database was backed up to a Git-ignored private dump before applying 013. Restore was not tested. The resource importer ran as the existing Management demo account and added three drivers and two vehicles, matching one existing vehicle; no identity/contact conflicts were reported. All three source vehicles require capacity review. Existing demo resources remain available and were not removed.

Private input: `database/private-imports/glocomp-resources.json`, extracted locally from the supplied workbook and excluded by `.gitignore`. Recreate that file from the authorized workbook for another environment rather than committing it. Import command, from backend:

```powershell
node scripts/importBusinessResources.js ../database/private-imports/glocomp-resources.json manager@example.test
```

The trusted operator CLI requires an active Management/Admin actor, runs transactionally and audits imported changes. It matches driver email and normalized plate, preserves differing identities/contacts for review, never issues credentials, and supports the canonical `driver_contacts.phone_e164` store when migration 012 exists. Until then it uses the current 008 contact store. When combining branches, retain that adapter and review the existing 012 migration sequence.

## Verification

- 12 frontend tests and 18 backend unit tests passed.
- Latest re-run on 21 October: 31 PostgreSQL/HTTP scenarios passed (32 Node results including the parent suite); schema retained: `df_test_1792515830575_c7d31c5a`. This includes the canonical-contact import contract check.
- Frontend lint/build passed. Browser verification caught and fixed an initial field-wrapper rendering error; the final form rendered successfully.
- Synthetic browser schema: `df_browser_1792492026542_ea11f893`. Sales submitted three 10 kg boxes plus two 5 kg cartons; saved total was 40 kg, Selangor mapped to Local, Own was preserved, and correction reopened all rows/provider selection. Management edited Selangor's zone in that isolated schema. Real delivery requests were not used for browser tests.
- [Synthetic browser evidence](frontend-evidence/business-packaging.png).

Remaining business inputs: confirmed vehicle load limits, approved pricing and approval conditions, carrier fulfillment rules/rates and any volumetric/stop restrictions. These are not established by the supplied workbook.

## Driver teammate merge notes

Migration **013 is allocated and already applied locally**. Use **014** for the upcoming photo migration if it has not already been created/applied. The older integration note reserving 010 described a proposal, not unfinished code; the teammate confirmed the page/photo implementation had not been written. Do not renumber any applied migration.

This branch is based on the frontend checkpoint; the driver's branch already includes 006 and 012. When combining, preserve **driver_contacts.phone_e164** as the live store from 012. Keep the new `preferred_name` field in driver listings alongside the canonical contact join. The importer detects that canonical store and avoids writing to the archived 008 table. The dedicated integration contract test verifies that path; re-run the combined migration/test suite on the driver's complete branch as well.

In `routes.js`, retain all POD secret routes before staff bearer middleware, and add the business-detail routes after staff authentication. Do not replace the driver's router wholesale with this branch's version. Combine both services' imports and tests. Keep multer and its backend lockfile changes when they arrive. Package rows and provider snapshots also need to reach the driver view when that page is implemented.

Temporary remote-demo access scripts, credentials and role-switcher changes are outside this business-data commit. Real driver contacts and database dumps are excluded from Git. The import script is provided, but each environment needs its own authorized private input file.
