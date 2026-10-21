# Management reporting

Integrated selectively from Brandon's supplied implementation. Existing portal,
approval and scheduling services remain in place. No delivery priority list or
risk assistant is included.

## Use

Sign in as Management or Admin, open **Management reports**, choose a period
and select **Load report**. Presets cover today, the last seven days and month
to date. **Generate AI insights** requests up to three review topics; if AI is
disabled or unavailable, a clearly labelled standard summary is returned.
Users can mark a generated summary Useful or Needs work. All other roles are
denied at the API, even if they call it outside the UI.

Reports use the current state of requests whose requested delivery dates fall
in the inclusive range (1–366 days). This is not a historical month-end snapshot.
Cancelled schedule history and shared-trip joins must not duplicate requests.
Eligible requests are PENDING or APPROVED. Completion uses recorded COMPLETED
schedules; it is not an on-time delivery rate. Outstanding includes future work.
Past requested date is a follow-up flag, not proof of lateness. Costs are known
estimates, not actual spending; missing estimates remain visible.

## Database

New additive migration: `015_management_insights.sql`. Driver photo work has
been allocated 014 in the current handoff; 006 and 013 are not reused. Confirm
the teammate's latest migration list before merging branches.

From `backend`, run `npm.cmd run migrate`. Never edit applied migrations.
The migration adds only `ai_insight_runs` with actor, period, snapshot hash,
model/source/fallback, latency, evidence IDs and feedback. It stores no passwords,
raw model output, customer text or prompts. Follow the normal backup process
before applying to a shared business database.

## AI configuration

Default: `AI_ENABLED=false`. Reporting and standard summaries work without a
model, GPU or external subscription. No real-model benchmark is implied.

To connect an approved internal, OpenAI-compatible inference service, configure
the backend process using `.env.example`: `AI_ENABLED`, `AI_BASE_URL` (including
the provider's `/v1` prefix), `AI_MODEL`, `AI_ALLOWED_HOSTS`, optional `AI_API_KEY`,
`AI_TIMEOUT_MS`, `AI_MAX_CONCURRENCY` and `AI_CACHE_TTL_SECONDS`. Restart the
backend after changing configuration. Keys remain server-side. Non-loopback
services require HTTPS and an explicit hostname allowlist. Do not expose the
model service to the Internet. The chosen service must support the JSON
chat-completions contract; test the actual model before client acceptance.

Only dates, aggregate figures, definitions and approved topic candidates go to
the model. The model selects metric/action IDs; the server validates them and
renders the figures and wording itself. AI cannot execute SQL or change a
delivery, approval, resource or schedule. Malformed output, timeout, busy service
and missing audit storage use the standard summary. A fallback is never labelled
as a successful AI result. Generation has bounded concurrency, per-user throttling
and a short cache scoped to actor, role and report snapshot. The UI allows 45
seconds for generation, above the configurable provider timeout (at most 30s).

## API

All routes require active Management/Admin bearer authorization:

- `GET /api/reports/management?from=YYYY-MM-DD&to=YYYY-MM-DD`: report and standard
  summary; never calls the model.
- `POST /api/reports/management/insights`: body `{ "from": "YYYY-MM-DD", "to":
  "YYYY-MM-DD" }`; reloads trusted figures, generates topics and saves audit.
- `POST /api/reports/management/insights/:runId/feedback`: body `{ "rating":
  "useful" }` or `needs_work`. Only the generating user can rate that run.

The browser cannot supply facts, prompts, model IDs, provider URLs or roles.
Changing date filters clears the previous report. A late response cannot replace
the results for a newer period or a closed page.

## Verification and UAT

From `backend`: `npm.cmd test`, `npm.cmd run test:ai:db`, and
`npm.cmd run test:integration`. Database tests create isolated schemas and retain
them for inspection. The model protocol test uses a controlled HTTP fixture;
it proves adapter behaviour, not real-model usefulness, speed or GPU sizing.
From `frontend`: `npm.cmd test`, `npm.cmd run lint`, `npm.cmd run build`.

UAT:

1. Management/Admin can open the report; Sales, Procurement, Product, Logistics
   and Driver cannot access its APIs.
2. Use a period containing known requests and compare counts and estimates.
3. Confirm cancelled schedule history and shared trips count requests once.
4. Choose an empty period; totals are zero and unavailable rates stay unavailable.
5. Generate without a configured model; confirm **Standard summary**, the reason
   and unchanged operational records. Save usefulness feedback.
6. Change dates; the old report and feedback clear. Load the new period.
7. With Brandon's approved model connected, verify **AI-assisted insights**,
   evidence links, audit and fallback with the service unavailable. Real-model
   quality/latency evaluation remains a separate acceptance step.

The temporary remote demo uses an isolated synthetic schema. Its migration must
be applied to that schema as well as the normal local database before restarting
the demo. Preserve its expiry, passwords and public URL when resuming it.
