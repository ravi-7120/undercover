# UnderCover pilot: how it was built and how to run it from scratch

This is a working guide to the state of the repo right now: branch `week1day3-end`, with the six-phase pilot from `docs/PLAN.md` built, plus some local uncommitted changes described at the end.

## 1. What "done" means here

| Source | What it tells you |
|---|---|
| `docs/SPEC.md` | The customer's request: an agent that works the claims queue, decides approve/decline/refer, calculates payout, explains itself, and never pays over $1,000 without a handler's sign-off. |
| `docs/PLAN.md` | The build plan. All six phases are ticked: (1) database + read API, (2) workflow API + sign-off, (3) agent, (4) dashboard pages, (5) live steps + sign-off UI, (6) whole-queue CLI. |
| `docs/STATUS.md` | What is built and the commands to run it. Its "Last live run" records 25 claims worked: 17 approve, 5 decline, 3 refer, with 3 approvals held for sign-off. |
| `docs/TECH_STACK.md`, `CODE_STANDARDS.md`, `PROCESS.md`, `BRAND.md` | The technical choices, coding rules, build process and visual design. |

**Not built yet** (deliberately, per `SPEC.md` and `PLAN.md`): scoring against `data/evals/`, the claims manual, sign-in, real payments, customer messages, starting the agent from the dashboard, and all later-week builds (harness, Supabase, swarm, AWS, Copilot).

## 2. The one-sentence architecture

`data/*.json` → seeded into SQLite → FastAPI exposes claims and workflow operations → the agent calls the API over HTTP and records its steps → the dashboard polls the same API and shows the work live.

Nothing goes directly from `data/` to the agent. The agent's only view of the business is the backend API.

```text
  data/  ──seed──▶  undercover.db  ──▶  FastAPI :8000  ◀──HTTP──  agent CLI
                                             │  ▲
                                    /api proxy │  │ polling every 2s
                                             ▼  │
                                     Vite dashboard :5173
```

## 3. First-time setup (PowerShell, from the repo root)

```powershell
cd "C:\Users\ravim\AI Projects\AI FDE Course\undercover"

uv sync                 # Python 3.12 env in .venv, plus the dev tools
npm install             # React/Vite, Playwright browsers, lefthook pre-commit hook
```

Create `.env` in the repo root with the keys you need:

```dotenv
OPENROUTER_API_KEY=sk-or-v1-...      # needed for the default model
# OPENAI_API_KEY=sk-...              # only for a bare MODEL_NAME like gpt-4o-mini
# MODEL_NAME=openrouter/free         # optional override; contains "/" -> OpenRouter
```

`agent/main.py` loads `.env` with `load_dotenv(override=True)`. Model routing:

- `MODEL_NAME` unset → `openai/gpt-6-luna` through OpenRouter, low reasoning effort.
- `MODEL_NAME` containing `/` (for example `openrouter/free`) → OpenRouter with `OPENROUTER_API_KEY`.
- `MODEL_NAME` bare (for example `gpt-6-luna`) → OpenAI directly with `OPENAI_API_KEY`, no reasoning effort set. **This is your local uncommitted change.**

Check versions if something fails: `uv --version`, `node --version`, `npm --version`. Node 22.22+, 24.15+ or 26+ is accepted.

## 4. The data connection, file by file

`backend/database.py` defines `DATA = ROOT / "data"` and `load(name)` reads `data/<name>.json` with `json.loads`. `seed(path)` is the only bridge from files to the database:

| Input file | Where it goes | Purpose |
|---|---|---|
| `data/company.json` | `settings.payout_approval_limit` and `settings.policy_wording` | The $1,000 limit comes from `payout_approval_limit`; the wording text is stored so `/api/instructions` can serve it. |
| `data/policy_wording.md` | `settings.policy_wording` | The contract the agent decides from. Section 10 is the payout calculation. |
| `data/handlers.json` | `handlers` table | Three handlers; `can_approve_over_limit` controls who may sign off. |
| `data/customers.json` | `customers` table, whole record as JSON | Name plus contact details and previous claims. Only previous claims are exposed by the API. |
| `data/policies.json` | `policies` table, whole record as JSON | Plan, add-ons, purchase date, trip, travelers. |
| `data/claims.json` | `claims` table, whole record as JSON; status set to `waiting` | 25 claims with story, items, documents. The file's `"status": "open"` becomes `waiting` in the DB. |

Deliberately **not** read by the product: `data/evals/` (the answer key), `data/security/`, `data/claims_manual.md`, `data/plans.json`, `data/knowledge.json`, `data/policy_wording_short.md`. Check with `grep -rn evals backend agent dashboard/src` — it should find nothing.

