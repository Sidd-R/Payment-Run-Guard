/** npm run eval: run the deterministic engine on every case and score it against expected.json. */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadInputs, runChecks, toRupeeString, type Results } from '../packages/engine/src/index.ts';
import { readCaseDir, type Expected } from './caseio.ts';

const casesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'cases');

/** Differences between a result and the expected answer; empty means correct. */
export function diff(r: Results, e: Expected): string[] {
  const out: string[] = [];
  const gotStop = r.stop ? { difference: toRupeeString(r.stop.difference) } : null;
  if (JSON.stringify(gotStop) !== JSON.stringify(e.stop)) out.push(`stop: expected ${JSON.stringify(e.stop)}, got ${JSON.stringify(gotStop)}`);
  for (const k of ['release', 'hold', 'review'] as const) {
    const got = { count: r.headline[k].count, amount: toRupeeString(r.headline[k].amount) };
    if (JSON.stringify(got) !== JSON.stringify(e.headline[k])) out.push(`headline.${k}: expected ${JSON.stringify(e.headline[k])}, got ${JSON.stringify(got)}`);
  }
  const byNo = new Map(r.lines.map((l) => [l.line_no, l]));
  for (const x of e.lines) {
    const l = byNo.get(x.line_no);
    if (!l) { out.push(`line ${x.line_no}: missing`); continue; }
    if (l.outcome !== x.outcome || l.codes.join(',') !== x.codes.join(',')) {
      out.push(`line ${x.line_no}: expected ${x.outcome} [${x.codes.join(',')}], got ${l.outcome} [${l.codes.join(',')}]`);
    }
  }
  if (r.lines.length !== e.lines.length) out.push(`line count: expected ${e.lines.length}, got ${r.lines.length}`);
  for (const [no, text] of Object.entries(e.notes)) {
    if (!byNo.get(Number(no))?.notes.some((n) => n.includes(text))) out.push(`line ${no}: expected a note containing "${text}"`);
  }
  return out;
}

let pass = 0;
const names = readdirSync(casesDir).sort();
for (const name of names) {
  const dir = join(casesDir, name);
  const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8')) as Expected;
  let problems: string[];
  try {
    problems = diff(runChecks(loadInputs(readCaseDir(dir))), expected);
  } catch (err) {
    problems = [`error: ${err instanceof Error ? err.message : String(err)}`];
  }
  if (problems.length === 0) pass++;
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name}`);
  problems.forEach((p) => console.log(`       ${p}`));
}
console.log(`\nscore: ${pass}/${names.length}`);
if (pass !== names.length) process.exitCode = 1;
