# Delivery request Excel / CSV import — R013 / R082

Implemented locally on 3 November 2026. The user confirmed **Sales, Procurement
and Product** may import their own requests, **one row per request**, with **no
partial import when any row fails**. This supersedes the original register's
Procurement/Logistics ownership wording. Logistics, Management, Admin and Driver
cannot use these import endpoints. No new role impersonation capability exists.

## User operation

1. Open **Request delivery → Import requests** and download the Excel or CSV
   template. Use one worksheet with the 15 base headers and the Project columns
   where needed (20 columns in the current template); reordered headers
   are accepted. Do not add columns for status, identity, cost, priority or roles.
2. Fill in the delivery rows. The limit is **200 requests per file, 2 MB upload**,
   with at most 8 MB expanded XLSX data and 200 ZIP entries. These are technical
   limits, not a daily delivery cap. Delete trailing formatted rows outside the
   supported range. CSV must be UTF-8 and comma-delimited, with standard quoting
   for commas, line breaks or double quotes.
3. Upload and preview. Review every row's order references, customer/Deliver To,
   date, zone, weight, server estimate, approval roles, errors and similarity
   reminders. Correct errors in the original file and upload again. A row may
   show its first validation error; re-preview after fixing it.
4. Confirm only after the entire file passes. Each request is submitted as the
   authenticated uploader, with a real approval workflow, not auto-approved or
   scheduled. Packaging stays with Logistics, and priority/urgency requires the
   existing Logistics/Management review.
5. Keep the returned row/reference → DF request mappings. Your recent imports
   lists the latest 50 previews/results and lets you reopen a preview or recover
   a completed receipt after a connection interruption.

## Template fields

| Header | Requirement / meaning |
| --- | --- |
| `import_reference` | Required, up to 100 characters; stable reference unique per uploader account. Case-insensitive, trimmed. |
| `so_number` | Required; sales order reference. Same SO on another delivery is allowed. |
| `glocomp_purchase_orders` | Optional Glocomp **supplier** PO references, separated by `;`. Maximum 50 × 100 characters; trimmed and deduplicated. Literal semicolons inside a PO are not supported by this template. |
| `customer_name` | Required. |
| `delivery_address` | Required **Deliver To** address, not automatically Bill To / Sold To. |
| `contact_name` | Optional for NORMAL; required Site PIC name for PROJECT. |
| `contact_phone` | Required text; preserve `+` and leading zero. Numeric Excel phone cells are rejected. |
| `delivery_type` | Required `NORMAL` or `PROJECT`. |
| `requested_delivery_date` | Required `YYYY-MM-DD`; correctly formatted Excel date cells also work. Not inferred from a document filename or document creation date. |
| `departure` | Normal: `MORNING` or `AFTERNOON` (also 10AM / 3PM, 10:00 / 15:00). Project: leave blank for Logistics' flexible scheduling. |
| `destination_region` | Required active configured state / region. Matches case-insensitively, using the canonical configured name; zone comes from the server mapping. |
| `delivery_locality` | Optional area / town; successful confirmation may learn its regional suggestion, as manual submission already does. |
| `destination_country` | Required where the configured region requires a country; otherwise optional. |
| `estimated_weight_kg` | Required positive shipment estimate, at most two decimal places, subject to existing range/policy checks. Not inferred from item quantity. |
| `requirements` | Optional delivery/site instructions. |
| `project_site_name` | Required for PROJECT; leave blank for NORMAL. |
| `project_access_start` | Required for PROJECT. Text `YYYY-MM-DD HH:mm` is Malaysia time, or use full ISO with timezone. |
| `project_access_end` | Required for PROJECT, later than start; same format. |
| `requested_manpower` | Optional PROJECT integer 0–9999; blank means unknown. |
| `requested_equipment` | Optional PROJECT equipment requirement, up to 1000 characters. |

Legacy 15-column Normal templates remain supported. Project files must include
the site/window columns and Site PIC. See `project-event-site-details.md` for
the conditional validation, allocation confirmation and migration 033.

