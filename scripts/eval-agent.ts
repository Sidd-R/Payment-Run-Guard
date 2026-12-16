/**
 * npm run eval:agent [case ...]: run test cases end to end through TrueForge
 * with approvals auto-approved. Test-only: auto-approve is a constructor
 * option used only here; the HTTP server never sets it. Stop the API server
 * first (both use the MCP port and the global TrueForge MCP registration).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Results } from '../packages/engine/src/index.ts';
import { boot } from '../apps/server/src/boot.ts';
import { config, ROOT, STANDARD_INSTRUCTION } from '../apps/server/src/config.ts';
import { createRun } from '../apps/server/src/runs.ts';
import { readCaseDir, type Expected } from './caseio.ts';
import { diff } from './eval-diff.ts';

const casesDir = join(ROOT, 'tests', 'cases');
const only = process.argv.slice(2);
const names = readdirSync(casesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().filter((n) => !only.length || only.includes(n));
const { store, runner, wiring } = await boot('eval.sqlite', { autoApprove: true });

let pass = 0;
let cost = 0;
let tokens = 0;
for (const name of names) {
  const dir = join(casesDir, name);
  const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8')) as Expected;
  const runId = createRun(store, config.dataDir, readCaseDir(dir), STANDARD_INSTRUCTION, `eval:${name}`, config.model, true); // practice: the cases reuse invoice numbers, and each starts from a clean bank
  const started = Date.now();
  await runner.start(runId);
  const run = store.getRun(runId)!;
  const results = store.latestResults<Results>(runId);
  const problems = results ? diff(results, expected) : ['agent never called run_checks'];
  if (run.status !== 'completed') problems.push(`run ended ${run.status}${run.error ? `: ${run.error}` : ''}`);
  const paid = store.payments(runId).map((p) => p.line_no).sort((a, b) => a - b);
  const shouldPay = expected.lines.filter((l) => l.outcome === 'RELEASE').map((l) => l.line_no);
  if (paid.join(',') !== shouldPay.join(',')) problems.push(`paid lines [${paid.join(',')}] but expected [${shouldPay.join(',')}]`);
  const summary = run.summary_json ? (JSON.parse(run.summary_json) as { text: string; validated?: boolean }) : null;
  if (!summary || summary.validated === false) problems.push('no summary passed validate_draft');
  if (expected.stop && !store.events(runId).some((e) => e.type === 'prg.question')) problems.push('C1 stop but the agent did not ask the user');
  if (problems.length === 0) pass++;
  cost += run.cost_usd;
  tokens += run.input_tokens + run.output_tokens;
  const secs = Math.round((Date.now() - started) / 1000);
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name}  (${secs}s, ${run.input_tokens + run.output_tokens} tokens, $${run.cost_usd.toFixed(4)}, ${runner.sessionUrl(run.trueforge_session_id ?? '')})`);
  problems.forEach((p) => console.log(`       ${p}`));
}
console.log(`\nscore: ${pass}/${names.length}   total tokens: ${tokens}   total cost: $${cost.toFixed(4)}`);
await wiring.mcp.close();
process.exit(pass === names.length ? 0 : 1);
