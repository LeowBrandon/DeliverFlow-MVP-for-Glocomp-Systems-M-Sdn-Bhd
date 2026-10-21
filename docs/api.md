# Backend MVP API contract

All routes are under `/api`. Only `/health` and development `/db-health` are unauthenticated. Send `Authorization: Bearer <operator-issued-token>` to other routes. IDs are decimal strings. Money is returned as PostgreSQL decimal strings. JSON bodies are limited to 64 KB; unknown and server-controlled properties are rejected. All errors have `{ "error": "message" }`.

## Permission and endpoint summary

| Method / path | Server-side permission | Behavior |
| --- | --- | --- |
| GET `/me` | Any active authenticated user | Database identity/role |
| POST `/requests` | SALES, PROCUREMENT, PRODUCT | Validate and immediately submit; no draft/edit flow in this MVP |
| GET `/requests?after=ID&limit=50` | Requester teams, Logistics, Management, Admin | Requesters see only their own; maximum 100 per page |
| GET `/requests/:id` | Same roles, owner or operational role | Request, snapshot steps, audit history and schedules |
| POST `/requests/:id/approvals/:stepId` | Exact snapshot approver role | Approve/reject a READY step; no self approval or Admin bypass |
| POST `/requests/:id/schedule` | LOGISTICS, MANAGEMENT, ADMIN | Schedule an approved request atomically |
| GET `/vehicles`, `/drivers` | LOGISTICS, MANAGEMENT, ADMIN | Resources available to scheduler |
| GET `/schedules?after=ID` | LOGISTICS, MANAGEMENT, ADMIN | Up to 100 schedule rows |
| GET/POST `/config/workflows`, `/config/policies` | MANAGEMENT, ADMIN | Read/create complete configurations |
| PUT `/config/workflows/:id`, `/config/policies/:id` | MANAGEMENT, ADMIN | Replace configuration; includes enable/disable |
| GET `/config/pricing` | MANAGEMENT, ADMIN | Trusted pricing configuration |
| PUT `/config/pricing/NORMAL` or `/PROJECT` | MANAGEMENT, ADMIN | Set base and per-kg price |
| POST `/config/vehicles` | MANAGEMENT, ADMIN | Register vehicle with known capacity |
| GET `/config/audit?after=ID` | MANAGEMENT, ADMIN | Configuration before/after history; up to 100 rows |

Use `next_after` for request pagination; schedules/audit use the last returned ID. Drivers have no request or configuration access in this MVP. Role assignment and token provisioning are trusted CLI operations, not public HTTP endpoints.

## Submission and trusted pricing

```json
{
  "customer_name": "Demo customer",
  "delivery_address": "Kuala Lumpur",
  "delivery_type": "NORMAL",
  "requested_date": "2026-11-01",
  "preferred_run": "MORNING",
  "shipment_weight_kg": 10,
  "shipment_size": "SMALL",
  "urgency": "NORMAL",
  "priority": "NORMAL",
  "customer_contact_phone": "0123456789"
}
```

Optional fields: requirements, shipment_size, priority, urgency, delivery_zone, requested_vehicle_type, customer_contact_name, customer_contact_phone. Weight is mandatory, positive, with at most two decimals. Normal requires MORNING or AFTERNOON. Use `PROJECT` for Project/Event and allow a null/omitted preferred run. Dates are calendar-valid YYYY-MM-DD; the MVP does not automatically reject past dates.

Never send `requested_by`, `role`, `estimated_cost_rm` or `status`. The backend reads identity from the hashed-token record and computes `round(base_cost_rm + per_kg_rm * shipment_weight_kg, 2)` using PostgreSQL decimal arithmetic. Missing pricing blocks submission. Example pricing body: `{"base_cost_rm":300,"per_kg_rm":0}`; this is a test illustration, not a confirmed Glocomp rate. Weight and delivery metadata remain requester declarations and require business review.

Submission validates active business policies, selects the lowest-numbered matching workflow, rejects a tie at the winning priority and snapshots conditions, name, approval steps, pricing and policies. Request + instance + steps commit together. No match fails closed. Existing instances never query edited source steps when deciding approvals.

## Workflow configuration

```json
{
  "name": "Project approval",
  "description": "Illustrative two-level review",
  "conditions": {"delivery_type":"PROJECT"},
  "priority": 10,
  "is_active": true,
  "steps": [
    {"step_order":1,"approver_role":"LOGISTICS","is_required":true},
    {"step_order":2,"approver_role":"MANAGEMENT","is_required":true}
  ]
}
```

