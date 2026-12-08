# React frontend integration — 13 October 2026

The existing `frontend/` connects to the Express API. Its light Glocomp theme, white panels, separate Normal/Project flows and operations/configuration navigation follow the supplied branding and [DeliverFlow prototype](https://deliverflow-dpvp-master.shenloiteck.chatgpt.site/). The hosted prototype was inspected read-only and was not modified or redeployed.

## Run against the existing local backend

Keep the backend running on 127.0.0.1:3001. In a separate PowerShell terminal:

```powershell
Set-Location C:\Users\User\Projects\deliverflow\frontend
npm.cmd ci
npm.cmd run dev -- --host 127.0.0.1
```

Open the Local URL Vite prints, normally http://127.0.0.1:5173. The default `/api` proxy targets the existing backend on port 3001. There is no browser-side database connection, embedded credential or cross-origin production API address.

Sign in with an existing operator-issued token. For example, run this from `backend/` and copy only the token into the local sign-in screen:

```powershell
npm.cmd run access -- issue sales@example.test
```

Use the existing Logistics and Management demo emails for those roles. Never share actual tokens or commit them. The frontend verifies `/api/me`; there is no role selector granting permissions. Tokens remain in React memory, clear on sign-out/reload, and 401 responses end the session. Corporate SSO remains a planned integration. An expired token must be reissued by an authorized operator.

## Implemented screens and API mapping

| Screen | API / behavior |
| --- | --- |
| Dashboard | Paginates `/requests`; counts only accessible requests; distinguishes approval status from delivery execution |
| Normal delivery | `/requests` submission; mandatory 10:00/15:00 MYT preferred run |
| Project / Event | `/requests` submission; custom schedule interval chosen after approval |
| My requests / Delivery records | Search, requested-date, type and status filters over accessible records; request details, snapshot steps, decisions and schedules |
| Approval queue | Pending requests; exact-role READY approval/rejection controls; mandatory rejection remarks |
| Planning | Approved unscheduled requests and resource bookings; allocation through `/requests/:id/schedule`; full-vehicle interval, capacity and conflict checks remain server-enforced |
| Resources | Logistics/Management/Admin can create and edit vehicles/drivers, including driver phone numbers, and deactivate/reactivate resources with booking checks and audit |
| Delivery Schedule | Weekly remaining load and planned stops; explicit Logistics route confirmation required; closed/unknown/reserved/full cases distinguished; zone required for request prefill; operational trip planning and Limited thresholds |
| Rules & workflow | Workflow create/edit, enable/disable, priority, conditions, approval levels, roles and required flags |
| Business policies | Policy create/edit, enable/disable, conditions, REJECT / REQUIRE actions and validation messages |
| Delivery pricing | Base/per-kg pricing for both delivery types; server-calculated costs only |
| Configuration audit | Paginated audit history with before/after values |

The visual condition editor supports both ALL and ANY groups, the backend's allowlisted fields/operators, typed numeric comparisons, existence checks and membership lists. Legacy delivery_type / cost_gte / cost_lt conditions are converted to equivalent predicates when saved. Membership values use one item per line so values containing commas are preserved.

Requester teams see only requester navigation. Logistics sees operations. Management/Admin also see configuration. Backend authorization remains authoritative. DRIVER users receive a verified-account placeholder; driver screens, links, POD and rescheduling belong to the driver's integration work.

## Scope boundaries

Sales Order imports, outsourcing, overrides, reports and notifications remain outside this implementation. Shared trips and real capacity are now implemented alongside exclusive whole-vehicle schedules. Scheduling starts on the requested date. Unscheduled requests can be corrected under the same request number with fresh approvals; planned bookings can be undone with a reason. General driver rescheduling remains a separate integration. No sample KPI totals are inserted into live screens. See [shared trips](shared-trip-availability.md), [request corrections](request-corrections.md) and [resource management](resource-management.md).

The production frontend is a static build served through the same-origin reverse proxy described in architecture.md. Vite's proxy is development-only. The original scaffold CSS files remain in the repository but are no longer imported; the health-check interaction remains in BackendConnection.jsx.

## Verification

```powershell
Set-Location C:\Users\User\Projects\deliverflow\frontend
npm.cmd test
npm.cmd run lint
npm.cmd run build
```

Eleven frontend tests cover protected submission fields, Malaysia time conversion, weekly date arithmetic, availability labels and booking counts, condition preservation, combined filters, role visibility helpers, API errors/session expiry and pagination. Browser checks are recorded in [frontend-verification.md](frontend-verification.md) and [shared-trip-availability.md](shared-trip-availability.md).

Optional isolated browser fixture (trusted operator, local development only):

```powershell
# Terminal 1, backend directory:
node scripts/frontendFixture.js --isolated-browser-tests

# Terminal 2, frontend directory:
$env:DELIVERFLOW_API_TARGET = 'http://127.0.0.1:3101'
npm.cmd run dev -- --host 127.0.0.1 --port 5174 --strictPort
```

The fixture creates a new `df_browser_...` schema, seeded synthetic users/pricing/resources, and a loopback-only API on port 3101. It does not change public-schema data. Its clearly documented synthetic tokens are for this temporary fixture only, expire after one hour, and are revoked when it stops. Type `stop` in the fixture terminal to stop it; schemas are retained for inspection. Never deploy this helper. `DELIVERFLOW_API_TARGET` is a server-side Vite setting, not a bundled VITE_* credential. Use a new terminal or remove that temporary environment variable before returning to the real API on port 3001.
