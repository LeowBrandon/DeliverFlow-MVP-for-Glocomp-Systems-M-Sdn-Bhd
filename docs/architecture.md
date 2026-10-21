# DeliverFlow production architecture proposal

Updated 14 October 2026 for Glocomp IT review. This is a deployment and identity design, not an already-deployed environment. The local backend is implemented; production SSO, TLS, infrastructure, backup jobs and load testing remain deployment work.

Implementation update, 21 October 2026: [Management reporting](management-reporting.md)
is now integrated into the local portal. The optional internal model service
still needs configuration and real-model evaluation. The diagrams describe
proposed production deployment; the temporary UAT tunnel is not that deployment.

Shareable diagram updated 14 October 2026: [PNG](diagrams/deliverflow-production-architecture.png), [editable SVG](diagrams/deliverflow-production-architecture.svg), and [Mermaid source](diagrams/deliverflow-production-architecture.mmd). The sizing and network/authentication arrangement remain proposals; the current local frontend uses Vite and expiring operator-issued tokens.

```mermaid
flowchart LR
  staff["Staff - corporate LAN or VPN"]
  driver["Driver mobile Internet - planned"]
  edge["Protected driver gateway - approved routes only - planned"]
  subgraph privateNetwork["Private corporate network"]
    subgraph applicationVm["Application VM - estimated 4 vCPU and 8 GB RAM"]
      web["Nginx OR IIS - React static build - HTTPS 443"]
      api["Express - loopback 127.0.0.1:3001 - server-side authorization"]
    end
    db[("PostgreSQL 18 - estimated VM 4 vCPU and 8 GB RAM")]
    files["Private POD storage - photos and signed documents - video if approved"]
    logs["Monitoring - planned"]
    backup["Encrypted DB and POD backups - separate failure domain - planned"]
  end
  identity["Entra ID OR Google Workspace - AD federation or sync if needed - pending IT"]
  whatsapp["WhatsApp Business API - account and provider pending IT"]
  capacity["Glocomp provides 1 TB - allocation and five-year capacity unvalidated"]
  staff -->|"HTTPS 443"| web
  driver -.->|"HTTPS 443 - restricted job token or session"| edge
  edge -.->|"Private HTTPS 443 - approved driver routes only"| web
  web -->|"Loopback 3001"| api
  api -->|"Private TLS 5432 - source allowlist"| db
  api -.->|"Private storage protocol confirmed by IT"| files
  staff -.->|"SSO redirect - HTTPS 443"| identity
  api -.->|"OIDC BFF exchange - HTTPS 443"| identity
  api -.->|"Job link - outbound HTTPS 443"| whatsapp
  api -.->|"Logs and metrics"| logs
  db -.->|"Database backups and WAL"| backup
  files -.->|"File backups"| backup
  capacity -.->|"Allocation pending"| db
  capacity -.->|"Allocation pending"| files
```

The dashed identity paths are planned. The current local MVP uses expiring opaque bearer tokens provisioned through a trusted operator CLI. Backend and database must have no public ingress. For off-site access, use a corporate VPN; if an Internet-facing web edge is required, expose only the reverse proxy over HTTPS, with WAF/rate limits and IT approval.

## Initial sizing for 50 concurrent staff

These are engineering starting estimates, not benchmarked capacity guarantees. Assumptions: mostly request forms, approvals and schedule queries; small JSON payloads and controlled, streamed POD uploads; no video transcoding, document processing, AI inference or route optimization. Upload limits and concurrency need agreement and testing. The app VM estimate increases from 2 vCPU / 4 GB to 4 vCPU / 8 GB for planning headroom; this is not benchmark evidence.

| Component | Suggested initial VM | Storage |
| --- | --- | --- |
| Reverse proxy + static React + one Node process | 4 vCPU, 8 GB RAM | OS / builds / logs allocation to confirm with IT |
| PostgreSQL | 4 vCPU, 8 GB RAM | Allocation to confirm with IT; separate backup destination; monitor growth and I/O |

