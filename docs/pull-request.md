# Proposed PR: Secure delivery request, approval and scheduling backend MVP

Target branch: confirm the team's base branch before opening. Working branch: `chore/database-foundation`. This is the prepared PR description; publishing the branch does not create or merge a PR.

## Problem and behavior

The backend previously exposed health checks and a demo workflow selector. It now supports authenticated delivery submission with server-calculated cost, policy validation and transactional workflow snapshots; sequential role-specific decisions with audit history; Management/Admin configuration; and approved-request scheduling with resource conflict protection.

Migration 005 extends the existing schema. Migrations 001-004 are unchanged from the starting workspace. Existing approval instances retain their snapshot steps when source rules change. Unknown or client-controlled fields are rejected, requester access is scoped, and duplicate approval/scheduling races are tested against PostgreSQL.

## Review focus

- Role and object authorization, trusted pricing, transaction boundaries and snapshot preservation.
- Required/optional step semantics, winning-priority ties and fail-closed rules.
- Vehicle/driver locks and half-open schedule conflicts. Direct database writers must be restricted.
- Baseline procedure for the existing database; separate migration/runtime credentials for production.

## Validation

See [verification.md](verification.md) for actual final results. Commands: backend unit tests, isolated PostgreSQL/HTTP integration tests, existing approval demo, frontend lint/build and `git diff --check`.

## Limitations and deployment notes

The frontend still needs integration with these APIs. Local authentication uses operator-provisioned expiring tokens; production AD/Google SSO is a documented design. Pricing and demo workflows require business review. No draft editing, cancellation, rescheduling, shared vehicle-run batching, routing or notifications are provided. No load-capacity claim is made. Additive migration must precede starting this backend. Test schemas are retained until approved cleanup.

All starting uncommitted foundation files belong to this change set and need review alongside the new files. Do not include `.env`, credentials, generated frontend/dist or node_modules. No database resets or existing-data deletion were performed. See Git history and the remote branch for current publication status.
