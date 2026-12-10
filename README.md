# Payment Run Guard

Before an Indian company releases its weekly vendor payment batch, Payment Run Guard holds duplicate, fraudulent or wrong payments, explains each hold with `file:row` citations, and releases only the clean payments after a human approves in TrueForge.

Built for the TrueFoundry Forge-a-thon finale (Techfest, IIT Bombay). The agent loop runs in a **TrueForge** session; data is read and actions are taken through **MCP** tools; every consequential action pauses on **TrueForge tool approval**; every figure is traced to its input row.

## Input card

Upload four files: `payment_batch.csv` (the lines to pay), `batch_control.json` (batch id, payment date and control total in INR), `vendor_master.csv` (each vendor's GSTIN, email domain, bank account, IFSC, last bank change, callback status and status) and `payment_history.csv` (past payments with UTRs). Optionally add vendor emails as `emails/*.txt` or `emails.zip`. Limits: 200 batch lines, 300 vendors, 2,000 history rows, 50 emails; amounts in rupees with 2 decimals, dates as `YYYY-MM-DD`. The run stops if the batch does not add up to the control total. It holds duplicates, bank mismatches, recent unverified bank changes, invalid GSTINs, inactive or unknown vendors and lookalike-domain emails, and flags possible duplicates and unusual amounts for review. Field list, rules and how to build a test case by hand: [`docs/RUBRIC.md`](docs/RUBRIC.md).

## Setup (clean clone, Node 22.14+)

```bash
git clone <this repo> payment-run-guard && cd payment-run-guard
npm install
cp .env.example .env
npm run trueforge        # starts local TrueForge on :8790 if it is not running
npm start                # builds the web app, syncs MCP servers + agent into TrueForge, serves on :8795
```

Then, once only: open TrueForge at http://localhost:8790 → **Settings → Models** and add the model provider named in `PRG_MODEL` (API keys go in the TrueForge UI, never in this repo). Open **http://127.0.0.1:8795**, choose **Load sample → hard-1**, and press **Start run**.

`npm run trueforge` starts TrueForge with `OUTBOUND_URL_ALLOWED_HOSTS=["127.0.0.1","localhost"]`; without it TrueForge refuses to call MCP servers on localhost. If you start TrueForge yourself, set that variable.

## Running samples and evals

| Command | What it does |
|---|---|
| `npm run gen` | Rebuilds the 14 test cases in `tests/cases/` and the 3 samples in `samples/` (normal, hard-1, hard-2) from a clean base plus named fault injections. Expected answers come from the faults, not from the engine. |
| `npm run eval` | Runs the deterministic engine on every case; prints per-case diffs and `score: X/N`. |
| `npm run eval:agent [case …]` | Runs cases end to end through TrueForge with approvals auto-approved (test-only constructor option; impossible to enable from the UI or API). Checks outcomes, paid lines, a validated summary and the ask-user on C1; prints score, tokens and cost. Stop `npm start` first: both use the MCP port. |
| `npm run validate` | Typecheck, lint, web build, unit tests, integration tests and `eval`. |

### Measured (10 Dec 2026, local TrueForge 0.189.0, `muse/muse-spark-1-3-contributor`)

| Check | Result |
|---|---|
| `npm run eval` (engine, 14 cases) | 14/14 |
| `npm run eval:agent` (end to end through TrueForge, 14 cases) | 14/14 |
| Tokens per run | 22k (C1 stop) to 86k (hard-combo: 4 parallel investigators, 2 approvals); 626k for all 14, about 45k a run |
| Time per run | 15 s (C1 stop) to 84 s (hard-combo) |
| Cost | Tokens × the `PRG_PRICE_*` rates in `.env`; shown per run in the UI and summed by `eval:agent`. Muse was used without a price table, so the local runs show $0. |

## How it works

```
apps/web          React + Vite + Tailwind + shadcn/ui: upload, live timeline, approval card, results with clickable sources
apps/server       Express + SQLite: REST + SSE, run manager (TrueForge sessions, event log, approvals, retry/fallback)
packages/engine   Pure deterministic rules (C1, R1–R9), GSTIN checksum, validation, draft checker. No I/O.
packages/mcp      MCP servers on 127.0.0.1 (bearer token + per-run token): ap-mcp and bank-mock, SQLite store
packages/trueforge  TrueForge REST/SSE client, delta merging, retry/fallback, local launcher
agents/           TrueForge agent spec + vendor-investigator subagent instructions
skills/           payment-controls/SKILL.md playbook
samples/, tests/cases/   synthetic inputs with expected.json
docs/             RUBRIC.md, INPUT_CARD.md, DECISIONS.md
```

**The model never does arithmetic.** `load_inputs` validates the files; `run_checks` applies the rules in code and returns outcomes with source refs; the model only investigates emails, explains, and drafts. `validate_draft` rejects any draft containing a number or date that is not in the results table, and the agent revises until it passes. Then `release_payment_batch` is called with exactly the releasable lines and TrueForge pauses for approval.

**TrueForge features used:**
- Registry agent `payment-run-guard` synced idempotently on start; every run is a session under it, linked from the UI ("Open in TrueForge").
- Two remote MCP servers (`ap-mcp`, `bank-mock`), preloaded, with static bearer auth plus a per-run `X-Run-Token` sent through `x-tfg-mcp-headers`.
- Tool approval: `require_approval_for_tools: [release_payment_batch, send_vendor_verification_request]`; the UI shows the pause and answers with `user.tool_approval`.
- Dynamic subagents: one `vendor-investigator` per flagged vendor, started in parallel with `create_sub_agent`.
- Ask-user: on a C1 stop the agent asks how to proceed (`ask_user_question`, answered with `user.tool_response`).
- Token metrics from `turn.update` for cost; events persisted so any run replays after a restart.
- Skill: `skills/payment-controls/SKILL.md` is the playbook. TrueForge 0.189 imports skills only from a GitHub/GitLab repository and runs them in a Daytona sandbox, so locally the server embeds the SKILL.md body in the agent instructions. With a pushed repo and a sandbox provider, register it under Settings → Skills and reference it in `agents/payment-run-guard.yaml`.

**Trust and safety:**
- Approval is enforced twice: TrueForge pauses the call, and the mock bank refuses to write unless an approved, unused approval row for the same tool and the same arguments exists.
- The bank refuses any line that is not RELEASE in the latest `run_checks` result, any repeat payment, and everything on a C1 stop.
- Verification requests go to the vendor master's domain, never to the sender of a suspicious email.
- Cancel rejects pending approvals and cancels the TrueForge session.
- MCP servers bind to 127.0.0.1 and check a bearer token on every request; tools resolve the run from the per-run token, never from model-supplied ids.
- Malformed inputs are rejected before any model call with row-specific messages.

## Models used and switching to the TrueFoundry AI Gateway

Development used Meta Muse (`muse/muse-spark-1-3-contributor`, fallback `muse/muse-spark-1-3`) configured as a custom provider in local TrueForge. Every model call goes through TrueForge; the code imports no model-provider SDK.

To switch to the TrueFoundry AI Gateway, change configuration only:
1. In TrueForge **Settings → Models**, add the gateway as a provider (base URL of your TrueFoundry gateway, API key entered in the UI) and note the model ids it exposes.
2. In `.env`, set `PRG_MODEL` and `PRG_FALLBACK_MODELS` to those ids (`<provider>/<model>`) and set the three `PRG_PRICE_*_PER_MTOK` values from the gateway's pricing so the cost column is in USD.
3. Restart `npm start`; the agent spec is re-synced with the new model.

Retries: 429 / 5xx / timeouts are retried twice (1 s, 3 s); 401, unknown model and connection refused move straight to the next model in a fresh session.

## Declared reuse

- **Round 1 code** (our ForgePilot repo, https://github.com/Sidd-R/forgePilot): the TrueForge REST/SSE client pattern (`client.ts`), SSE reader (`sse.ts`), wire types (`wire.ts`), stream delta merging (`messages.ts`, copied), retry/fallback classification (`resilience.ts`), agent sync (`coversSpec`) and the MCP-over-HTTP server with bearer auth (`packages/mcp/src/http.ts`), adapted for this project.
- **Open-source libraries:** TypeScript, Express, better-sqlite3, @modelcontextprotocol/sdk, zod, fflate, multer, yaml, React, React Router, Vite, Tailwind CSS, shadcn/ui (Radix UI), lucide-react, Inter (Fontsource), vitest, tsx, eslint.
- **AI coding tools:** Claude Code (Claude Opus 5.5) wrote most of the code, tests and docs under our direction; decisions are logged in [`docs/DECISIONS.md`](docs/DECISIONS.md).

All data is synthetic: vendor names, GSTINs, bank accounts, IFSCs, UTRs and emails are generated and do not refer to real people or firms. No real money moves; the bank is a mock backed by SQLite.

## Licence

MIT, see [LICENSE](LICENSE).
