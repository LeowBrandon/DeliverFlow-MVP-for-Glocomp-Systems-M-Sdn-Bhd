# Request amendment notifications

Approved behavior: notify the original requester when Logistics changes a
request. No acknowledgement is required and notifications do not block approval
or scheduling. Procurement and Product receive updates to their own requests.
Existing Management/Admin correction rights also produce requester notifications;
this feature adds no new editing permissions.

## Included changes

- Request corrections: changed customer/order/destination/date/departure,
  shipment, transport and instruction fields.
- Logistics packaging changes, including first recorded packaging, with a reason
  field in the review form. Older API callers can omit that reason and receive
  the explicit default "Logistics updated packaging".
- Logistics or Management priority/urgency changes. Confirming unchanged values
  does not produce an amendment notification.
- No notification for requester self-corrections, unchanged values, failed
  validation or stale writes. Draft allocations and routine approval actions
  are not request amendments.

The notification contains immutable before/after values, actor name/role, reason,
time and DF/SO/PO references captured at the change. It is inserted in the same
transaction as the request, approval snapshot and audit write. If insertion
fails, the mutation rolls back. Internal pricing/policy snapshots and POD secrets
are excluded. Completed POD evidence and historic notifications stay unchanged.

## API and UI

`GET /api/request-updates` returns the latest 100 amendments for the authenticated
user only, newest first. Query parameters are rejected; callers cannot select
another recipient. Bearer authentication is required and Driver is denied.
No notification-write endpoint is exposed. Existing `/api/notifications` remains
the backward-compatible completion feed.

Requester navigation is now **Request notifications**, showing amendment and
completion entries in date order. Amendment entries display a before/after table
and a button to open the request/history. A latest-amendment banner appears on
other requester pages. Updates refresh every 30 seconds with a manual refresh
button. These are informational entries; there is no read/unread tracking or
acknowledgement workflow. There is no Email, WhatsApp or browser push send.

## Migration and setup

New file: `021_request_amendment_notifications.sql`. Applied migrations are
unchanged. Back up the target database, then run from `backend`:

```powershell
npm.cmd run migrate
```

Apply 021 to each deployment schema before starting the updated backend/frontend.
Restart the backend and rebuild the frontend. Existing historical amendments
are not backfilled because exact former values cannot safely be inferred.
Do not deploy the new UI against an older backend without `/api/request-updates`.

## Verification — 24 October 2026

- 8 new integration results: exact snapshots/dates, original-recipient isolation,
  all three requester roles, no-op suppression, unchanged approvals, rollback on
  injected notification failure, and immutable history.
- 120 existing backend regression results passed.
- 19 frontend tests, lint and build passed.
- Browser: synthetic Sales dashboard banner → notification page → before/after
  date/address, packaging and priority values → request detail/history.
- Local public database was backed up before applying 021; restore was not tested.
- Public demo was not redeployed. UI testing used a separate build and synthetic
  database schema. No business records were changed by UAT.

Suggested UAT: Logistics corrects a Sales request with a reason; Sales opens
Request notifications and checks old/new values and order references; another
Sales account sees none; Logistics continues normal approval without Sales
confirmation. Repeat for packaging and Management priority changes.
