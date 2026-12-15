import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gstinCheckChar, loadInputs, runChecks, type Results } from '@prg/engine';
import { bankEndpoint, RunContext, Store } from '@prg/mcp';
import { createApp } from '../src/app.ts';
import { config, ROOT } from '../src/config.ts';
import { createRun } from '../src/runs.ts';
import { readCaseDir } from '../../../scripts/caseio.ts';
import type { RunManager } from '../src/runner.ts';

let server: Server;
let base: string;
const store = new Store(':memory:');
const dataDir = mkdtempSync(join(tmpdir(), 'prg-fixes-'));
const started: string[] = [];
const runner = {
  bus: new EventEmitter(),
  start: async (id: string) => { started.push(id); },
  isLive: () => false,
  sessionUrl: (s: string) => `http://tf/sessions/${s}`,
  record: () => undefined,
} as unknown as RunManager;

beforeAll(async () => {
  server = createApp({ store, runner, tf: { healthy: async () => false } as never, cfg: { ...config, dataDir }, mcpUrl: 'http://127.0.0.1:1/x' }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });

const send = (method: string, path: string, body: unknown) => fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const filesOf = (runId: string): Record<string, string> => Object.fromEntries(store.files(runId).map((f) => [f.filename, readFileSync(f.path, 'utf8')]));

/** A finished run of a test case, checked, with some lines paid. */
function finishedRun(name: string, paid: number[] = [], practice = false): { id: string; results: Results } {
  const id = createRun(store, dataDir, readCaseDir(join(ROOT, 'tests', 'cases', name)), 'Review this batch.', `upload ${name}`, 'm', practice);
  const results = runChecks(loadInputs(filesOf(id)), store.priorPayments(id));
  store.saveResults(id, results);
  const ds = loadInputs(filesOf(id));
  for (const n of paid) {
    const l = ds.batch.find((b) => b.line_no === n)!;
    store.addPayment({ receipt_id: `PAY-${id.slice(0, 4)}-${n}`, run_id: id, batch_id: results.batch_id, line_no: n, vendor_id: l.vendor_id, invoice_no: l.invoice_no, amount_paise: l.amount, bank_account: l.bank_account, ifsc: l.ifsc, approval_id: 'a' });
  }
  store.updateRun(id, { status: 'completed' });
  return { id, results };
}

const validGstin = (body14: string): string => body14 + gstinCheckChar(body14);

describe('fix and re-run', () => {
  it('re-runs the corrected batch as a linked run, leaving out paid and removed lines', async () => {
    const { id, results } = finishedRun('hard-combo', [2, 3]);
    const gstin = validGstin('27AAPFU0939F1Z');
    const res = await send('POST', `/api/runs/${id}/rerun`, { by: 'Asha Rao', fixes: [
      { line_no: 6, action: 'remove' },
      { line_no: 11, action: 'correct_gstin', value: gstin.toLowerCase() },
      { line_no: 1, action: 'record_callback', note: 'Called R. Shah on the number on file; confirmed the new account.' },
    ] });
    expect(res.status).toBe(201);
    const child = (await res.json()).id as string;
    expect(started).toContain(child);
    const run = store.getRun(child)!;
    expect(run.parent_run_id).toBe(id);
    expect(run.input_name).toBe('upload hard-combo · fixed');

    const ds = loadInputs(filesOf(child));
    expect(ds.batch.map((l) => l.line_no)).toEqual(results.lines.map((l) => l.line_no).filter((n) => ![2, 3, 6].includes(n)));
    expect(ds.control.control_total).toBe(ds.batch.reduce((s, l) => s + l.amount, 0));
    const vendor11 = ds.vendors.find((v) => v.vendor_id === results.lines.find((l) => l.line_no === 11)!.vendor_id)!;
    expect(vendor11.gstin).toBe(gstin);
    expect(ds.vendors.find((v) => v.vendor_id === 'V101')!.callback_verified).toBe(true);

    // Checks on the corrected batch: R6 cleared, R5 cleared but the lookalike email (R9) still holds line 1.
    store.saveResults(child, runChecks(ds, store.priorPayments(child)));
    const detail = await (await fetch(`${base}/api/runs/${child}`)).json();
    expect(detail.rerun).toMatchObject({ from_run_id: id, by_name: 'Asha Rao', left_out_paid: [2, 3], outcome: { cleared: [11], still_held: [1], removed: [6], new_holds: [] } });
    expect(detail.rerun.fixes.map((f: any) => [f.line_no, f.action])).toEqual([[1, 'record_callback'], [6, 'remove'], [11, 'correct_gstin']]);
    expect((await (await fetch(`${base}/api/runs/${id}`)).json()).child_run_id).toBe(child);

    const csv = await (await fetch(`${base}/api/runs/${child}/audit.csv`)).text();
    expect(csv).toMatch(/GSTIN of .* corrected from .* to /);
    expect(csv).toContain('Asha Rao');

    const again = await send('POST', `/api/runs/${id}/rerun`, { by: 'Asha Rao', fixes: [{ line_no: 1, action: 'remove' }] });
    expect(again.status).toBe(409);
  });

  it('pays the account on file for an R4 line, and the re-run releases it', async () => {
    const { id } = finishedRun('r4-bank-mismatch');
    const res = await send('POST', `/api/runs/${id}/rerun`, { by: 'Ravi', fixes: [{ line_no: 3, action: 'use_master_bank' }, { line_no: 7, action: 'use_master_bank' }] });
    expect(res.status).toBe(201);
    const child = (await res.json()).id as string;
    const r = runChecks(loadInputs(filesOf(child)));
    expect(r.lines.filter((l) => [3, 7].includes(l.line_no)).map((l) => l.outcome)).toEqual(['RELEASE', 'RELEASE']);
  });

  it('refuses fixes that do not fit the line', async () => {
    const { id } = finishedRun('hard-combo', [2], true);
    const status = async (fixes: unknown, by: unknown = 'Asha') => (await send('POST', `/api/runs/${id}/rerun`, { by, fixes })).status;
    expect(await status([{ line_no: 11, action: 'correct_gstin', value: '27AAPFU0939F1ZX' }])).toBe(400); // bad check character
    expect(await status([{ line_no: 1, action: 'record_callback', note: 'ok' }])).toBe(400);
    expect(await status([{ line_no: 6, action: 'use_master_bank' }])).toBe(400); // no R4 on line 6
    expect(await status([{ line_no: 2, action: 'remove' }])).toBe(409); // already paid
    expect(await status([{ line_no: 6, action: 'remove' }], '')).toBe(400);
    expect(await status([])).toBe(400);
    expect(store.childRun(id)).toBeUndefined();
  });
});

describe('bank file', () => {
  it('is generated once from the released lines, checksummed, and locks the run', async () => {
    const { id } = finishedRun('hard-combo', [2, 3, 4], true);
    const empty = finishedRun('normal-clean-small');
    expect((await send('POST', `/api/runs/${empty.id}/bank-file`, { by: 'Asha' })).status).toBe(409);
    expect((await send('POST', `/api/runs/${id}/bank-file`, {})).status).toBe(400);

    const made = await send('POST', `/api/runs/${id}/bank-file`, { by: 'Meera Iyer' });
    expect(made.status).toBe(201);
    const meta = (await made.json()).bank_file;
    expect(meta).toMatchObject({ line_count: 3, by_name: 'Meera Iyer', file_name: expect.stringMatching(/_bank-file_TEST\.csv$/) });
    expect(meta.content).toBeUndefined();

    const text = await (await fetch(`${base}/api/runs/${id}/bank-file`)).text();
    const records = text.trim().split('\r\n');
    expect(records.map((r) => r[0])).toEqual(['H', 'D', 'D', 'D', 'T']);
    expect(records[0]).toMatch(/,TEST$/);
    const trailer = records.at(-1)!.split(',');
    expect(trailer[3]).toBe(createHash('sha256').update(records.slice(0, -1).join('\r\n')).digest('hex'));
    expect(trailer[3]).toBe(meta.sha256);
    expect(records[1]).toMatch(/^D,(NEFT|RTGS),/);

    // Generating again returns the same file.
    expect((await (await send('POST', `/api/runs/${id}/bank-file`, { by: 'Someone else' })).json()).bank_file.sha256).toBe(meta.sha256);
    const detail = await (await fetch(`${base}/api/runs/${id}`)).json();
    expect(detail.bank_file.sha256).toBe(meta.sha256);
    expect(await (await fetch(`${base}/api/runs/${id}/audit.csv`)).text()).toContain(meta.sha256);

    // Locked: the bank refuses to pay anything more in this run.
    store.updateRun(id, { status: 'running' });
    store.addApproval({ id: 'lock-a', run_id: id, turn_id: 't', thread_id: 'main', tool_call_id: 'c', tool: 'release_payment_batch', args_json: JSON.stringify({ line_nos: [5] }) });
    store.decideApproval('lock-a', 'approved');
    const r = await bankEndpoint(new RunContext(store)).release(store.getRun(id)!, [5]);
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.content)).toMatch(/locked/);
  });
});