Keep ten pooled DB connections per API process initially. Fifty users do not require fifty persistent SQL connections. Additional API processes multiply the pool budget; leave room for migration, monitoring and DBA connections. Configure PostgreSQL based on measured workload rather than raising `max_connections` to match users. See [PostgreSQL connection settings](https://www.postgresql.org/docs/18/runtime-config-connection.html).

Before accepting this sizing, run a representative 50-user, 15-minute mixed read/submit/approve/schedule test. Proposed acceptance targets: p95 API latency below 500 ms for ordinary calls, unexpected 5xx below 1%, no duplicate decisions or overlapping assignments, CPU sustained below 70%, and no connection-pool backlog. These targets have **not** been measured by the functional tests. Expand based on CPU, RAM, disk latency, query timing and pool wait time. Two VMs improve separation but do not provide high availability; each remains a single point of failure.

## Driver access, POD storage and notifications - proposed

These additions describe intended production integrations, not deployed or tested capability. Driver/POD implementation is coordinated with the teammate responsible for that module.

- Staff access the portal via LAN/VPN. External drivers use an IT-managed protected HTTPS gateway exposing only approved driver/POD routes. It forwards privately over HTTPS 443 to the app reverse proxy, then locally to Express on 3001. Express remains loopback-only. Restrict routes at both proxies and authorize each API operation. Existing IT edge infrastructure can be used; an extra VM is not assumed.
- Driver job credentials must be scoped, expiring and revocable. A forwarded link does not prove the holder is the assigned driver. Agree driver verification and repeat-upload behavior; a one-time token can bootstrap a bounded session. Driver credentials cannot grant staff roles.
- POD files reside in private IT-approved file/object storage; PostgreSQL holds metadata and references. Validate file content/type, sizes and quotas; stream uploads and agree malware scanning. Video support, limits and retention remain pending.
- Planned WhatsApp notifications use outbound HTTPS 443 to an approved provider, with manual link/PWA fallback. Account, templates and integration ownership remain pending. If callbacks are needed, use a separately restricted HTTPS route with signature verification. Email relay is optional and unconfirmed.
- Corporate SSO provider and AD federation/synchronization remain pending IT selection.

## One-terabyte storage and five-year retention

Glocomp offers **1 TB for an estimated five years of record keeping**. This is supplied capacity, not validated retention capacity. Confirm whether it includes database/index/WAL/temp space, POD files, OS disks and backups, and whether it is usable or raw capacity. Do not allocate the same capacity independently to multiple components.

Estimate attachments from deliveries/day x average total attachment bytes/delivery x operating days/year x five years; add database growth, operational space and free-space headroom. Example only: 100 deliveries/day x 5 MB x 365 days x 5 years is approximately 913 GB decimal before database and backups. Actual volume and measured file sizes are needed; video can substantially change this. Five-year record retention is separate from backup retention. Confirm separate backup capacity and ownership; test database and file restoration together.

## Proposed delivery workflow

Submit -> server policy validation and pricing -> approval snapshot -> sequential approvals as configured -> Logistics schedule/assignment with conflict checks -> proposed notification -> driver delivery/POD -> completion or recorded failure followed by Logistics review and a new schedule. Rejection retains approval history. Normal departures: 10:00 AM / 3:00 PM Malaysia time; Project/Event: flexible scheduling. Driver outcome states require agreement with the driver-module implementation.

[Editable workflow source](diagrams/deliverflow-delivery-workflow.mmd).

## Deployment structure

- Build `frontend/` with `npm.cmd ci` and `npm.cmd run build`; serve `frontend/dist` from Nginx/IIS. Never run the Vite development server in production.
- Deploy `backend/` as a non-admin OS service with Node 24, `NODE_ENV=production` and protected environment configuration. Keep the current loopback binding on port 3001; put proxy and backend on the same app VM.
- Run PostgreSQL on a private database VM. Bind only its required private interface, and allow TCP 5432 solely from the app VM and a controlled DBA path. Set `DB_SSL=true` and a CA file where needed; the code verifies database certificates.
- Use a separate schema owner/migration credential for releases. Give the runtime account only required SELECT/INSERT/UPDATE and identity sequence privileges. It does not need DDL or DELETE. In production, audit tables should deny UPDATE/DELETE to the runtime role. Current local `deliverflow_app` owns its objects and is broader than the recommended production role.
- Store secrets outside Git, restrict OS file permissions, rotate tokens/passwords, and restrict token-provisioning CLI access to trusted operators. No source files or credentials belong in the static build.
- Apply reviewed migrations during a maintenance window after backup. Use immutable release folders and switch the web/service target after smoke tests. Roll back application releases only when compatible with the new schema; use forward migrations for database fixes.

## Network ports and firewall

| Source → destination | Port | Rule |
| --- | --- | --- |
| Staff/VPN → reverse proxy | TCP 443 | Only application ingress; TLS certificate required |
| Reverse proxy → Express on same VM | TCP 3001, loopback | No LAN/Internet listener or firewall allowance |
| App VM → DB private IP | TCP 5432 | Exact source allowlist, TLS, SCRAM authentication |
| Driver Internet → gateway; gateway → app proxy | TCP 443 | Planned approved driver/POD routes only; private upstream |
| App VM → POD storage | IT-defined private protocol | Confirm protocol/port and least-privilege access |
| App VM → WhatsApp provider | TCP 443 outbound | Planned notifications; signed callbacks only if required |
| Browser/app → approved IdP | TCP 443 outbound | OIDC authorization, discovery, JWKS and token exchange |
| VMs → corporate DNS/time | UDP/TCP 53, UDP 123 as required | Corporate destinations only |
| IT VPN/bastion → VM management | TCP 22 Linux or 3389 Windows | IT allowlist; never general public access |
| VMs → backup/monitoring endpoints | Usually TCP 443 | Confirm actual agent/storage requirements with IT |

Optional HTTP 80 may redirect to 443 if IT needs it; otherwise keep it closed. Default-deny other ingress. Restrict DB `pg_hba.conf` by database, runtime user and app private address with `hostssl`/SCRAM. Do not use `trust`, broad CIDR allowlists or public database addresses.

## Active Directory / Google integration design

Use a backend-for-frontend (BFF) OIDC Authorization Code flow with PKCE. The backend starts login, stores one-time state/nonce/verifier server-side, validates the callback and exchanges the code using a supported provider library. Tokens stay server-side. Give the browser a random session ID in a Secure, HttpOnly, SameSite cookie; protect writes against CSRF. Validate signature, allowed algorithm, issuer, audience, expiration and nonce using discovery/JWKS with safe key rotation. Restrict redirect URIs to exact HTTPS application callbacks.

Add a future migration for identity mappings (`provider`, `issuer`, `subject`, `app_user_id`, unique provider/issuer/subject) and server-side session storage/expiry. Map an already approved identity to an active `app_users` record; application roles stay in the database. Do not infer Management/Admin from a client claim or email alone. Provision/link identities through an authorized admin process. Disable local operator-issued bearer authentication when production SSO is enabled; this switch is not implemented yet.

- **Microsoft / AD:** Prefer the company Entra tenant. If Glocomp only has on-premises AD, IT must provide federation (for example AD FS OIDC) or directory synchronization to Entra. Do not ask the application to collect AD passwords or expose LDAP publicly. Restrict the permitted tenant/issuer, and map stable tenant/object identity to the application user. See [Microsoft Authorization Code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow).
- **Google Workspace:** Register a confidential web application and approved callbacks. Verify stable `sub`, permitted issuer/audience, `email_verified`, and the `hd` claim when restricting access to an organizational Workspace domain. A matching email suffix alone is insufficient. See [Google OIDC](https://developers.google.com/identity/openid-connect/openid-connect) and [server-side token verification](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token).

## Operations and security work before go-live

Configure proxy request limits, login/API rate limits, HSTS after HTTPS validation, a suitable CSP, dependency scanning, service restart policy and central monitoring. Do not log Authorization headers, tokens, passwords or entire customer payloads. Monitor 5xx/latency, database availability, disk/WAL growth and backup age. The current `/api/health` is liveness; `/api/db-health` is development-only. Production readiness can be an internal monitor running `SELECT 1`, with no public diagnostic details.

Proposed backup targets for IT approval: nightly encrypted base backups plus WAL archiving for point-in-time recovery, 30-day retention, recovery point within 15 minutes and recovery within four hours. These are targets, not established capability; test restore to a separate database before go-live. Keep backup credentials separate and test access recovery if the app VM is unavailable.