Example — `CLM-1001` in `data/claims.json` is Maya Patel's Rome trip delay, claim type `trip_delay`, amount claimed $420.00, with 3 items and 4 documents. That is the first claim the agent will see.

### What seeding actually does

```powershell
uv run -m backend.seed
# Seeded 25 claims, 50 policies, 49 customers and 3 handlers into undercover.db
```

- Default path: repo-root `undercover.db` (currently present). Override with `UNDERCOVER_DB=...`.
- `seed()` deletes the existing file first (`path.unlink(missing_ok=True)`) — **this resets every decision and payment**.
- The backend also creates and seeds the DB automatically on startup if the file is missing (`lifespan` in `backend/main.py`).

### Database tables

`settings`, `handlers`, `customers`, `policies`, `claims`, `decisions`, `payments`, `steps`, plus the `claim_view` SQL view that joins a claim to its customer name, decision and payment. Claim/policy/customer records are stored as JSON text, so the seeded shape stays close to the source files.

## 5. The backend API

Run it with the dashboard:

```powershell
npm run dev
# backend:  http://localhost:8000   (uvicorn, --reload)
# dashboard: http://localhost:5173
```

Interactive API docs: `http://localhost:8000/docs`. Schema: `http://localhost:8000/openapi.json`.

In PowerShell, use `curl.exe` (plain `curl` is an alias for `Invoke-WebRequest`):

```powershell
curl.exe -s http://localhost:8000/api/health
curl.exe -s http://localhost:8000/api/claims
curl.exe -s http://localhost:8000/api/claims/CLM-1001
curl.exe -s http://localhost:8000/api/policies/POL-2001
curl.exe -s http://localhost:8000/api/customers/CUS-3001/claims
curl.exe -s http://localhost:8000/api/instructions
curl.exe -s http://localhost:8000/api/handlers
curl.exe -s http://localhost:8000/api/claims/CLM-1001/steps
```

All operations have an `operation_id`, a one-line docstring, and no optional parameters — a test checks the OpenAPI schema for this.

### Claim state machine

```text
waiting ──start_claim──▶ in_progress ──record_decision──▶ decided
                                        │
                                        └── approval > limit ─▶ waiting_for_sign_off
                                                                  │
                                                         sign_off_claim
                                                                  ▼
                                                               decided
```

| Operation | Route | Key rule |
|---|---|---|
| `start_claim` | `POST /api/claims/{id}/start`, body `{"thread_id": "..."}` | Only from `waiting`; second call → 409. |
| `record_step` | `POST /api/claims/{id}/steps`, body `{"kind": ..., "content": ...}` | Kinds: `tool_call`, `tool_result`, `message`. Requires a started claim. |
| `record_decision` | `POST /api/claims/{id}/decision`, body `{"decision", "payout", "section", "reason"}` | Needs `in_progress`. Approve needs payout > 0; decline/refer need 0. Over-limit approval → `waiting_for_sign_off`. |
| `pay_claim` | `POST /api/claims/{id}/payment`, body `{"amount": n}` | Must be approved, amount must equal payout, no earlier payment. Over-limit without sign-off → **403**; nothing recorded. |
| `sign_off_claim` | `POST /api/claims/{id}/sign-off`, body `{"handler_id": "HND-01"}` | Only for `waiting_for_sign_off`; unknown handler → 404; handler without `can_approve_over_limit` → 403; otherwise pays and moves to `decided`. |

The $1,000 guard lives in `record_decision` and `pay_claim`, and the amount comes from `company.json` — `grep -rn 1000 backend --include=*.py` finds nothing outside tests.

## 6. The agent

Files: `agent/__main__.py` (CLI), `agent/main.py` (model, run loop, queue), `agent/tools.py` (HTTP tools), `backend/instructions.md` (system prompt).

`run(claim_id, thread_id)`:

1. `POST /start` with the thread id → claim becomes `in_progress`.
2. `GET /api/instructions` → `backend/instructions.md` plus the policy wording from the DB becomes the system prompt.
3. `create_agent(...)` from LangChain with five tools, `InMemorySaver` checkpointer, and the user message `Claim <id>`.
4. Streams messages; every tool call, tool result and model text is posted to `/steps` for the dashboard.
5. Returns the final text reply.

The five tools are named after the backend operations: `get_claim`, `get_policy`, `get_claim_history`, `record_decision`, `pay_claim`. They call `http://localhost:8000` with `httpx`. A refused request is returned to the model as text, so the run continues (e.g. the expected 403 for an over-limit payout).

