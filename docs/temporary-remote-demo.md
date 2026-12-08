# Temporary remote UAT demo

This is a separate test deployment, not production hosting. The normal local API and public business schema are not tunneled.

- `backend/scripts/remoteDemo.js --isolated-remote-demo` creates a new `df_demo_...` schema, synthetic users/resources/requests, demo pricing, a static React build and a loopback-only API on port 3201. It never copies real driver phones or customer records.
- The two usernames authorized by the user are shared demo identities. No mailbox ownership is claimed or email verification requested. Each username has a distinct random password and can select all seven roles after password authentication. Driver remains a placeholder.
- The temporary HTTPS tunnel forwards only to port 3201. The application enforces password login, rate limits, HttpOnly/SameSite session cookies, CSRF checks, bearer authorization, role permissions and a fixed demo expiry. Passwords and session tokens are excluded from Git and from access URLs.
- PostgreSQL stays private. Normal backend/development servers on 3001/5173 are not exposed. Do not point this tunnel at Vite, the real API, database, or the deterministic browser-test fixture.
- Fresh demos expire after 48 hours by default. Resuming uses the saved operator-approved expiry; the current UAT was extended to 31 October 2026, 23:59 Malaysia time. Web sessions last at most eight hours and API tokens two hours. Switching role revokes the previous role token. Signing out revokes that session's issued tokens. Global expiry disables the app even if the tunnel remains running.

## Operator files and controls

The Git-ignored `database/private-imports/remote-demo/` folder holds the private passwords, individual reviewer login files, PID files and tunnel logs. Share only the login file intended for the reviewer. The current public URL is stored in `public-url.txt`; it changes whenever a new Quick Tunnel starts.

The demo server and tunnel run as hidden processes. The computer, Internet connection and PostgreSQL must remain available. Sleep/restart or stopping the tunnel makes the URL unavailable. Quick Tunnels have no uptime guarantee. No automatic restart or permanent hosting is configured.

Resume the same schema/passwords before expiry, from backend:

```powershell
node scripts/remoteDemo.js --isolated-remote-demo --resume
```

Only run this if no demo server is already listening on 3201. Resuming invalidates previous demo API tokens. Starting a fresh demo without `--resume` creates new passwords and a new isolated schema.

Stop remote access and revoke the demo tokens from the repository root:

```powershell
.\backend\scripts\stopRemoteDemo.ps1
```

The stop script verifies process identity before stopping only this demo. It preserves test records and normal servers.

## Verification

The dedicated `backend/test/demo.test.js` covers schema isolation, denied credentials, same-origin/CSRF checks, every role's trusted identity and configuration permissions, token invalidation and expiry. Frontend tests, lint and build also pass. The public HTTPS password sign-in and Sales/Management role switching were browser-verified on 21 October 2026 Malaysia time. This does not establish Glocomp production SSO or deployment approval.
