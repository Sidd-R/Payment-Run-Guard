import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadInputs, runChecks, type Results } from '@prg/engine';
import { bankEndpoint, RunContext, Store } from '@prg/mcp';
import { createApp } from '../src/app.ts';
import { config, ROOT } from '../src/config.ts';
import { createRun } from '../src/runs.ts';
import { readCaseDir } from '../../../scripts/caseio.ts';
import type { RunManager } from '../src/runner.ts';

const store = new Store(':memory:');
const live = new Set<string>();
const runner = { bus: new EventEmitter(), isLive: (id: string) => live.has(id), sessionUrl: () => null } as unknown as RunManager;
const cfg = { ...config, dataDir: mkdtempSync(join(tmpdir(), 'prg-ovr-')) };
const files = readCaseDir(join(ROOT, 'samples', 'hard-1'));
let server: Server;
let base: string;

beforeAll(async () => {
  const tf = { healthy: async () => false } as never;
  server = createApp({ store, runner, tf, cfg, mcpUrl: 'http://127.0.0.1:1/ap-mcp/mcp', release: bankEndpoint(new RunContext(store)).release }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });

/** A hard-1 run with results: line 8 is REVIEW (R3), line 1 is HOLD. */
function newRun(status: 'completed' | 'running' = 'completed', edit?: (r: Results) => Results): string {
  const id = createRun(store, cfg.dataDir, files, 'test', 'test', 'm');
  const results = runChecks(loadInputs(files));
  store.saveResults(id, edit ? edit(results) : results);
  store.updateRun(id, { status });
  return id;
}
const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const override = (id: string, line_no: number, reason = 'Called the vendor on the number in the vendor master.', by = 'Asha') => post(`/api/runs/${id}/overrides`, { line_no, reason, by });

describe('manual review override', () => {
  it('accepts only REVIEW lines of a completed run, with a reason and a name', async () => {
    const running = newRun('running');
    expect((await override(running, 8)).status).toBe(409);
    const stopped = newRun('completed', (r) => ({ ...r, stop: { ...r.stop, difference: 1, reason: 'off', refs: [] } as NonNullable<Results['stop']> }));
    expect(await (await override(stopped, 8)).json()).toMatchObject({ error: expect.stringMatching(/stopped \(C1\)/) });

    const id = newRun();
    live.add(id);
    expect((await override(id, 8)).status).toBe(409);
    live.delete(id);
    expect(await (await override(id, 1)).json()).toEqual({ error: 'Only REVIEW lines can be overridden. Line 1 is HOLD.' });
    expect((await override(id, 2)).status).toBe(409); // RELEASE
    expect((await override(id, 99)).status).toBe(400);
    expect((await override(id, 8, 'ok')).status).toBe(400);
    expect((await override(id, 8, 'Called the vendor on file.', '  ')).status).toBe(400);
    expect((await fetch(`${base}/api/runs/nope/overrides`, { method: 'POST' })).status).toBe(404);

    const res = await override(id, 8);
    expect(res.status).toBe(201);
    expect((await res.json()).override).toMatchObject({ line_no: 8, by_name: 'Asha', revoked_at: null });
    expect((await override(id, 8)).status).toBe(409); // already overridden
    const detail = await (await fetch(`${base}/api/runs/${id}`)).json();
    expect(detail.overrides).toHaveLength(1);
    expect(detail.results.lines.find((l: { line_no: number }) => l.line_no === 8).outcome).toBe('REVIEW');
  });

  it('pays overridden lines only on a confirmed request, through the bank, with an approval on record', async () => {
    const id = newRun();
    expect((await post(`/api/runs/${id}/overrides/release`, { confirm: true })).status).toBe(400); // nothing overridden
    await override(id, 8);
    expect((await post(`/api/runs/${id}/overrides/release`, {})).status).toBe(400);
    const res = await post(`/api/runs/${id}/overrides/release`, { confirm: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ line_nos: [8], result: { released: 1, receipts: [{ line_no: 8, paid: true }] } });
    const payments = store.payments(id);
    expect(payments.map((p) => p.line_no)).toEqual([8]);
    expect(store.approvals(id).map(({ tool, status, thread_id, args_json }) => ({ tool, status, thread_id, args_json }))).toEqual([{ tool: 'release_payment_batch', status: 'used', thread_id: 'manual-override', args_json: '{"line_nos":[8]}' }]);

    expect((await fetch(`${base}/api/runs/${id}/overrides/8`, { method: 'DELETE' })).status).toBe(409); // paid
    expect((await post(`/api/runs/${id}/overrides/release`, { confirm: true })).status).toBe(400); // nothing left

    const csv = await (await fetch(`${base}/api/runs/${id}/audit.csv`)).text();
    const [head, ...rows] = csv.replace(/^﻿/, '').trim().split('\r\n');
    const cols = head!.split(',');
    const line8 = rows.find((r) => r.split(',')[cols.indexOf('line_no')] === '8')!;
    expect(line8).toContain('Called the vendor on the number in the vendor master.');
    expect(cols.slice(cols.indexOf('override_reason'), cols.indexOf('override_at') + 1)).toEqual(['override_reason', 'override_by', 'override_at']);
    expect(line8).toContain(',Called the vendor on the number in the vendor master.,Asha,');
  });

  it('can be undone before payment, and then nothing is paid', async () => {
    const id = newRun();
    await override(id, 8);
    expect((await fetch(`${base}/api/runs/${id}/overrides/8`, { method: 'DELETE' })).status).toBe(200);
    expect((await fetch(`${base}/api/runs/${id}/overrides/8`, { method: 'DELETE' })).status).toBe(404);
    expect((await post(`/api/runs/${id}/overrides/release`, { confirm: true })).status).toBe(400);
    expect(store.payments(id)).toHaveLength(0);
    expect(store.overrides(id)).toHaveLength(1); // kept for the audit trail
  });

  it('closes its approval when the bank refuses, so it cannot pay later', async () => {
    const id = newRun();
    await override(id, 8);
    // Another run pays the same invoice first (after a mock-bank reset, so earlier tests do not count).
    store.voidPayments();
    const other = newRun();
    const l8 = runChecks(loadInputs(files)).lines.find((l) => l.line_no === 8)!;
    store.addPayment({ receipt_id: 'PAY-X', run_id: other, batch_id: 'PRB-2026-W51-83', line_no: 8, vendor_id: l8.vendor_id, invoice_no: l8.invoice_no, amount_paise: l8.amount, bank_account: '1', ifsc: 'I', approval_id: 'a' });
    const res = await post(`/api/runs/${id}/overrides/release`, { confirm: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/already paid in an earlier run/);
    expect(store.approvals(id).map((a) => a.status)).toEqual(['rejected']);
    expect(store.payments(id)).toHaveLength(0);
  });
});
