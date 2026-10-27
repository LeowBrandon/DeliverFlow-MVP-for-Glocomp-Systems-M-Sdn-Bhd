# Integrated AI models and Colab hosting

The three model profiles are part of DeliverFlow's existing Management reports screen and authenticated backend. Model selection, comparison, evidence validation, audit records and feedback use the same app and database as delivery operations. Ollama is the backend inference process; users access the models through DeliverFlow.

This implementation starts from GitHub `codex/glocomp-business-data` at `4a7be5361adb57f5a231cb6ecab6d5ed99d0431f`, which includes the newer portal, driver/POD, allocation, notification and batch features. At review time, GitHub's default `main` still contained the earlier health-check frontend. No old uploaded app ZIP is substituted for this repository.

## Run the app on Colab

1. Download `colab/DeliverFlow.ipynb` from this branch, or use the identical notebook supplied with the implementation.
2. Upload it to Google Colab, select **Runtime → Change runtime type → T4 GPU**, and select **Run all**. Stop the model process from an older notebook first if reusing the same runtime.
3. Wait for **Open DeliverFlow**. In the notebook's workspace sign-in box, choose **ADMIN** or **MANAGEMENT**, copy the access token, open the app and sign in.
4. Open **Management reports → Load report**. Choose a model and select **Generate AI insights**, or select **Compare all three**.

All source, dependencies, database files, POD media and weights run on Colab. Your laptop only needs a browser. All three downloads remain available on disk; one model uses GPU inference at a time. Qwen3 8B is the default. A full representative generation warms the selected model before its normal application request. Switching models can take a few minutes; background jobs and loading messages keep the browser requests short.

The app remains running after the notebook finishes. Access lasts while the Colab runtime is active; a free runtime is temporary hosting. Colab workspace tokens now expire after **seven days (168 hours)** by default and are revoked on clean stop/restart or renewal. The sign-in box shows their exact expiry in Malaysia time. Restarting the app in the same runtime retains its database and model files. This does not change the ordinary operator CLI's eight-hour default or keep a Colab runtime alive.

### App address returns HTTP 404

The Colab proxy address belongs to a running runtime and its Google-account session; an app token does not reserve that address. A saved browser URL alone cannot restart the runtime or application. A 404 before the sign-in screen does not establish that the app token expired.

The uploaded 27 October notebook showed that all model downloads completed, the app process remained running, and both local checks passed while browser access still failed. Local readiness alone therefore cannot verify the Colab proxy. The Colab launcher now binds the web app on `0.0.0.0` so ingress can reach the runtime interface; the ordinary backend listener and loopback Ollama binding are unchanged.

The updated launcher checks the backend and built webpage, obtains an uncached Colab URL, and loads a nonce-matched browser handshake through that URL. Only a successful browser handshake produces **Open verified DeliverFlow link**. This check validates browser reachability separately from local app health; it does not establish GPU performance or business usefulness.

For an existing running notebook, upload/run the supplied `DeliverFlow_Repair_Colab_Link.py` in one new code cell. It restores the exact updated repository revision separately, rebuilds that app, restarts only the web application and keeps the existing database/POD files and downloaded models. It issues fresh seven-day tokens and runs the browser check. Do not use **Run all** merely to repair this link.

```python
from google.colab import files
uploaded = files.upload()  # Select DeliverFlow_Repair_Colab_Link.py only.
if set(uploaded) != {'DeliverFlow_Repair_Colab_Link.py'}:
    raise RuntimeError('Select only DeliverFlow_Repair_Colab_Link.py')
exec(compile(uploaded['DeliverFlow_Repair_Colab_Link.py'], 'DeliverFlow_Repair_Colab_Link.py', 'exec'), globals())
```

If Colab browser access still fails, the notebook offers **Enable temporary public app link**. This is off until the operator clicks the button. It uses the checksum-pinned official Cloudflare tunnel binary (`2026.10.4`) to forward only the authenticated DeliverFlow web app. Anyone with the temporary URL can reach sign-in; report and management APIs still require valid role-scoped tokens. Use only data approved for that route. Ollama's port `11434` is explicitly prohibited by the tunnel helper. No external inference provider is configured.

The alternate URL is checked in the browser before use. The app is then restarted with the alternate URL as `PUBLIC_BASE_URL`, keeping newly generated POD links on the same app origin; copy the new token from the sign-in box. A temporary link is not permanent hosting and can be blocked by a corporate network too. Stop it with `control.stop_process(TUNNEL_PROCESS)`; the full updated notebook's cleanup cell also stops it. If a link cannot be issued, inspect `app-tunnel.log` in Colab.

