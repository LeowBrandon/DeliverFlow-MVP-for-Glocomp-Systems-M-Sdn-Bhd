# Logistics allocation handoff — UAT

Agreed scope: Internal and Outsourced transport; drafts before final approval;
confirmation after all required snapshot approvals; working driver POD links;
WhatsApp **simulation only** until Glocomp supplies its WABA configuration.

## Setup

Use the existing repository and database. Back up first, then in `backend` run
`npm.cmd run migrate`. New migration: `018_logistics_allocations.sql`.
It adds allocation history, UAT notification receipts and external schedule
metadata. Earlier applied migrations remain unchanged. Driver migrations
006, 012, 014 and 016 are prerequisites and remain in the migration sequence.

Build the frontend with `npm.cmd run build` in `frontend`, then restart the
backend/demo process. An already-running demo needs its isolated schema
migrated too; changing `public` alone does not update that schema.
Configure `PUBLIC_BASE_URL` to the reachable frontend/demo HTTPS host, without
`/api` or `/demo`. A local development host is usable only on that computer.
Keep credentials and private POD storage outside Git.

## Workflow

1. Sales / Procurement / Product submits estimated shipment weight and destination.
2. Logistics opens **Planning**, which now includes pending and approved requests.
3. Logistics records packaging, then uses **Allocate resources**.
4. **Save draft** records a versioned, audited plan. It reserves nothing and sends nothing.
5. The existing configured approval workflow runs; Admin cannot bypass its steps.
6. After approvals, **Confirm booking** saves the current form, rechecks the
   approval instance and resources, and reserves the complete interval.
7. Driver bookings generate a single-use POD link and `UAT_SIMULATED` receipt
   in the same database transaction. No WABA or other external provider is called.
8. Copy the displayed message and manually send it to the test driver.
9. Driver opens the link, uploads evidence, and submits success or failure.
   The attempt remains in history; a failed request can be scheduled again.

### Allocation options

- Internal: active driver, real own-fleet vehicle and confirmed sufficient load.
  The driver needs a valid phone from canonical `driver_contacts.phone_e164`.
- Outsourced / External driver: active transport provider, availability confirmation,
  outsourcing reason, driver name and phone. No employee account or fake vehicle
  is created. The provider and contact details are snapshotted for the attempt.
- Outsourced / Courier or freight: provider confirmation, reason and optional
  tracking number. There is no driver POD link or driver notification. Carrier
  tracking is recorded only; there is no carrier API/status synchronisation.
- Existing shared trip: confirm through **Schedule & resources → Assign to an
  existing shared trip instead**. One stop and shipment weight are reserved;
  a POD link and UAT preview are prepared atomically using the trip's driver.
  This replaces a draft with the chosen trip's actual allocation and keeps the
  previous draft in configuration audit. It does not reserve another whole vehicle.

The allocation start and work end include preparation, travel and unloading.
Confirmed arrival must fall inside the work interval. Return/recovery buffer is
added exactly once after work end. Normal departures retain 10:00 / 15:00 MYT
and the request date; Project deliveries can span days. Pending permits block
confirmation. Permit status is Logistics' recorded confirmation, not an external
permit-system integration.

Equipment / handling notes record arrangements only. Equipment stock, individual
equipment reservations and supplier bookings are not automated in this MVP.
Vehicle types/capacities come from actual Resources, not prototype sample tonnages.

## Retry and corrections

- Conflicting resources or missing phone roll back the booking, link and receipt.
  The saved draft remains available for correction and retry.
- Draft updates use a version check; stale writes receive 409.
- A corrected request requires a reviewed draft tied to its new approval snapshot.
- Confirmation is protected against duplicate/concurrent submissions.
- Undo a planned booking with a reason to release it; live POD links are revoked.
  Reallocate on the same request after undoing. Started/completed attempts remain
  protected and are not silently rewritten.
- The raw POD secret is returned once, held in frontend memory and never written
  into audit or notification receipts. Copy it before navigating away. After a
  refresh, **Generate replacement POD link & UAT preview** creates a new link and
  revokes the previous one; do this only when replacing the driver's old link.
- The current driver link TTL remains the existing configurable 72-hour default.
  The UI shows its actual expiry. A far-future booking needs a fresh link nearer
  departure; production dispatch timing / expiry policy still needs confirmation.
- Demo-wide access expiry is enforced separately by the demo service.

## UAT checklist

| Scenario | Expected |
| --- | --- |
| Sales submits; Logistics opens Planning | Pending request is visible |
| Save incomplete draft before Management approval | Saved; no booking/link/message |
| Confirm before all required approvals | Blocked server-side |
| Save draft, leave page, return | Selections, notes and times persist |
| Internal vehicle/driver overlaps, including return buffer | Blocked; no partial booking |
| Driver phone missing | Blocked; no partial booking |
| Outsourced driver without employee login | Real POD page, upload and submit work |
| Same driver phone overlaps Internal / Outsourced booking | Blocked in allocation confirmation |
| Provider not confirmed, inactive, or permit pending | Blocked |
| Courier with tracking | Provider/tracking saved; no fake driver or vehicle |
| Outsourced booking | Does not reduce own-fleet weekly availability |
| Shared trip confirmation | Load/stop capacity decreases; UAT preview appears |
| Click Confirm twice / concurrently | Exactly one confirmed booking |
| Copy link and open on another device | Works only if public host is reachable |
| Complete POD, then replay link | Link no longer usable |
| Replace link / undo booking | Old link no longer usable |
| Review UAT notification | Clearly simulated; no actual WhatsApp delivery claim |

## Real WABA integration, later

Still required from Glocomp: approved sender/account details, server-side API
credentials, appropriate approved notification template and secure webhook
configuration. Implement an outbox/worker with bounded retry, duplicate-send
protection and provider delivery callbacks before labelling messages sent or
delivered. Never undo a confirmed schedule merely because a provider send fails.
Do not test by messaging real drivers without explicit authorisation.

## Automated verification

From `backend`:

```
node --test test/allocations.integration.test.js test/integration.test.js test/pod.integration.test.js test/demo.test.js test/users.database.test.js test/insights.database.test.js test/unit.test.js test/insights.test.js
```

Tests use isolated schemas and synthetic contacts; no live delivery records are
deleted. From `frontend`: `npm.cmd test`, `npm.cmd run lint`, `npm.cmd run build`.
Device camera/GPS, real WABA delivery and real carrier status remain separate
UAT/integration checks.

Verified on 23 October 2026: 100 backend test results and 15 frontend tests
passed; frontend lint/build and local smoke passed (17 migration files recorded).
Browser walkthrough on a separate synthetic schema saved an Internal draft while
approval was pending, recorded packaging, completed Logistics then Management
approvals, reopened the persisted draft, changed it to an external driver,
confirmed the booking and displayed the UAT message preview. Refresh retained
the confirmed allocation. No external message was sent. The existing public
demo was restarted without changing its tunnel URL or reviewer credentials;
both reviewers' seven roles and the new allocation read API were verified.
