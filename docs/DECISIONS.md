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