describe('settings', () => {
  it('needs a name and a reason, logs every change, and new runs keep the settings they started with', async () => {
    const s = await (await fetch(`${base}/api/settings`)).json();
    expect(s.rules.r3Days).toBe(7);
    expect(s.optional).toEqual(['R3', 'R6', 'R8', 'R9']);
    expect((await send('PUT', '/api/settings/rules', { rules: { ...s.rules, r3Days: 14 }, by: 'Asha' })).status).toBe(400);
    expect((await send('PUT', '/api/settings/rules', { rules: { ...s.rules, off: ['R1'] }, reason: 'Testing core rules off', by: 'Asha' })).status).toBe(400);
    expect((await send('PUT', '/api/settings/rules', { rules: s.rules, reason: 'No change at all here', by: 'Asha' })).status).toBe(400);

    const saved = await send('PUT', '/api/settings/rules', { rules: { ...s.rules, r3Days: 14, off: ['R9'] }, reason: 'Vendors bill weekly; widen the window.', by: 'Asha Rao' });
    expect(saved.status).toBe(200);
    const after = await saved.json();
    expect(after.log[0]).toMatchObject({ by_name: 'Asha Rao', reason: 'Vendors bill weekly; widen the window.', changes: ['R3: same amount paid within 7 → 14 days', 'R9 turned off'] });

    const res = await send('POST', '/api/runs/from-sample/normal', {});
    const run = store.getRun((await res.json()).id)!;
    expect(JSON.parse(run.settings_json!)).toMatchObject({ r3Days: 14, off: ['R9'] });
    expect(new RunContext(store).settings(run).r3Days).toBe(14);

    expect((await send('PUT', '/api/settings/paying-account', { account: { name: 'Acme Corp', account: '12', ifsc: 'X' }, reason: 'New bank account', by: 'Asha' })).status).toBe(400);
    const acct = await send('PUT', '/api/settings/paying-account', { account: { name: 'Acme Corp', account: '123456789012', ifsc: 'abcd0123456' }, reason: 'Moved to the new current account', by: 'Asha' });
    expect((await acct.json()).paying_account).toEqual({ name: 'Acme Corp', account: '123456789012', ifsc: 'ABCD0123456' });
    await send('PUT', '/api/settings/rules', { rules: { ...after.rules, r3Days: 7, off: [] }, reason: 'Back to the rubric defaults.', by: 'Asha' });
  });
});
