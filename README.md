# deliverflow
DeliverFlow delivery planning and request management
# DeliverFlow

Delivery planning and request management for Glocomp.

## Current progress

- React frontend using Vite.
- Express backend with `GET /api/health`.
- Frontend-to-backend connection through the Vite development proxy.
- Connection failure and recovery handling.

Database integration and delivery request features are not implemented yet.

## Requirements

- Git
- Node.js 24 LTS with npm
- Access to this private repository

The setup has been tested on Windows using PowerShell.

## Get the code

```powershell
git clone https://github.com/LOITECKSHEN/deliverflow.git
cd deliverflow
git switch chore/project-setup
```

The working setup is currently on `chore/project-setup`, not `main`.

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

## Troubleshooting

- **Connection failed:** Check that the backend is running on port 3001.
- **PowerShell blocks npm.ps1:** Use `npm.cmd` as shown above.
- **Port already in use:** Check for an existing server before starting another instance.

## Ownership

DeliverFlow project code belongs to Glocomp. No open-source license is granted for the project’s own code. Third-party dependencies retain their respective licenses.