If the runtime and files were deleted, use the full notebook and restore a saved workspace backup. An old URL or token cannot recover unsaved data from a deleted runtime. A stable company URL still requires approved stable hosting.

### Expired token or longer review window

In the updated notebook, set `RENEW_ACCESS = True` in **Renew workspace tokens without restarting** and run that cell. Copy a fresh token from the new sign-in box, sign out in DeliverFlow and sign in again. All previous workspace role tokens are revoked; other reviewers must also sign in with their fresh tokens. Complete any current operation before renewal. No application restart or model download is required.

The launcher accepts `TOKEN_HOURS` from 1 to 720 (30 days). To change it after startup, stop only the app with `control.stop_process(APP_PROCESS)`, change `TOKEN_HOURS`, then rerun **Start DeliverFlow and open the app**. Keep Ollama running; do not rerun model downloads. The backend setting is `DELIVERFLOW_COLAB_TOKEN_HOURS`. Existing expired tokens are never silently extended.

Only the notebook operator can renew credentials through a local process signal. There is no public renewal API, and an expired browser credential cannot issue another token. Expiry, current role/account checks and revocation remain enforced on every authenticated request. Corporate SSO/refresh sessions remain separate deployment work.

For an older eight-hour notebook, use the supplied `DeliverFlow_Upgrade_Access.py` recovery cell in that **existing notebook/runtime**. It stops only the app, restores the exact updated repository revision into a new source directory, installs/builds that app and reopens the existing workspace with fresh seven-day tokens. The workspace database, POD files and model downloads stay at the old runtime root. It does not modify the old source tree. Copy the new token from the replacement sign-in box. If the Colab runtime was deleted, recover from a workspace backup using the full updated notebook instead; expired credentials cannot restore a deleted runtime.

Download the recovery file, add a code cell to the original Colab notebook and run:

```python
from google.colab import files
uploaded = files.upload()  # Select DeliverFlow_Upgrade_Access.py only.
if set(uploaded) != {'DeliverFlow_Upgrade_Access.py'}:
    raise RuntimeError('Select only DeliverFlow_Upgrade_Access.py')
exec(compile(uploaded['DeliverFlow_Upgrade_Access.py'], 'DeliverFlow_Upgrade_Access.py', 'exec'), globals())
```

Run that same cell again for later renewal; once the app supports renewal with the seven-day lifetime, it rotates access without installing or restarting anything. Tokens are displayed only in the notebook's private sign-in box, not printed into application logs. Do not share the notebook output containing them.

Alternatively, after cleanly stopping an older app, set `EXISTING_RUNTIME_ROOT` in the updated notebook to its old `ROOT` path when reusing that same Colab runtime. The updated app source is restored separately. Leave it empty for a fresh runtime. A workspace backup is recommended before upgrading; do not open the same PGlite database in two processes.

## Source and private repository access

The notebook records an exact Git commit and a file checksum manifest. It first tries to download that GitHub revision. An existing Colab secret named `DELIVERFLOW_GITHUB_TOKEN` or `GITHUB_TOKEN` can supply read-only repository access if available. Do not enter tokens in chat or commit them.

If a private repository is unavailable to Colab, the notebook uses a bundled snapshot of that **same committed repository source**. The manifest validates every app file before extraction. There are no notebook-only source patches or model UI overlays. The launcher imports the repository's own `backend/scripts/colabServer.js`; the existing backend owns the AI endpoints.

To rebuild for another reviewed commit using only Git and Python:

```bash
python colab/build_notebook.py --commit HEAD --recovery-output /tmp/DeliverFlow_Upgrade_Access.py
```

Generated notebooks are excluded from the embedded source to prevent recursive bundles. A generated notebook can therefore pin the preceding app-code commit when the next commit adds only the notebook.

## Database, media and restoration

GitHub contains code and migrations, not your live database. A first Colab launch creates a private workspace with labelled sample records and role accounts. It does not connect to or copy production records. The existing non-Colab server continues using its configured PostgreSQL database.

Colab uses the repository's pinned PGlite dependency and applies all current SQL migrations with checksum verification. The launcher implements a serialized pool interface so transaction boundaries cannot interleave. Applied migrations are not edited or reset.