The Excel template formats columns as text to preserve identifiers. Do not use
formula, hyperlink or rich-content cells; cached formula results are not accepted.
CSV values are plain data and never evaluated as formulas. This feature does not
perform PDF/OCR extraction, SAP integration, product-line import, route planning,
or bulk changes to existing requests.

## Validation, transactions and duplicates

Preview reuses the same request validation, active region mapping, PostgreSQL
decimal pricing, business policies and workflow selection as a manual submission.
Invalid files/rows create no requests, approvals or learned areas. A valid preview
stores its validated rows privately for confirmation and expires after **30
minutes**; it is not a delivery reservation.

At confirmation the server rechecks current identity, ownership, expiry, row
references and all business validations. A fingerprint also compares the reviewed
pricing, policies, selected workflow/steps, role and resolved input. A change
requires another preview (409). A shared configuration lock keeps the confirmed
batch consistent with one set of rules.

All row inserts, approval instances, reference mappings, locality learning,
receipt and import audit commit in **one transaction**. Any late failure rolls
everything back. PostgreSQL identity sequences can still have gaps after a
rollback; a gap does not mean a request was partially saved.

Import references are unique per authenticated account across confirmed imports.
The same reference cannot be re-uploaded by that account with different spelling
or whitespace to create another request. Different users can have the same
reference. Reconfirming the **same preview** returns its original receipt,
including after expiry, rather than creating more requests. Overlapping previews
and concurrent confirmations are serialized per owner and protected by database
uniqueness constraints.

The same SO, address and requested date only produces a **check reminder**,
including within a file, so legitimate split deliveries remain possible. These
checks consider only the uploader's existing requests; other users' data is not
exposed. A user deliberately supplying a new import reference for the same
delivery can still submit it after reviewing the reminder; this is not fuzzy
automatic deduplication.

## API and storage

All paths are under `/api/request-imports`, after staff bearer authentication:

- `GET /template?format=xlsx|csv`: generated template.
- `POST /preview`: raw `application/octet-stream` bytes, with URI-encoded
  basename in `X-File-Name`. No multipart dependency is added.
- `POST /:previewId/confirm`: empty JSON object; the server uses stored rows,
  never client-supplied preview values, price, user ID or approval status.
- `GET /`: latest 50 previews/results for the current account.
- `GET /:previewId`: owner-only preview/results. Other accounts receive 404.

The parser bounds upload and actual decompressed sizes, rejects unsupported or
encrypted archives, conflicting ZIP headers, external-link/macro entries and XML
entity declarations. XLSX data is processed in memory, not extracted to disk.
This is tested input handling, not a penetration-test certification.

Migration **029_request_imports.sql**, after the multi-PO migration 028, adds
`delivery_request_imports` and `delivery_request_import_rows`. Raw uploaded file
bytes are not retained. Valid previews contain private request data in JSON;
completed receipts/reference mappings are retained for audit and idempotency.
Expiry prevents confirmation but does not delete stored previews. Production
preview-data retention/cleanup remains an operational policy to agree; no
destructive cleanup job is installed here.

## Verification and rollout

The full backend suite passed **215/215**; frontend tests **25/25**, lint and
build passed. Import tests cover real XLSX/CSV, Unicode filenames, quoted
addresses, optional/multiple POs, invalid rows, policy rejection, owner privacy,
pricing/mapping/role changes, expiry, duplicate upload, concurrent confirmation,
last-row and audit rollback, and an actual 200-row import. This is not a
50-concurrent-user load test or client/browser UAT sign-off.

Existing business/demo databases have **not** been migrated/restarted. Preserve
applied migrations; back up and inspect all pending files before the standard
migration command. Build/deploy matching backend and frontend. Coordinate new
numbers 028 and 029 with teammates before sharing them.

```powershell
# From backend
npm.cmd run db:status
npm.cmd run db:backup
npm.cmd run migrate
npm.cmd run test:integration
# From frontend
npm.cmd test
npm.cmd run lint
npm.cmd run build
```

Initial UAT: download/fill both templates; import as each requester role; verify
errors block the entire file, second-PO search, Sales ownership, fresh approval
steps, no resource reservation, duplicate confirmation returning the same DF
IDs, a deliberate split delivery reminder, rule-change re-preview, and results
recovery from history. Use synthetic data for shared demos.
