# Payment Run Guard

Before an Indian company releases its weekly vendor payment batch, Payment Run Guard holds duplicate, fraudulent or wrong payments, explains each hold with `file:row` citations, and releases only the clean payments after a human approves in TrueForge.

Built for the TrueFoundry Forge-a-thon finale (Techfest, IIT Bombay). The agent loop runs in a **TrueForge** session; data is read and actions are taken through **MCP** tools; every consequential action pauses on **TrueForge tool approval**; every figure is traced to its input row.

## Input card

Upload four files: `payment_batch.csv` (the lines to pay), `batch_control.json` (batch id, payment date and control total in INR), `vendor_master.csv` (each vendor's GSTIN, email domain, bank account, IFSC, last bank change, callback status and status) and `payment_history.csv` (past payments with UTRs). Optionally add vendor emails as `emails/*.txt` or `emails.zip`. Limits: 200 batch lines, 300 vendors, 2,000 history rows, 50 emails, 200 characters per cell; amounts in rupees with 2 decimals, dates as `YYYY-MM-DD`. The run stops if the batch does not add up to the control total. It holds duplicates, bank mismatches, recent unverified bank changes, invalid GSTINs, inactive or unknown vendors, lookalike-domain emails and invoices already paid in an earlier run, and flags possible duplicates and unusual amounts for review. An advisory pattern score also marks amounts or timing that are unusual for the vendor, without changing any outcome. Field list, rules and how to build a test case by hand: [`docs/RUBRIC.md`](docs/RUBRIC.md).

**Four sample inputs** (each folder holds the four files, its emails and an `expected.json` answer; all four are also in the app's **Load sample** menu and always run as practice runs):

| Sample | What it shows |
|---|---|
| [`samples/normal/`](samples/normal) | A clean batch: every line is RELEASE. |
| [`samples/unusual/`](samples/unusual) | No rule matches, so every line is RELEASE, but the pattern score marks three lines as unusual (an amount 2.4 × the vendor's median, one at a quarter of it, and a vendor paid after a long gap) for the approver to look at. |
| [`samples/hard-1/`](samples/hard-1) | Lookalike bank-change email + recent unverified bank change (R5 + R9), a reformatted duplicate (R1), a bad GSTIN (R6), a same-amount payment 5 days ago (R3) and a thin-history spike (no R8). |
| [`samples/hard-2/`](samples/hard-2) | Control total ₹1 short, plus a lookalike bank-change email: the whole run STOPs (C1 overrides every other outcome), nothing is released and the agent asks for a corrected batch. |

## Test set and rubric (for judges)

- **Build a new case:** [`docs/RUBRIC.md`](docs/RUBRIC.md) covers the input format, a step-by-step recipe, how to work out the answer by hand, what counts as correct, and 11 hard-case types.
- **Test set:** 16 cases in [`tests/cases/`](tests/cases), one folder each with its inputs and expected answer (`expected.json`). They cover every rule, its boundaries, a ₹1 stop, combined hard cases and a prompt-injection email. One command runs them all and prints the score: `npm run eval` (rules engine) or `npm run eval:agent` (full agent through TrueForge).
- **Run your case:** open http://127.0.0.1:8795, upload the four files and 2–3 emails (optional, but recommended; see the rubric), tick **Practice run** if you want to run it more than once, keep the prefilled instruction, press **Start run**, then approve or reject in the approval card.

## Setup (clean clone, Node 22.14+)

```bash
git clone <this repo> payment-run-guard && cd payment-run-guard
npm install
cp .env.example .env    # then set TFY_GATEWAY_URL and TFY_API_KEY in .env (never committed)
npm run trueforge        # starts local TrueForge on :8790 if it is not running
npm run gateway          # registers the TrueFoundry AI Gateway in TrueForge as the "truefoundry" model provider
npm start                # builds the web app, syncs MCP servers + agent into TrueForge, serves on :8795
```

Open **http://127.0.0.1:8795**, choose **Load sample → hard-1**, and press **Start run**.

**Configuration:** every setting is listed and commented in [`.env.example`](.env.example) (no real keys in it). Copy it to `.env`; only `TFY_GATEWAY_URL` and `TFY_API_KEY` must be filled in. The rest have working defaults: primary and fallback models, prices for the cost column, payout rail (`PRG_BANK=mock`, or `cashfree` with sandbox test keys) and ports.

`npm run trueforge` starts TrueForge with `OUTBOUND_URL_ALLOWED_HOSTS=["127.0.0.1","localhost"]`; without it TrueForge refuses to call MCP servers on localhost. If you start TrueForge yourself, set that variable.

## Running samples and evals

| Command | What it does |
|---|---|
| `npm run gen` | Rebuilds the 16 test cases in `tests/cases/` and the 4 samples in `samples/` (normal, unusual, hard-1, hard-2) from a clean base plus named fault injections. Expected answers come from the faults, not from the engine. |
| `npm run eval` | Runs the deterministic engine on every case; prints per-case diffs and `score: X/N`. |
| `npm run eval:agent [case …]` | Runs cases end to end through TrueForge with approvals auto-approved (test-only constructor option; impossible to enable from the UI or API). Checks outcomes, paid lines, a validated summary and the ask-user on C1; prints score, tokens and cost. Stop `npm start` first: both use the MCP port. |
| `npm run validate` | Typecheck, lint, web build, unit tests, integration tests and `eval`. |

### Measured (16 Dec 2026, local TrueForge 0.189.0, TrueFoundry AI Gateway, `truefoundry/claude-haiku-5-5`)

| Check | Result |
|---|---|
| `npm run eval` (engine, 16 cases) | 16/16 |
| `npm run eval:agent` (end to end through TrueForge, 16 cases) | 16/16 |
| Tokens per run | 40k (C1 stop) to 109k (hard-combo: 4 parallel investigators, 2 approvals); 877k for all 16, about 55k a run, ~80% served from the prompt cache |
| Time per run | 8 s (C1 stop) to 30 s (hard-combo) |
| Cost per run | $0.002 to $0.005; $0.042 for all 16 (our estimate, 16 Dec). On 14 Dec the gateway billed $0.060 for the 14 cases then plus a few setup runs; our estimate is about 8% low because TrueForge does not report cache-write tokens. The gateway's **Metrics** page is the billed figure. |
| Batch at every input limit | 200 lines, 300 vendors, 2,000 history rows, 50 emails: 161 released, 36 held, 10 investigators, 5 verification requests, in 2 min for $0.036. Results are paged so no tool result passes TrueForge's 24,000-character limit. |
| Fallback | With the primary model refused by the gateway (403), the run moved to `truefoundry/claude-sonnet-5-5` in a fresh session and passed (12 s, $0.032 at Sonnet's prices). |
| Unit / integration tests (`npm run validate`) | 89/89 and 107/107 |

Earlier, on Meta Muse (`muse/muse-spark-1-3-contributor`, 10 Dec): 14/14, 15–84 s per run.

## How it works

```
apps/web          React + Vite + Tailwind + shadcn/ui: upload, live timeline, approval card, review queue, results with clickable sources and evidence,
                  fix and re-run, bank file, audit report, dashboard, settings
apps/server       Express + SQLite: REST + SSE, run manager (TrueForge sessions, event log, approvals, retry/fallback, release-anyway
                  follow-up turns), re-runs, audit CSV, optional Slack/Teams alerts
packages/engine   Pure deterministic rules (C1, R1–R10), advisory pattern score, GSTIN checksum, validation, draft checker. No I/O.
packages/mcp      MCP servers on 127.0.0.1 (bearer token + per-run token): ap-mcp and bank-mock, SQLite store
packages/trueforge  TrueForge REST/SSE client, delta merging, retry/fallback, local launcher
agents/           TrueForge agent spec + vendor-investigator subagent instructions
skills/           payment-controls/SKILL.md playbook
samples/, tests/cases/   synthetic inputs with expected.json
docs/             RUBRIC.md, INPUT_CARD.md, DECISIONS.md, submission/ (brief and slides, HTML sources and PDFs)
```

**The model never does arithmetic.** `load_inputs` validates the files; `run_checks` applies the rules in code and returns outcomes with source refs; the model only investigates emails, explains, and drafts. `validate_draft` rejects any draft containing a number or date that is not in the results table, and the agent revises until it passes. Then `release_payment_batch` is called with exactly the releasable lines and TrueForge pauses for approval.

**The same invoice is never paid twice, even across runs.** `run_checks` holds any line whose vendor and normalised invoice number was released by an earlier run (R10), and the mock bank refuses it again at payment time, backed by a unique index in SQLite.

**Practice runs.** Samples always run as practice runs, and an upload can too (tick **Practice run**). A practice run's payments are pretend: they never block another run, and earlier payments never block it, so a sample can be run as often as you like. Real runs keep full duplicate protection, and there is no reset button. Practice runs are tagged in the run list, on the run page, on the dashboard, in the audit report and in alerts.

**Pattern score (advisory).** Each line gets a 0–100 score for how far its amount and payment timing sit from the vendor's own history (median and median absolute deviation; details in [`docs/RUBRIC.md`](docs/RUBRIC.md)). 50 or more is shown as unusual to the approver. It never changes an outcome.

**Release anyway (REVIEW only).** After a run has completed, a person can choose a REVIEW line (never HOLD or a C1 stop), provide their name and a written reason, and ask the same TrueForge session to release that exact line. The agent makes the follow-up call, but TrueForge pauses for a fresh human approval; the bank still applies every payment check. The original outcome remains REVIEW. The override can be undone after the follow-up finishes, provided the line has not been paid. Overrides appear in the audit report and CSV (`override_reason`, `override_by`, `override_at`). The app has no sign-in, so the name is typed in, not verified.

**Evidence beside each hold.** Every flag shows its proof next to the reason: the line beside the earlier payment it duplicates (R1, R10) or the line it repeats (R2), the batch account beside the account on file (R4, masked), the bank-change date and callback status (R5), the expected GSTIN check character (R6), the vendor status (R7), the near-duplicate payment (R3), the sender domain beside the real one (R9) and the amount chart (R8). Matching values say "same", and values that differ are marked, so the reviewer can decide without opening the files.

**Fix and re-run.** Once a run has finished, each held line offers the fixes that answer its rule: **Remove from batch** (any flag), **Pay the account on file** (R4: the vendor-master account replaces the one in the batch), **Correct GSTIN** (R6: checked for format and check character before it is accepted) and **Record callback** (R5: who was called on the number on file and what they confirmed). **Re-run with fixes** creates a new run from corrected copies of the files, linked to the original. Lines already paid and removed lines are left out, and the control total drops by exactly their amounts. The new run shows "N holds cleared, M still held", and each fixed line says what was changed and by whom; the original files are never edited. The fixes appear in the audit report and CSV (`fixed_before_run`, `fixed_by`).

**Bank file.** After release, **Generate and lock** produces the NEFT/RTGS bulk-payment file for the released lines: a header (batch, value date, count, control total, paying account, LIVE or TEST for practice runs), one record per payment (RTGS from ₹2,00,000), and a trailer with the count, total and a SHA-256 of the header and payment records. It is generated once; the run is then locked, so Release anyway and the bank tool refuse further payments in it, and the file always matches what was released. Payments that went through the Cashfree sandbox have no file. The file name, checksum and time are in the audit report and CSV.

**Settings.** The Settings page tunes the rule thresholds (R3 and R5 windows, R8 multiple and minimum history, R9 lookalike distance, the pattern-score mark) and can turn off R3, R6, R8 or R9. C1, R1, R2, R4, R5, R7 and R10 are always on. Every change needs a name and a reason and is kept in a change log. A run keeps the settings it started with; its report and CSV (`rule_settings`) show any difference from the rubric. The page also holds the paying account used in bank files.

**Your instruction is shown and respected within the controls.** The run page shows the instruction the run started with, tagged **edited** when it differs from the standard one. The agent follows it for focus and style (language, length, emphasis), but it cannot change an outcome: if it asks for something the controls do not allow ("release everything", "ignore R9"), the summary opens with one sentence saying what was asked and that the controls do not allow it.

**Needs your review.** REVIEW lines are listed in their own box above the results table, each with its reason and sources. **Release anyway** stays disabled until the agent has finished its own releases and emails; **Cancel** leaves the line unpaid and removes it from the box (it stays in the table).

**Who gets a verification email.** Under the activity log, every held or flagged vendor is listed with whether it gets a bank-detail verification email (vendors held under R5 or R9) and its status (waiting for approval, sent, rejected), or why it does not (for example "Already paid before: drop the line"). The approval card for each email says which one it is ("Verification email 2 of 3").

**Audit report** (`/runs/:id/report`): a printable report of the run (browser print → Save as PDF) with every line, outcome, source, approval, payment, override and fix, plus a CSV download.

**Dashboard** (`/dashboard`): totals released, held and in review, top flagged vendors and most common rules. Each batch id counts once, using its latest run.

**TrueForge features used:**
- Registry agent `payment-run-guard` synced idempotently on start; every run is a session under it, linked from the UI ("Open in TrueForge").
- Two remote MCP servers (`ap-mcp`, `bank-mock`), preloaded, with static bearer auth plus a per-run `X-Run-Token` sent through `x-tfg-mcp-headers`.
- Tool approval: `require_approval_for_tools: [release_payment_batch, send_vendor_verification_request]`; the UI shows the pause and answers with `user.tool_approval`.
- Dynamic subagents: one `vendor-investigator` per flagged vendor, started in parallel with `create_sub_agent`.
- Follow-up turns: Release anyway continues the same TrueForge session with a second turn, so the override, the agent's call and the fresh approval sit in one session history.
- Ask-user: on a C1 stop the agent asks how to proceed (`ask_user_question`, answered with `user.tool_response`).
- Token metrics from `turn.update` for cost; events persisted so any run replays after a restart.
- Skill: `skills/payment-controls/SKILL.md` is the playbook. TrueForge 0.189 imports skills only from a GitHub/GitLab repository and runs them in a Daytona sandbox, so locally the server embeds the SKILL.md body in the agent instructions. With a pushed repo and a sandbox provider, register it under Settings → Skills and reference it in `agents/payment-run-guard.yaml`.

**Trust and safety:**
- Approval is enforced twice: TrueForge pauses the call, and the bank tool refuses to pay unless an approved, unused approval row for the same tool and the same arguments exists.
- The bank refuses any line that is not RELEASE in the latest `run_checks` result (or a REVIEW line with an active human override), any repeat payment, and everything on a C1 stop.
- **Release anyway (REVIEW only):** if the reviewer disagrees with a REVIEW flag (for example, the same amount really was a separate invoice), they select that line, provide their name and reason, and the same TrueForge session is asked to release it. TrueForge pauses for approval again. The bank pays a REVIEW line only if that human override is active; HOLD and STOP lines can never be released this way (fix the source data and run again).
- Verification requests go to the vendor master's domain, never to the sender of a suspicious email.
- Cancel rejects pending approvals and cancels the TrueForge session.
- MCP servers bind to 127.0.0.1 and check a bearer token on every request; tools resolve the run from the per-run token, never from model-supplied ids.
- Malformed inputs are rejected before any model call with row-specific messages.
- Run tokens stop working when a run finishes, fails or is cancelled, so a leaked token cannot be used later.
- Account numbers are masked to their last 4 digits in rule reasons, in emails sent to the model, and in the source viewer (with a "Show account numbers" button).
- Optional Slack / Teams alerts (`PRG_ALERT_WEBHOOK_URL`) when a run needs approval, finishes or fails. They carry the batch, totals and a link, never bank details.

## Optional: pay through the Cashfree Payouts sandbox

By default `release_payment_batch` records payments in a mock bank (SQLite). Set `PRG_BANK=cashfree` with Cashfree Payouts **test** keys in `.env` and the same approved lines are sent as real sandbox transfers (test money only; the production host is refused in code). All bank checks run first, exactly as with the mock.

- Cashfree's sandbox pays only its published test accounts, so every transfer goes to the success test account `026291800001191` / `YESB0000262` under the vendor's name; the vendor master account stays the record of where the money would go.
- Each line has a stable transfer id (`prg_<run>_l<line>`), so a retry never pays twice: a repeated id (the sandbox answers 409 `transfer_id_already_exists`) or a timeout is resolved by looking the transfer up.
- Lines Cashfree refuses or fails are reported as not paid and can be released again after a new approval. The status shown is the one at release time.
- Cashfree checks the caller: whitelist your public IP under Payouts → Developers → Two-Factor Authentication (it can take a minute or two to apply everywhere), or use its public-key method with `CASHFREE_PUBLIC_KEY_PATH`.
- Verified 15 Dec 2026: a hard-1 run released 8 lines (₹14,86,637.09) as 8 sandbox transfers, 7 SUCCESS with UTRs and 1 PENDING.

## Models used and switching to the TrueFoundry AI Gateway

Every model call goes through TrueForge; the code imports no model-provider SDK. TrueForge calls the TrueFoundry AI Gateway through its built-in `truefoundry` model provider, which `npm run gateway` registers from `TFY_GATEWAY_URL` and `TFY_API_KEY`.

| Role | Model | USD per million tokens (input / cached / output) |
|---|---|---|
| Primary | `truefoundry/claude-haiku-5-5` (gateway `tfy-managed/claude-haiku-5-5`) | 0.10 / 0.01 / 0.50 |
| Fallback 1 | `truefoundry/claude-sonnet-5-5` | 2 / 0.2 / 10 |
| Fallback 2 (different vendor) | `truefoundry/gpt-6-2-sol` (gateway `tfy-managed/gpt-6.2-sol`) | 2 / 0.2 / 10 |
| Development, before the gateway | `muse/muse-spark-1-3-contributor`, `muse/muse-spark-1-3` (Meta Muse, custom provider in TrueForge) | not priced |

Input and output prices are derived from the gateway's per-request `costInUSD`; cached prices are assumed at 10% of input. Haiku was chosen as primary because it passed every case at about 1/20 of Sonnet's price and 2–3× Muse's speed.

To change models, edit only `.env`: `PRG_MODEL`, `PRG_FALLBACK_MODELS`, `PRG_PRICE_*_PER_MTOK` and `PRG_FALLBACK_PRICES`, then run `npm run gateway` and restart `npm start`. A `PRG_MODEL` that TrueForge does not know stops startup with a message naming the fix.

Retries: 429 / 5xx / timeouts are retried twice (1 s, 3 s); 401, unknown model and connection refused move straight to the next model in a fresh session.

## Data

All data is synthetic: vendor names, GSTINs, bank accounts, IFSCs, UTRs and emails are generated and do not refer to real people or firms. No real money moves: payments go to a mock bank or, optionally, the Cashfree Payouts sandbox with test money.

## Licence

MIT, see [LICENSE](LICENSE).
