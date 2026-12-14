# Decisions log

Decisions taken while building autonomously (user asked to decide and report at the end).

1. **Repo:** local git repo only, no remote (user answer 3).
2. **Rule boundaries** (user confirmed): R3 window 0–7 days inclusive; R5 window 0–30 days inclusive; R2 "first" = lowest `line_no`; R8 is strictly greater than 3 × median and needs ≥3 past payments; R9 distance is 1–2 (exact match is not a lookalike); "mentions" = case-insensitive vendor id / name / normalised invoice no. in subject or body.
3. **C1:** the checks still run so the user sees them, but every line's outcome becomes STOP (codes list C1 plus the line's own codes), and nothing is releasable.
4. **Row numbers** in source refs are spreadsheet rows: header = row 1, first data row = row 2, blank lines still counted. JSON refs use a field name instead of a row.
5. **Money** is integer paise inside the engine; displayed as `₹1,23,456` (paise shown only when non-zero).
6. **Header validation:** exact column names required, any column order accepted; extra or missing columns are errors.
7. **R8 skipped note:** when a vendor has 1–2 past payments and the amount is above 3 × their median, the line carries an informational note ("R8 not applied …") but no code (hard case 4).
8. **validate_draft** allows: every amount/count/line no./row no. in the results, every number in a code-generated reason, rule thresholds (2, 3, 7, 30), and dates present in the results. `₹4.2L`-style lakh/crore shorthand is accepted only if it is exactly equal to a figure. Identifier digits (INV-0042, R9, GSTINs) are ignored.
9. **Headline keys** are `release / hold / review` (lines eligible), since nothing is released until approval.
10. **Skill:** TrueForge 0.189 imports skills only from an HTTPS GitHub/GitLab repo and needs a Daytona sandbox; the user chose local-only. `skills/payment-controls/SKILL.md` is the single source of the playbook and setup embeds it verbatim into the agent's instructions at sync. Registering it as a real TrueForge skill needs only a pushed repo + sandbox provider (documented in README).
11. **Subagent:** TrueForge has no named-subagent spec, so `agents/vendor-investigator.md` holds the subagent instructions; the main agent passes them to the built-in `create_sub_agent` (one per flagged vendor, in parallel). Subagents only get read-only tools by instruction and cannot change outcomes (outcomes are computed by code).
12. **Run scoping:** MCP servers use one static bearer token (registered in TrueForge) plus a per-run `X-Run-Token` sent via `x-tfg-mcp-headers` on each turn (verified by spike). Tools resolve the run from that token, never from model-supplied ids, so one run can never touch another run's data.
13. **Approval enforcement:** when TrueForge pauses, the server records an `approvals` row with the tool name and exact arguments. The mock bank only writes if an approved, unused row with the same tool + canonical arguments exists, and marks it used.
14. **Ports:** API 8795 (8787 is used by another local project), MCP 8788 (127.0.0.1 only), TrueForge 8790, Vite dev 5173.
15. **Validation before the model:** `POST /api/runs` validates every file with the engine and returns 422 with row-specific issues before creating a run, so a malformed upload costs no model tokens. `load_inputs` still validates inside the run.
16. **Agent eval mode:** auto-approve is a `RunManager` constructor option used only by `scripts/eval-agent.ts`; the HTTP server never sets it, so it cannot be enabled from the UI or API. `eval:agent` needs the API server stopped (same MCP port and global TrueForge MCP registration).
17. **Primary vs fallback sessions:** the primary model runs in a session bound to the registry agent (listed under it in TrueForge); a fallback model runs in a fresh session with the same spec inline (TrueForge has no per-session model override).
18. **Restart handling:** runs that were live when the server stopped are marked failed and their pending approvals rejected; their stored events still replay.
19. **UI:** light theme, one accent (`#0B6B60`), status colours used only for outcomes, Inter with tabular figures, Indian digit grouping everywhere. Below 1280 px the page stacks as approval / open question, then results, then activity, so the action you need is always on top.
20. **Licence:** MIT, same as Round 1.
21. **TrueFoundry AI Gateway (14 Dec):** models now come from the IIT Bombay TrueForge tenant's AI Gateway, registered in TrueForge through its built-in `truefoundry` model provider by `npm run gateway`. The gateway key lives only in the local `.env` (gitignored) and in TrueForge's settings.
22. **Haiku 5.5 primary, Sonnet 5.5 then GPT-6.2 Sol as fallbacks:** Haiku passed 14/14 end to end at about $0.003 a run and 7–30 s, so the stronger, 20× pricier models are kept for failover only. The second fallback is from a different vendor, so one vendor's outage does not stop a run.
23. **Per-model prices:** a fallback run is priced at its own rates (`PRG_FALLBACK_PRICES`), not the primary's. Our cost column is an estimate (TrueForge does not report cache-write tokens); the gateway's Metrics page is the billed figure.
24. **Unknown `PRG_MODEL` fails at startup** with a message naming the fix, rather than silently running on a fallback: it is a configuration error, not an outage.