Before deleting a runtime, use the final notebook cell with `STOP_APP=True` and `SAVE_DATABASE_BACKUP=True`. This closes the app and database before saving the database and POD media. Model weights, runtime binaries and raw access-token files are excluded. Keep the backup private. In a fresh runtime, set `RESTORE_DATABASE=True` and upload that backup when prompted. Existing databases are not overwritten. Access tokens are issued afresh after restoration.

## Backend configuration outside Colab

The ordinary backend also exposes the same model controls. AI remains optional; reports and the standard summary work when it is disabled. Preserve existing `.env` and database settings.

```dotenv
AI_ENABLED=true
AI_BASE_URL=http://127.0.0.1:11434/v1
AI_ALLOWED_HOSTS=127.0.0.1,localhost,[::1]
AI_DEFAULT_MODEL=qwen3-8b
AI_GEMMA4_12B_MODEL=gemma4:12b
AI_QWEN3_4B_MODEL=qwen3:4b
AI_QWEN3_8B_MODEL=qwen3:8b
AI_REASONING_EFFORT=none
AI_TIMEOUT_MS=30000
AI_MAX_CONCURRENCY=1
AI_CACHE_TTL_SECONDS=300
```

For a generic approved OpenAI-compatible endpoint, use `AI_RUNTIME=openai` and `AI_RESPONSE_FORMAT=json_object` (or `json_schema` when supported). Non-loopback hosts require HTTPS and explicit `AI_ALLOWED_HOSTS` entries. Backend-only API keys and per-profile base URL, API key, served model and reasoning overrides remain supported.

The Colab launcher configures `AI_RUNTIME=ollama`, `AI_RESPONSE_FORMAT=json_schema` and `AI_LOAD_TIMEOUT_MS=240000`. Ollama mode controls an exclusive GPU inference runtime, unloading its prior model before loading another. It uses native preparation endpoints and the OpenAI-compatible endpoint for the actual app answer. Use this mode only with a runtime reserved for this app. Private endpoints and credentials are not returned in the model catalog.

Existing custom `AI_MODEL` aliases remain usable as **Existing configured model** when no explicit default overrides them; they are never silently relabelled as Gemma or Qwen. Fixed comparison always uses the three named profiles. Profile IDs such as `qwen3-8b` differ from served tags such as `qwen3:8b`.

## Requests and response handling

All report/model routes require a currently valid Management/Admin account:

| Endpoint under `/api/reports/management` | Purpose |
| --- | --- |
| `GET /models` | Three profiles and the default ID; no private endpoint or key |
| `GET /models/status` | Current loading/generation message |
| `POST /insights` | Direct single-model generation, retaining legacy clients |
| `POST /insights/compare` | Direct sequential comparison on one snapshot |
| `POST /insights/jobs` | Start a background single or comparison job; returns 202 |
| `GET /insights/jobs/:id` | Poll the requesting identity's job |
| `POST /insights/:runId/feedback` | Rate that user's individual model result |

The UI uses background jobs. A job body contains `from`, `to`, `mode` (`single` or `compare`), and `model_id` only for a single request. A single backend process admits one active job; no distributed queue is claimed. Jobs retain results in a bounded, actor-and-role-scoped memory store. API authorization is checked again when polling or giving feedback, including current roles and token revocation.

Comparisons calculate one current report snapshot, then call the three profiles sequentially. Each has its own audit run and feedback. Comparison bypasses successful result caches but keeps the existing ten-second per-user/model throttle. Wait before repeating the same model, especially immediately after individual generation. Empty reports skip inference.

Structured Ollama requests restrict the model to approved metric/action pairs. The original validator still rejects unknown IDs, duplicates, extra claims and truncated responses. All figures and factual wording come from backend data. A failed or busy model is labelled as a standard summary; past benchmark results are never used as live answers. Failed models do not suppress the other comparison results.

The new structured-response path has been checked with controlled inference responses, not re-benchmarked live on Colab in this implementation turn. Previous benchmark scores do not establish its live usefulness or production capacity. Source tests, database checks and browser verification are development evidence; human acceptance remains separate.

## Development checks

```bash
cd backend
npm ci
npm test
npm run test:models:db
npm run test:colab
# Against a dedicated PostgreSQL database:
npm run test:ai:db
npm run test:integration
cd ../frontend
npm ci
npm test
npm run lint
npm run build
cd ..
python -m unittest discover -s colab -p 'test_*.py' -v
```

`start:colab` uses the development PGlite dependency, so install development dependencies for that launcher. Ordinary production installs with `--omit=dev` do not import it. No new SQL migration is required for the model feature; the existing AI audit table is reused.
