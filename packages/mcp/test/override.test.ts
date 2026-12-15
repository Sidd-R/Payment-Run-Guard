import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadInputs, runChecks } from '@prg/engine';
import { readCaseDir } from '../../../scripts/caseio.ts';
import { bankEndpoint, RunContext, Store } from '../src/index.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tmp = mkdtempSync(join(tmpdir(), 'prg-override-'));

/** A completed hard-1 run: line 8 is REVIEW (R3), line 1 is HOLD (R5 R9). */
function setup() {
  const store = new Store(':memory:');
  const rc = new RunContext(store);
  const bank = bankEndpoint(rc);
  const runId = randomUUID();
  store.createRun({ id: runId, instruction: 'test', input_name: 'test', run_token: randomUUID(), model: null });
  const files = readCaseDir(join(ROOT, 'samples', 'hard-1'));
  for (const [name, content] of Object.entries(files)) {
    const path = join(tmp, runId, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    store.addFile(runId, name, name, createHash('sha256').update(content).digest('hex'), path);
  }
  store.saveResults(runId, runChecks(loadInputs(files)));
  store.updateRun(runId, { status: 'completed' });
  const approve = (lineNos: number[]): string => {
    const id = `manual-${randomUUID()}`;
    store.addApproval({ id, run_id: runId, turn_id: 'manual', thread_id: 'manual-override', tool_call_id: id, tool: 'release_payment_batch', args_json: JSON.stringify({ line_nos: lineNos }) });
    store.decideApproval(id, 'approved');
    return id;
  };
  const text = (r: { content: Array<{ type: string; text?: string }> }): string => r.content.map((c) => c.text ?? '').join('');
  return { store, bank, run: store.getRun(runId)!, approve, text };
}

describe('review overrides in the store', () => {
  it('keep every override for the audit trail and only one in force per line', () => {
    const { store, run } = setup();
    store.addOverride({ id: 'O1', run_id: run.id, line_no: 8, reason: 'Called the vendor on file.', by_name: 'Asha' });
    expect([...store.activeOverrides(run.id).keys()]).toEqual([8]);
    expect(store.revokeOverride(run.id, 8)).toBe(true);
    expect(store.revokeOverride(run.id, 8)).toBe(false);
    expect(store.activeOverrides(run.id).size).toBe(0);
    store.addOverride({ id: 'O2', run_id: run.id, line_no: 8, reason: 'Checked again, safe.', by_name: 'Ravi' });
    expect(store.overrides(run.id).map((o) => [o.id, o.revoked_at === null])).toEqual([['O1', false], ['O2', true]]);
    expect(store.activeOverrides(run.id).get(8)?.by_name).toBe('Ravi');
  });
});

describe('the bank with overrides', () => {
  it('refuses a REVIEW line that nobody overrode, even with an approval', async () => {
    const { bank, run, approve, text } = setup();
    approve([8]);
    const r = await bank.release(run, [8]);
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/line 8 \(REVIEW\)/);
  });

  it('pays an overridden REVIEW line only with an approval for exactly that line', async () => {
    const { store, bank, run, approve, text } = setup();
    store.addOverride({ id: 'O1', run_id: run.id, line_no: 8, reason: 'Called the vendor on file.', by_name: 'Asha' });
    expect(text(await bank.release(run, [8]))).toMatch(/no human approval/);
    approve([2, 8]);
    expect(text(await bank.release(run, [8]))).toMatch(/no human approval/);
    const id = approve([8]);
    const r = await bank.release(run, [8]);
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(text(r))).toMatchObject({ released: 1, receipts: [{ line_no: 8, paid: true }] });
    expect(store.payments(run.id).map((p) => p.line_no)).toEqual([8]);
    expect(store.approvals(run.id).find((a) => a.id === id)?.status).toBe('used');
    approve([8]);
    expect(text(await bank.release(run, [8]))).toMatch(/already paid in this run/);
  });

  it('never pays a HOLD line, even if an override row exists for it', async () => {
    const { store, bank, run, approve, text } = setup();
    store.addOverride({ id: 'O1', run_id: run.id, line_no: 1, reason: 'Forced into the table directly.', by_name: 'X' });
    approve([1]);
    expect(text(await bank.release(run, [1]))).toMatch(/line 1 \(HOLD\)/);
    expect(store.payments(run.id)).toHaveLength(0);
  });

  it('refuses a line whose override was undone', async () => {
    const { store, bank, run, approve, text } = setup();
    store.addOverride({ id: 'O1', run_id: run.id, line_no: 8, reason: 'Called the vendor on file.', by_name: 'Asha' });
    store.revokeOverride(run.id, 8);
    approve([8]);
    expect(text(await bank.release(run, [8]))).toMatch(/line 8 \(REVIEW\)/);
  });
});
