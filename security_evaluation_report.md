# DeliverFlow MVP — Security Evaluation & Remediation Report

## 1. Executive Summary

A full-codebase security audit was conducted across the **DeliverFlow MVP** repository (`backend/`, `frontend/`, `shared/`, `database/migrations/`, and operational scripts), covering authentication, authorization, transactional concurrency, input and file-upload parsers, capability links, third-party dependencies, operational tooling, and PII handling.

The codebase already exhibits strong baseline security engineering (parameterized SQL throughout all 38 service modules, SHA-256 hashed tokens and session cookies, strict mass-assignment rejection via [`bodyObject`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/validation.js#L11-L14), immutable append-only `audit_logs` enforced by database triggers, advisory transaction locks, and deterministic non-generative AI output rendering).

Ten defensive security findings and hardening gaps (1 High, 5 Medium, 4 Low/Defense-in-Depth) were identified, remediated without breaking any existing business or test contracts, covered by automated regression tests in [`security.test.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/test/security.test.js), and pushed to GitHub on branch `security/harden-deliverflow` (commit `4249d10`).

---

## 2. Existing Security Architecture Strengths Observed

| Domain | Observed Control | Key Locations |
| :--- | :--- | :--- |
| **SQL Injection Prevention** | Every SQL query across all 38 backend services uses `pg` positional parameters (`$1`, `$2`, `ANY($1::int[])`). Dynamic identifiers in [`configuration.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/configuration.js) and [`deliveryRecordList.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/deliveryRecordList.js) come exclusively from hardcoded server-side maps. | `backend/src/services/*.js` |
| **Credential & Session Storage** | Staff 256-bit bearer tokens, POD capability secrets, driver login links, and driver PWA sessions (`df_driver`) are stored strictly as SHA-256 digests via [`hashToken`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/auth.js#L4). Driver cookies enforce `HttpOnly`, `SameSite=Lax`, and `/api/driver-app` path scoping. | [`auth.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/auth.js), [`driverSession.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/middleware/driverSession.js) |
| **Mass-Assignment & Prototype Safety** | Strict property allowlisting in [`bodyObject`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/validation.js#L11-L14) rejects unknown or server-controlled fields; [`rules.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/rules.js) evaluates a typed AST allowlist using `Object.hasOwn` without dynamic code evaluation. | [`validation.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/validation.js), [`rules.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/rules.js) |
| **Audit Trail Integrity** | PostgreSQL trigger `prevent_audit_mutation()` in [`005_secure_backend_mvp.sql`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/database/migrations/005_secure_backend_mvp.sql) blocks `UPDATE` and `DELETE` on `audit_logs`, and migration integrity is verified via SHA-256 checksums. | [`005_secure_backend_mvp.sql`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/database/migrations/005_secure_backend_mvp.sql), [`migrate.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/scripts/migrate.js) |
| **AI Prompt-Injection & SSRF Controls** | [`managementInsights.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/managementInsights.js) sends only aggregate numeric metrics to the model, validates returned topic IDs against [`validateSelection`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/managementInsights.js#L46-L57), renders prose server-side, enforces `redirect: 'error'` and a 64 KB response cap, and restricts hosts via `AI_ALLOWED_HOSTS`. | [`managementInsights.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/managementInsights.js) |
| **XSS-Safe UI Rendering** | React JSX escaping is used throughout `frontend/src/*.jsx` with zero `dangerouslySetInnerHTML`; [`driver.html`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/public/driver.html) and [`podForm.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/shared/podForm.js) build DOM nodes exclusively with `document.createElement` and `textContent`. | `frontend/src/*.jsx`, [`driver.html`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/public/driver.html), [`podForm.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/shared/podForm.js) |

---

## 3. Security Findings & Remediations

### Finding 1 (High): Hardcoded Real Employee PII & Missing Operational Safeguards in Driver Seed Script
- **Location**: [`seedDrivers.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/scripts/seedDrivers.js#L16-L95)
- **Root Cause & Impact**: `backend/scripts/seedDrivers.js` contained hardcoded real employee full names, corporate `@glocomp.net` email addresses, and personal Malaysian mobile phone numbers for 8 individuals—directly contradicting [`README.md`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/README.md) and [`glocomp-business-details.md`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/docs/glocomp-business-details.md). Additionally, the script lacked local-only execution guards, could overwrite non-`DRIVER` roles or reactivate deactivated drivers matching an email, did not revoke active driver sessions when changing phone numbers, and bypassed `audit_logs`.
- **Remediation**:
  - Removed all hardcoded personal data and replaced local test defaults with synthetic `.invalid` records (`--synthetic`) or external git-ignored JSON input (`--file=<path>`).
  - Enforced `--confirm-local-uat`, `NODE_ENV !== 'production'`, and local `DB_HOST` (`127.0.0.1`, `localhost`, `::1`) assertions.
  - Wrapped seeding in a `CONFIG_LOCK` + `SCHEDULING_LOCK` transaction, validated inputs with [`text`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/validation.js#L15-L19) and [`driverPhone`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/validation.js#L24-L31), refused to overwrite non-`DRIVER` accounts or silently reactivate disabled accounts, called [`revokeDriverAccess`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/driverLogin.js) on phone updates, and wrote immutable `audit_logs` records.

> [!IMPORTANT]
> Because prior git history (commit `d78ac88`) recorded the previous version of `backend/scripts/seedDrivers.js`, consider rewriting git history with `git filter-repo` (followed by a force-push coordination window) if this repository will be shared externally, and rotate any active UAT driver sessions tied to those phone numbers.

---

### Finding 2 (Medium): Pre-Auth 50 MB Memory Buffering on Public POD Upload Endpoints
- **Location**: [`podRoutes.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/podRoutes.js#L37-L48)
- **Root Cause & Impact**: Both `POST /api/pod/:secret/photos` and `POST /api/pod/:secret/videos` mounted `express.raw({ type: () => true, limit: VIDEO_LIMIT_BYTES })` (50 MB) **before** validating `:secret` against `pod_links`. Unauthenticated clients could stream 50 MB payloads to arbitrary `/api/pod/<invalid>/photos` URLs, forcing the Node.js process to allocate 50 MB buffers per concurrent request before rejecting the invalid secret (heap exhaustion DoS). `/photos` also buffered up to 50 MB despite enforcing a 10 MB photo cap later.
- **Remediation**:
  - Added [`requireValidLink`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/podRoutes.js#L37-L44) middleware ahead of `express.raw()` to verify `resolveLink(db, req.params.secret)` before reading the request stream, setting `Connection: close` when an invalid unauthenticated upload includes a body.
  - Scoped `POST /:secret/photos` body parsing strictly to [`PHOTO_LIMIT_BYTES`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/podUploads.js#L9) (10 MB).
  - Added strict `Content-Security-Policy`, `Referrer-Policy: no-referrer`, and `X-Content-Type-Options: nosniff` headers on `GET /pod/*`.

---

### Finding 3 (Medium): Missing Global Failed-Authentication Rate Limiting & Defense-in-Depth HTTP Headers
- **Location**: [`rateLimit.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/middleware/rateLimit.js#L3-L49), [`server.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/server.js#L13-L31)
- **Root Cause & Impact**: Unlike `/demo/login`, the main application (`server.js`) had no per-IP throttling against rapid failed bearer token (`401`) or capability-link (`404`/`410` on `/pod/*`, `/api/pod/*`, `/api/driver-login/*`) probes, and lacked baseline browser isolation headers across main API/PWA responses.
- **Remediation**:
  - Implemented [`createAuthFailureLimiter`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/middleware/rateLimit.js#L3-L49) with bounded memory (`MAX_TRACKED_KEYS = 2048` and TTL pruning) returning HTTP `429` with `Retry-After` once an IP exceeds `AUTH_FAILURE_LIMIT_PER_MINUTE` (default `120`/minute).
  - Added global `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `Permissions-Policy: camera=(self), geolocation=(self), microphone=()`, and conditional `Strict-Transport-Security` in [`createApp`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/server.js#L12-L31).

---

### Finding 4 (Medium): Transactional RBAC TOCTOU Window After User Deactivation or Role Demotion
- **Location**: [`auth.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/auth.js#L23-L28) and 13 transactional service modules in `backend/src/services/*.js`
- **Root Cause & Impact**: [`authenticate`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/auth.js#L5-L18) checked `app_users.is_active` and `role` prior to entering service transactions that wait on PostgreSQL advisory locks (`CONFIG_LOCK`, `SCHEDULING_LOCK`) or row locks. If an administrator deactivated an account or changed its role while an in-flight request waited on a lock, the transaction would still commit with stale privileges. Several internal service methods also relied solely on callers having checked `allow(...)` at the route layer.
- **Remediation**:
  - Added [`authorizeActor`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/auth.js#L23-L28) to re-query `SELECT id, full_name, email, role, is_active FROM app_users WHERE id=$1 FOR SHARE` inside active database transactions and enforced it across [`deliveries.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/deliveries.js), [`configuration.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/configuration.js), [`businessDetails.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/businessDetails.js), [`scheduleChanges.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/scheduleChanges.js), [`priorityReview.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/priorityReview.js), [`driverLogin.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/driverLogin.js), [`allocations.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/allocations.js), [`batches.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/batches.js), [`trips.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/trips.js), [`podSubmission.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/podSubmission.js), [`outsourcingQuotes.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/outsourcingQuotes.js), and [`projectFleetCosts.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/projectFleetCosts.js).

---

### Finding 5 (Medium): XLSX Pre-Parser Bypass Vectors & Sparse High-Row Allocation DoS
- **Location**: [`requestImportFile.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/requestImportFile.js#L18-L58)
- **Root Cause & Impact**: [`inspectZip`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/requestImportFile.js#L18-L58) inspects uploaded `.xlsx` archives before passing them to `exceljs@4.4.0`, but previously:
  1. Only scanned entries matching case-sensitive `.endsWith('.xml')`, missing `.rels` files (which could contain `<!DOCTYPE` or `TargetMode="External"` external relationships) and uppercase `.XML` entries.
  2. Decoded XML via `.toString('utf8')` without rejecting UTF-16 BOMs or NUL bytes, which could evade regex checks for `<!DOCTYPE`/`<!ENTITY` and row limits while still being parsed by downstream XML readers.
  3. Validated `r="..."` only on `<row>` elements, allowing a tiny worksheet containing `<row><c r="A1048576"><v>1</v></c></row>` (or hundreds of unnumbered `<row>` elements) to cause large sparse row-array allocations inside `exceljs` before `sheet.rowCount` was checked.
  4. Allowed leading `/` or ASCII control characters in ZIP entry names.
- **Remediation**:
  - Updated [`inspectZip`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/requestImportFile.js#L29-L54) to reject leading `/` and ASCII control characters in entry names, inspect both `.xml` and `.rels` case-insensitively, reject NUL bytes and UTF-16 BOMs (`422 'Unsupported XML encoding'`), block `TargetMode="External"` in `.rels`, cap total `<row\b` tags to `IMPORT_LIMIT + 1` (`201`), and enforce cell coordinates (`A..T`, rows `1..201`) on all `<c r="...">` tags.

---

### Finding 6 (Medium): JSON Body ID Type-Coercion (`String(value)`) Across Validation & Allocation Services
- **Location**: [`validation.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/validation.js#L7-L10), [`allocations.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/allocations.js), [`batches.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/batches.js), [`outsourcingQuotes.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/outsourcingQuotes.js), [`projectFleetCosts.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/projectFleetCosts.js)
- **Root Cause & Impact**: Several body validators called `id(String(body.vehicle_id))` or `id(String(body.provider_id))`. In JavaScript, `String([1]) === '1'` (silently accepting single-element JSON arrays as scalar IDs), while `String({ toString: null })` throws an unhandled `TypeError` (HTTP `500` instead of `400`).
- **Remediation**:
  - Added [`scalarId`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/validation.js#L7-L10) accepting exclusively `string` or safe positive integer `number` values matching `/^[1-9]\d{0,17}$/`, and replaced all `id(String(...))` body validations across the codebase.

---

### Finding 7 (Low): Loose MP4 `ftyp` Magic-Byte Check, Storage Key Allowlist, and Inline Media Sandboxing
- **Location**: [`podUploads.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/podUploads.js#L18-L24), [`podStorage.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/podStorage.js#L15-L23), [`routes.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/routes.js), [`carrierPodRoutes.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/carrierPodRoutes.js), [`driverAppRoutes.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/driverAppRoutes.js)
- **Root Cause & Impact**: `isMp4Family` previously checked only bytes `4..7 === 'ftyp'` without checking the big-endian box size at bytes `0..3` or printable ASCII major-brand bytes `8..11`, allowing polyglot payloads starting with 4 bytes of HTML/SVG (`<svgftyp...` or `<!--ftyp...`) to pass as `video/mp4`. Inline POD media responses also lacked an explicit `Content-Security-Policy: sandbox` header.
- **Remediation**:
  - Tightened [`detectMedia`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/podUploads.js#L18-L31) (`isMp4Family`) to require `bytes.length >= 16`, a valid `ftyp` box size (`1` or `12..4096`, preventing ASCII `<` at byte 0), and printable ASCII major-brand characters (`0x20..0x7e`).
  - Added strict storage key regex validation (`/^[a-z0-9/_-]+(?:\.[a-z0-9]+)?$/i`) in [`podStorage.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/podStorage.js#L15-L23) prior to `path.resolve`.
  - Added `Content-Security-Policy: sandbox; default-src 'none'`, `X-Content-Type-Options: nosniff`, and `Cross-Origin-Resource-Policy: same-origin` on all inline POD media download endpoints.

---

### Finding 8 (Low): `/demo/login` Non-String Password Type Error & Unbounded IP Map Growth
- **Location**: [`demoAccess.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/demoAccess.js#L13-L66)
- **Root Cause & Impact**: Passing a non-string `key` (such as an object or array) to `POST /demo/login` caused `createHash('sha256').update(String(value))` to coerce arrays or throw `TypeError` before the IP failure counter was updated, and `failures` Map entries were never pruned on expiry.
- **Remediation**:
  - Restricted `key` strictly to non-empty strings (`<= 256` chars), made `digest()` type-safe, bounded `failures` to `<= 2048` entries with expiry pruning, and restricted [`sameOrigin`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/demoAccess.js#L37-L47) to `http:`/`https:` origins without userinfo.

---

### Finding 9 (Low): AI Configuration Header/Path Hardening & Private Backup/Credential File Permissions
- **Location**: [`managementInsights.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/managementInsights.js#L59-L82), [`remoteDemo.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/scripts/remoteDemo.js), [`backup.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/scripts/backup.js)
- **Root Cause & Impact**: [`aiConfig`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/managementInsights.js#L59-L82) did not reject control/CRLF characters in `AI_API_KEY` or `AI_MODEL` or `..` path traversal segments in `AI_BASE_URL`, and `AI_ALLOWED_HOSTS` comparison was case-sensitive. Operational scripts [`remoteDemo.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/scripts/remoteDemo.js) and [`backup.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/scripts/backup.js) wrote demo passwords and SQL database dumps using default process umask permissions instead of owner-only permissions.
- **Remediation**:
  - Rejected control/CRLF characters (`[\x00-\x1f\x7f]`) and oversized keys in [`aiConfig`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/managementInsights.js#L62-L72), blocked `..` traversal in `AI_BASE_URL`, and normalized `AI_ALLOWED_HOSTS` case-insensitively.
  - Applied `mode: 0o700` on private credential/backup directories and `mode: 0o600` (plus `chmod`) on generated credential files and database dump files.

---

### Finding 10 (Low): Frontend External Anchor Protocol Check & Driver PWA Parameter Encoding
- **Location**: [`AllocationPanel.jsx`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/frontend/src/AllocationPanel.jsx#L133-L135), [`driver.html`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/public/driver.html)
- **Root Cause & Impact**: [`AllocationPanel.jsx`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/frontend/src/AllocationPanel.jsx#L133-L135) rendered `<a href={preview.url}>` directly from API state without an explicit `http(s)://` scheme check, and [`driver.html`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/public/driver.html) interpolated `tab` and `schedule_id` into `/api/driver-app/...` URLs without `encodeURIComponent`.
- **Remediation**:
  - Verified `/^https?:\/\//i.test(preview.url)` before rendering the external preview link in [`AllocationPanel.jsx`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/frontend/src/AllocationPanel.jsx#L133-L135) and wrapped `tab` and `schedule_id` with `encodeURIComponent(...)` in [`driver.html`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/public/driver.html).

---

## 4. Dependency & Supply-Chain Evaluation

Static inspection of [`backend/package-lock.json`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/package-lock.json) and [`frontend/package-lock.json`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/frontend/package-lock.json) confirmed a minimal, modern dependency footprint:
- **Backend**: `express@5.2.1`, `pg@8.23.1`, `dotenv@18.0.7`, `pdfkit@0.20.2`, and `exceljs@4.4.0` (with `uuid` overridden to `11.1.1`). Untrusted `.xlsx` imports reaching `exceljs` are shielded by the hardened in-memory [`inspectZip`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/src/services/requestImportFile.js#L18-L58) pre-validator (2 MB file limit, 8 MB total uncompressed limit, no encryption, no VBA/external links, UTF-8-only XML without `DOCTYPE`/`ENTITY` or external `.rels`, single worksheet, 20 columns, 200 data rows).
- **Frontend**: `react@19.2.4`, `react-dom@19.2.4`, `vite@8.0.1`, `@vitejs/plugin-react@6.0.1` (zero third-party runtime UI libraries).

---

## 5. Verification Summary

- **JavaScript Syntax Verification**: `node --check` passed across all modules in `backend/` and `shared/`.
- **Backend Unit & Security Regression Suite**: **39 / 39 passing** ([`unit.test.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/test/unit.test.js), [`insights.test.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/test/insights.test.js), and [`security.test.js`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/backend/test/security.test.js)).
- **Frontend & Shared POD Suite**: **38 / 38 passing** ([`frontend.test.mjs`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/frontend/test/frontend.test.mjs) and [`podForm.test.mjs`](file:///home/antigravity/LeowBrandon/DeliverFlow-MVP-for-Glocomp-Systems-M-Sdn-Bhd/frontend/test/podForm.test.mjs)).
- **Repository PII Scan**: Confirmed zero occurrences of `@glocomp.net` or employee personal phone numbers anywhere in the tracked working tree.