Lower priority numbers win. Equal step_order values form a level: all required roles at that level must approve before the next level becomes READY. Optional steps are SKIPPED in this MVP; they are informational, not optional voting opportunities. At least one required step is mandatory. Allowed roles: LOGISTICS, MANAGEMENT, ADMIN. Admin cannot act as another configured role.

PUT requires the complete editable object (not IDs/timestamps returned by GET). To disable, resend the editable configuration with `is_active:false`. There is no deletion endpoint. Retired source steps remain for legacy audit foreign keys. Editing required flags does not change instance snapshots; legacy records based on migrations before 004 do not have full immutable snapshots and are not automatically converted.

## Conditions and business policies

Supported legacy conditions remain `delivery_type`, `cost_gte`, `cost_lt`. `{}` is an explicit catch-all. Also supported: `all` and `any` arrays of `{field,op,value}` predicates. Groups and legacy keys combine with AND; all predicates in `all` must match; one predicate in `any` must match. Groups are flat (no recursion).

Operators: `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `in`, `not_in`, `exists`. Ordered comparisons require numbers; membership values must be typed arrays; exists requires a boolean. Missing fields do not satisfy comparisons, even `ne`/`not_in`; use `exists:false` to match absence. Unknown fields/operators fail validation.

Allowed numeric fields: estimated_cost_rm, shipment_weight_kg. String fields: delivery_type, shipment_size, priority, urgency, delivery_zone, requested_vehicle_type, preferred_run, requested_date, customer_contact_name, customer_contact_phone, requirements, requester_role. requester_role is populated from server identity. Dates support string equality/membership, not ordered comparisons. No arbitrary JavaScript, SQL, regex or property paths are accepted.

```json
{
  "rule_name": "Urgent contact required",
  "description": "Illustrative policy for review",
  "conditions": {"all":[{"field":"urgency","op":"eq","value":"URGENT"}]},
  "actions": {"type":"REQUIRE","fields":["customer_contact_phone"],"message":"Contact phone required for urgent delivery"},
  "priority": 10,
  "is_active": true
}
```

Actions are either REQUIRE (supported fields must be present) or REJECT (deny any matching submission), with a required message. All enabled policies run in priority/ID order; the first failed policy supplies the 422 message. No policy silently changes facts or bypasses approvals. Configuration/pricing changes are atomic and audited; an advisory lock ensures submission sees a coherent configuration version through the API. Direct database edits bypass this protocol and must be restricted.

## Decisions and scheduling

Decision body: `{"decision":"APPROVED","remarks":"Reviewed"}` or `{"decision":"REJECTED","remarks":"Reason required"}`. Rejection ends the instance and skips remaining steps. Repeat decisions return 409. Each successful decision stores actor, snapshot step, decision, remarks and server timestamp.

```json
{
  "vehicle_id":"1",
  "driver_id":"7",
  "scheduled_start":"2026-11-01T10:00:00+08:00",
  "scheduled_end":"2026-11-01T12:00:00+08:00"
}
```

Vehicle is required; driver is optional but must be active with DRIVER role when supplied. Vehicle must be active, have a known sufficient max_load_kg, and match requested_vehicle_type if specified. Normal starts exactly at 10:00 or 15:00 Malaysia time according to preferred_run. All delivery starts must fall on requested_date in Malaysia. Project/Event can use any start time and span multiple days. End must be after start; ISO timestamps require explicit timezone.

One active schedule per request. Each interval reserves the entire vehicle and assigned driver. Overlaps use half-open intervals `[start,end)`, so adjacent schedules are allowed. Resource row locks serialize competing schedulers, including different vehicles sharing a driver. Conflict protection applies to API writes; restrict direct SQL writers. This MVP does not batch several requests into the same run, route-optimize, reschedule, cancel, track POD or send notifications. Those need explicit follow-up scope.

Status codes: 201 create, 200 read/update/decision, 400 malformed input, 401 missing/expired/revoked identity, 403 role/self-approval violation, 404 absent/inaccessible request, 409 state/duplicate/schedule conflict, 422 business/rule/resource rejection. Unexpected errors return a generic 500 without database details.

## Management reports

Management/Admin-only report, insight generation and feedback routes are
documented in [management-reporting.md](management-reporting.md). They use
trusted aggregate queries and cannot change operational records. AI remains
disabled until an approved model endpoint is configured.
