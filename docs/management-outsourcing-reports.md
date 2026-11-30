# Management outsourcing analysis and report export

## Agreed business definition

The outsourcing section uses **scheduled start dates in Asia/Kuala_Lumpur**,
inclusive of the selected From / To dates. It deliberately differs from the
original request KPIs, which use requested delivery dates. Both bases are
labelled in the UI and exports; their totals need not match.

One schedule / delivery attempt is one arrangement. Each batch counts
independently; a shared vehicle trip with five assigned deliveries contributes
five arrangements, not one vehicle run.

Outsourcing rate = outsourced valid arrangements / all valid arrangements × 100.
Only non-cancelled schedules whose parent request is currently APPROVED count.
This includes planned, in-progress and completed arrangements, not only executed
deliveries. External drivers and courier / freight both count as outsourced and
are shown separately. A legacy unknown arrangement type is reported separately.

Draft allocations have no confirmed schedule and do not count. Cancelled / failed
attempts are excluded and remain visible in details. A retry is a new attempt;
its cancelled predecessor is not counted again. Requests with other current
approval statuses are excluded. Zero denominator is “Not available”, not 0%.
These are current recorded states, not a historical month-end snapshot or a
measure of actual external expenditure, route performance or causes of delay.

## Reasons recorded by Logistics

The allocation form offers these categories, required for a new outsourced
confirmation (a draft may remain incomplete):

| Code | Label |
| --- | --- |
| VEHICLE_UNAVAILABLE | Vehicle unavailable |
| DRIVER_UNAVAILABLE | Driver unavailable |
| AREA_DISTANCE | Area / distance |
| SPECIAL_REQUIREMENTS | Special vehicle / equipment |
| OTHER | Other |

The existing reason / remarks text remains required on confirmation. Category
and remarks are preserved in the confirmed allocation JSON snapshot. Switching
back to Internal clears the external reason fields. Historical records lacking
a category remain **Unclassified / legacy**; neither migration nor AI guesses
their cause. No new migration is required. Older clients / incomplete saved
drafts must provide the category before confirming a new outsourced booking.

The report shows totals, rate, external-driver / courier / unknown-type split,
weekly (Monday start) and monthly trends, reason distribution, providers, regions
and delivery details. Weekly / monthly buckets use only dates inside the chosen
period; missing buckets have no valid arrangements. Reason/provider/region share
uses all valid outsourced arrangements as denominator, rounded to one decimal.

## PDF and Excel

Management / Admin load a report, then select Export PDF or Export Excel. The
backend recalculates one consistent database-statement snapshot and verifies
the loaded `snapshot_id`. If relevant evidence changed, it returns 409 and asks
the user to reload rather than export a different set of numbers silently.
Generated time is the export calculation time; the evidence reference stays the
same when its data did not change. Export files are generated in memory and are
not published at public URLs or stored by the production application.

PDF is an A4 management summary: rate, totals, trends, reasons, top 20 providers /
regions, request-date metrics and definitions. Full breakdowns and all delivery
rows are in the genuine `.xlsx` export, with Summary, Reasons, Weekly trend,
Monthly trend, Providers, Regions, Delivery details and Definitions worksheets.
The rate cell has a live formula and matching cached value. Existing RM estimate
strings retain their recorded precision; they are not represented as actual
outsourcing costs. User-entered strings are written as text, never formulas.

Delivery details include schedule/request/batch references, scheduled MYT date,
customer, destination, region/Zone, SO/PO/DO, mode, arrangement type, provider,
reason/remarks, schedule/request status and inclusion in the rate. Driver phones,
POD secrets, private storage paths and login credentials are excluded. Page UI
details are expandable and paginated in groups of 25; Excel contains every row.

Limits: inclusive 1–366 days and at most 10,000 schedule records, including
excluded history. Larger periods fail with 422 and request a shorter range;
there is no silent truncation. PDF and UI provider/region summaries are explicitly
labelled top 20. All groups remain in Excel.

## Authorization and AI boundary

The existing Management / Admin report authorization protects read, insight and
export endpoints. All other roles and unauthenticated callers are denied.
`POST /api/reports/management/export/pdf` and `/xlsx` accept only
`{from, to, snapshot_id}`; no client-supplied figures, roles or generated text
are authoritative. Response headers specify an attachment, `no-store` and
`nosniff`; the UI downloads using the current bearer token.

Standard / AI insights can select the outsourcing rate as a review topic. Only
aggregate metric candidates are sent to a configured model. Customer addresses,
delivery details and reason remarks are not sent, and AI cannot invent causes,
prices or decisions. Exports contain deterministic report evidence; they do not
claim to preserve an earlier AI narrative.

## Dependencies and deployment

Run `npm.cmd ci` in backend after integration. PDFKit and ExcelJS are declared
backend dependencies. A compatible patched UUID override is pinned for ExcelJS;
the lockfile also contains the non-breaking body-parser security update.
`npm audit --omit=dev` reports zero vulnerabilities at verification time.

Ship `backend/assets/fonts/NotoSansCJKsc-Regular.otf` and its accompanying
`OFL.txt` license with the backend. The ~16 MB font supports English, Malay and
Chinese PDF text without depending on a font installed on the host server.
Source: https://github.com/notofonts/noto-cjk/tree/main/Sans/OTF/SimplifiedChinese
License: https://github.com/notofonts/noto-cjk/blob/main/Sans/LICENSE
Other writing systems may require an approved font with the necessary glyphs.

Use backend and frontend from this change together so the new reason category
is available to Logistics. Database migrations 001–024 remain unchanged; this
feature uses the existing allocation JSON contract. Public demo deployment and
commit / push remain separate actions.

## Verification and UAT

27 October 2026: 155 backend results across regression and focused follow-ups,
22 frontend tests, lint and build passed. Real PDF/XLSX downloads were tested
through HTTP and the Management page using isolated synthetic data. PDF pages
were rendered and checked for alignment, Chinese glyphs and pagination; Excel
was reopened with ExcelJS and independently with openpyxl to verify formulas,
cached rate, Unicode, complete remarks and text-only formula-like customer names.

Coverage includes MYT midnight boundaries, requests outside the requested-date
cohort, split batches, courier/driver/legacy types, drafts, cancellation/retry,
excluded parent status, denominator zero, stale snapshot rejection, role denial,
missing / invalid reason categories, no partial booking, maximum record limits
and no phone/secret exposure. The AI privacy regression still verifies no
customer or injected instruction is sent to the model.

Initial UAT:

1. Logistics selects an external provider, reason category and remarks; confirms
   an approved batch. Missing category must block confirmation without booking.
2. Management loads the scheduled period and checks its rate, reasons, weekly /
   monthly views, provider/region groups and the batch DO in details.
3. Cancel an arrangement and retry the batch. Old attempt stays in details as
   excluded; only its valid retry contributes to the rate.
4. Check a legacy missing-category row remains unclassified. Do not rewrite it.
5. Export both formats; compare period, reference and totals. Confirm full
   customer/location/SO/PO/DO/reason details in Excel and no exposed driver links.
6. Change evidence after loading, then export: reload should be required.
7. Repeat with Admin; verify Sales, Procurement, Product, Logistics and Driver
   cannot read or export management reports.
