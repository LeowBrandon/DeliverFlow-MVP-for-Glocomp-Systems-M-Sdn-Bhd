# deliverflow
DeliverFlow delivery planning and request management

Run the GitHub portal with Gemma 4 12B, Qwen3 4B and Qwen3 8B on a Colab T4:
[integrated AI and Colab guide](docs/ai-colab.md). The feature is part of the
existing Management reports screen and backend. [Colab notebook](colab/DeliverFlow.ipynb).
# DeliverFlow

Delivery planning and request management for Glocomp.

## Current progress

- React frontend using Vite.
- Express backend with `GET /api/health`.
- Frontend-to-backend connection through the Vite development proxy.
- Connection failure and recovery handling.

Database integration and delivery request features are not implemented yet.

### Backend MVP update — 12 October 2026

The paragraph above describes the original scaffold. The local backend now includes PostgreSQL-backed authenticated request submission, approval snapshots and decisions, Management/Admin workflow/policy/pricing configuration and scheduling conflict checks. The React screen remains the original health-check interface; feature screens need API integration.

- [Setup, migration and private local access](docs/setup.md)
- [API contract and supported business rules](docs/api.md)
- [Production architecture, sizing, firewall and AD/Google design](docs/architecture.md)
- [Initial UAT scenarios](docs/uat.md)
- [Verification evidence](docs/verification.md)
- [Local pull request draft](docs/pull-request.md)

Start with the setup guide: existing migrations 001-004 must be baselined once before migration 005. Submission requires Management-configured pricing; no production rates are assumed. Production SSO/deployment, human UAT and 50-user load testing remain pending.

### React integration — 13 October 2026

Glocomp business details now include region/zone mappings, preferred transport providers, per-package-type rows and server-derived gross weight. Migration 013 and the private resource import process are documented in [business details and driver merge notes](docs/glocomp-business-details.md). Real driver contacts are not stored in the repository.

The local frontend now provides authenticated delivery forms, records/history, approval actions, planning/resource assignment and Management configuration screens connected to the existing API. It follows the supplied prototype's visual structure. See [frontend setup and scope](docs/frontend-integration.md) and [browser verification](docs/frontend-verification.md). Run `npm.cmd run dev` inside `frontend/` while the backend is running, then sign in with an operator-issued token. Production SSO and the driver's screens remain separate integrations.

## Requirements

- Git
- Node.js 24 LTS with npm
- Access to this private repository

The setup has been tested on Windows using PowerShell.

## Get the code

```powershell
git clone https://github.com/LOITECKSHEN/deliverflow.git
cd deliverflow
```

Clone the repository to start from the main branch.

## Start the backend

In a terminal at the repository root:

```powershell
cd backend
npm.cmd ci
npm.cmd run dev
```

Health endpoint: http://127.0.0.1:3001/api/health

Expected response:

```json
{"status":"ok","service":"DeliverFlow API"}
```

## Start the frontend

Open a second terminal at the repository root:

```powershell
cd frontend
npm.cmd ci
npm.cmd run dev
```

Open the local URL printed by Vite, usually http://localhost:5173.

Click **Check backend connection**. The page should display:

```text
DeliverFlow API: ok
```

Keep both terminals running. Press Ctrl+C in a terminal to stop its server.

## Frontend checks

Run inside `frontend`:

```powershell
npm.cmd run lint
npm.cmd run build
```

## Project structure

- `frontend/`: React interface and Vite configuration.
- `backend/`: Express API.
- `docs/`: Team documentation and API agreements.

Management/Admin reporting: see [management-reporting.md](docs/management-reporting.md)
for report definitions, AI configuration, API access and UAT. Reporting works
without a model; AI-assisted topic selection requires a separately configured
internal inference service.

## Troubleshooting

- **Connection failed:** Check that the backend is running on port 3001.
- **PowerShell blocks npm.ps1:** Use `npm.cmd` as shown above.
- **Port already in use:** Check for an existing server before starting another instance.

## Ownership

DeliverFlow project code belongs to Glocomp. No open-source license is granted for the project’s own code. Third-party dependencies retain their respective licenses.
