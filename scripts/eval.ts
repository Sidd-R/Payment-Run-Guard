/** npm run eval: run the deterministic engine on every case and score it against expected.json. */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadInputs, runChecks } from '../packages/engine/src/index.ts';
import { readCaseDir, type Expected } from './caseio.ts';
import { diff } from './eval-diff.ts';

const casesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'cases');

let pass = 0;
const names = readdirSync(casesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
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