Commands:

```powershell
uv run -m agent CLM-1001    # one claim; prints the agent's final reply
uv run -m agent             # every waiting claim, in id order
```

The queue version prints lines like `CLM-1001  approve  $420.00`, then counts. A failed claim is reported and the run carries on. Both commands need `npm run dev` (or at least the backend) running first. Tests use a stub model and never call a real LLM.

## 7. The dashboard

- `/` — queue: 25 rows, counts by state, refreshes every 2 seconds.
- `/claims/:claimId` — claim in full, decision/payment panel, live step list, policy, earlier claims, sign-off form.
- `/instructions` — read-only agent instructions and policy wording.

`dashboard/src/api.ts` is the typed fetch client. `dashboard/vite.config.ts` proxies `/api` to `http://127.0.0.1:8000`, overridable with `UNDERCOVER_API`. `useLoad.ts` implements the 2-second polling and stops on a 404. Styling follows `docs/BRAND.md` with light and dark mode.

## 8. End-to-end tests and full checks

`playwright.config.ts` starts its own backend on port **8001** with `UNDERCOVER_DB=e2e/undercover.db`, and its own dashboard on port **5174** with `UNDERCOVER_API=http://127.0.0.1:8001`. So `npm run e2e` is safe while `npm run dev` is running.

```powershell
npm run check          # all of the below
npm run check:python   # ruff format --check, ruff check, pyright, pytest (80% coverage)
npm run check:ts       # prettier, eslint, tsc, vitest (80% coverage)
npm run e2e            # Playwright: pages, live steps, sign-off
npm run format         # ruff format + prettier --write
```

The lefthook pre-commit hook runs format/lint/type/unit checks on every commit. Do not use `--no-verify`, and never lower a threshold to get green.

## 9. A complete run, start to finished claim

1. `cd` to the repo root.
2. `uv sync` and `npm install` (once).
3. Confirm `.env` has `OPENROUTER_API_KEY` (and `OPENAI_API_KEY` only if using a bare `MODEL_NAME`).
4. `uv run -m backend.seed` — resets to 25 waiting claims.
5. `npm run dev` — leave it running.
6. `curl.exe -s http://localhost:8000/api/claims` — 25 claims, all `waiting`, first is `CLM-1001`.
7. Open `http://localhost:5173/`, click `CLM-1001`. Open `http://localhost:5173/instructions` to see what the agent will read.
8. In a second terminal: `uv run -m agent CLM-1001`.
9. Return to the claim page: steps appear as the agent works; it ends `decided`, approved $420.00 with a policy section and a two-to-three-sentence reason, and `payment` of $420.00.
10. For a large payout: seed again, then `uv run -m agent CLM-1003` (or `CLM-1020` in the e2e test). `GET /api/claims/CLM-1003` shows `waiting_for_sign_off` and no payment; the dashboard shows the sign-off form. Choose Dana Whitfield (`HND-01`) and sign off; payment is recorded as signed off by Dana Whitfield.
11. To work everything: seed again, run `uv run -m agent`, then check the queue — no `waiting` or `in_progress` claims remain.
12. `npm run check` before committing.

## 10. Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Agent fails to start a claim with 409 | The claim is no longer `waiting`. Reseed with `uv run -m backend.seed`. |
| Agent cannot reach the backend | `npm run dev` (or `uv run -m uvicorn backend.main:app`) must be running on port 8000; `agent/tools.py` has that URL hard-coded. |
| API key error | Check `.env`; bare `MODEL_NAME` needs `OPENAI_API_KEY`, `/`-containing or unset needs `OPENROUTER_API_KEY`. |
| Dashboard shows no data | Check the Vite proxy target (`UNDERCOVER_API`) and that the backend is on 8000. |
| `curl` behaves oddly in PowerShell | Use `curl.exe`, not the `curl` alias. |
| Every claim already decided | The DB is persistent; reseed to start over. Note `backend/undercover.db` is a stale file; the default used by the code is the root `undercover.db`. |
| Tests interfere with dev servers | They shouldn't: e2e uses 8001/5174 and its own DB. |

## 11. Local changes not yet committed

`git status` shows uncommitted edits, including:

- `agent/main.py` and its test — bare `MODEL_NAME` now calls OpenAI directly; docs `STATUS.md` and `TECH_STACK.md` were updated to match.
- Various notebook, community-contribution and lockfile edits.

Per `docs/PROCESS.md`, each checked change should be committed. Nothing here has been pushed.
