import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { loadInputs, runChecks } from '@prg/engine';
import { Store } from '@prg/mcp';
import { createApp } from '../src/app.ts';
import { config, ROOT } from '../src/config.ts';
import { readCaseDir } from '../../../scripts/caseio.ts';
import type { RunManager } from '../src/runner.ts';

let server: Server;
let base: string;
const store = new Store(':memory:');
const started: string[] = [];
const bus = new EventEmitter();
const runner = {
  bus,
  start: async (id: string) => { started.push(id); },
  isLive: () => false,
  sessionUrl: (s: string) => `http://tf/sessions/${s}`,
  decide: async () => { throw new Error('approval not found'); },
  answer: async () => undefined,
  cancel: async () => undefined,
} as unknown as RunManager;

beforeAll(async () => {
  const cfg = { ...config, dataDir: mkdtempSync(join(tmpdir(), 'prg-api-')) };
  const tf = { healthy: async () => false } as never;
  server = createApp({ store, runner, tf, cfg, mcpUrl: 'http://127.0.0.1:1/ap-mcp/mcp' }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });

describe('API', () => {
  it('reports health', async () => {
    const h = await (await fetch(`${base}/api/health`)).json();
    expect(h).toMatchObject({ server: 'ok', trueforge: 'down', mcp: 'down' });
  });

  it('lists samples without their expected answers', async () => {
    const s = await (await fetch(`${base}/api/samples`)).json();
    expect(s.samples.map((x: any) => x.name)).toEqual(['hard-1', 'hard-2', 'normal', 'unusual']);
    const f = await (await fetch(`${base}/api/samples/hard-1/files`)).json();
    expect(Object.keys(f.files)).toContain('emails/02_bank_change.txt');
    expect(Object.keys(f.files)).not.toContain('expected.json');
    expect((await fetch(`${base}/api/samples/..%2F..%2Fetc/files`)).status).toBe(404);
  });

  it('starts a run from a sample and hides the run token', async () => {
    const res = await fetch(`${base}/api/runs/from-sample/normal`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(201);
    const { id } = await res.json();
    expect(started).toContain(id);
    const detail = await (await fetch(`${base}/api/runs/${id}`)).json();
    expect(detail.run.instruction).toMatch(/^Review this payment batch/);
    expect(detail.run.run_token).toBeUndefined();
    expect(detail.run.practice).toBe(1); // samples always run as practice
    expect(detail.files.map((f: any) => f.filename)).toContain('payment_batch.csv');
    const list = await (await fetch(`${base}/api/runs`)).json();
    expect(list.runs[0].id).toBe(id);
    const file = await (await fetch(`${base}/api/runs/${id}/file?name=payment_batch.csv`)).text();
    expect(file.split(/\r?\n/)[0]).toBe('line_no,vendor_id,vendor_name,invoice_no,invoice_date,amount,bank_account,ifsc');
  });

  it('accepts multipart uploads with emails.zip', async () => {
    const sample = (await (await fetch(`${base}/api/samples/hard-1/files`)).json()).files as Record<string, string>;
    const form = new FormData();
    form.append('payment_batch', new Blob([sample['payment_batch.csv']!]), 'payment_batch.csv');
    form.append('batch_control', new Blob([sample['batch_control.json']!]), 'batch_control.json');
    form.append('vendor_master', new Blob([sample['vendor_master.csv']!]), 'vendor_master.csv');
    form.append('payment_history', new Blob([sample['payment_history.csv']!]), 'payment_history.csv');
    const zip = zipSync({ 'mail/02_bank_change.txt': strToU8(sample['emails/02_bank_change.txt']!) });
    form.append('emails', new Blob([zip]), 'emails.zip');
    const res = await fetch(`${base}/api/runs`, { method: 'POST', body: form });
    expect(res.status).toBe(201);
    const { id } = await res.json();
    const detail = await (await fetch(`${base}/api/runs/${id}`)).json();
    expect(detail.files.map((f: any) => f.filename)).toContain('emails/02_bank_change.txt');
  });

  it('rejects invalid uploads with row-specific issues and creates no run', async () => {
    const before = store.listRuns().length;
    const form = new FormData();
    form.append('payment_batch', new Blob(['line_no,vendor_id\n1,V1\n']), 'payment_batch.csv');
    const res = await fetch(`${base}/api/runs`, { method: 'POST', body: form });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.issues.some((i: any) => i.file === 'payment_batch.csv' && i.row === 1)).toBe(true);
    expect(body.issues.some((i: any) => i.file === 'vendor_master.csv' && /missing/.test(i.message))).toBe(true);
    expect(store.listRuns().length).toBe(before);
  });

  it('replays stored events over SSE', async () => {
    const id = store.listRuns()[0]!.id;
    store.addEvent(id, 'prg.status', { status: 'running' });
    store.addEvent(id, 'turn.created', { turn_id: 't1' });
    const ctrl = new AbortController();
    const res = await fetch(`${base}/api/runs/${id}/events`, { signal: ctrl.signal });
    const reader = res.body!.getReader();
    let text = '';
    while (!text.includes('event: replayed')) text += new TextDecoder().decode((await reader.read()).value);
    ctrl.abort();
    expect(text).toContain('"type":"prg.status"');
    expect(text).toContain('"type":"turn.created"');
  });

  it('validates approval decisions', async () => {
    const id = store.listRuns()[0]!.id;
    const bad = await fetch(`${base}/api/runs/${id}/approvals/x`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"decision":"maybe"}' });
    expect(bad.status).toBe(400);
    const unknown = await fetch(`${base}/api/runs/${id}/approvals/x`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"decision":"approve"}' });
    expect(unknown.status).toBe(409);
  });

  it('serves the dashboard and the audit CSV; there is no mock-bank reset', async () => {
    const id = store.listRuns()[0]!.id;
    expect(store.getRun(id)!.practice).toBe(0); // an upload is real unless practice is ticked
    store.saveResults(id, runChecks(loadInputs(readCaseDir(join(ROOT, 'samples', 'hard-1')))));
    store.addPayment({ receipt_id: 'PAY-T', run_id: id, batch_id: 'PRB-2026-W51-83', line_no: 2, vendor_id: 'V102', invoice_no: 'KP/25-26/0201', amount_paise: 11_336_286, bank_account: '1', ifsc: 'I', approval_id: 'a' });
    const dash = await (await fetch(`${base}/api/dashboard`)).json();
    expect(dash.batches).toHaveLength(1);
    expect(dash.batches[0].practice).toBe(false);
    expect(dash.vendors[0]).toMatchObject({ name: 'Acme Traders', risk: { score: 25, level: 'medium', history: [{ batch_id: 'PRB-2026-W51-83', run_id: id, codes: ['R5', 'R9'], points: 25 }] } });
    expect(dash.totals.released).toEqual({ count: 1, amount: 11_336_286 });
    expect(dash.totals.held).toEqual({ count: 3, amount: 64_011_666 });

    const csv = await fetch(`${base}/api/runs/${id}/audit.csv`);
    expect(csv.headers.get('content-type')).toMatch(/^text\/csv/);
    expect(csv.headers.get('content-disposition')).toMatch(/attachment; filename="?PRB-2026-W51-83-.{8}-audit\.csv"?/);
    const text = await csv.text();
    expect(text.split('\r\n')).toHaveLength(14); // header + 12 lines + final newline
    expect(text).toContain('PAY-T');
    expect((await fetch(`${base}/api/runs/nope/audit.csv`)).status).toBe(404);
    const detail = await (await fetch(`${base}/api/runs/${id}`)).json();
    expect(detail.vendor_risk).toEqual({}); // this batch's own flags are not history

    const reset = await fetch(`${base}/api/bank/reset`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"confirm":true}' });
    expect(reset.status).toBe(404);
    expect(store.livePaymentCount()).toBe(1);
  });

  it('starts an upload as a practice run when asked, and a sample upload always as practice', async () => {
    const sample = (await (await fetch(`${base}/api/samples/normal/files`)).json()).files as Record<string, string>;
    const upload = async (fields: Record<string, string>): Promise<number> => {
      const form = new FormData();
      for (const [k, f] of [['payment_batch', 'payment_batch.csv'], ['batch_control', 'batch_control.json'], ['vendor_master', 'vendor_master.csv'], ['payment_history', 'payment_history.csv']] as const) form.append(k, new Blob([sample[f]!]), f);
      for (const [k, v] of Object.entries(fields)) form.append(k, v);
      const { id } = await (await fetch(`${base}/api/runs`, { method: 'POST', body: form })).json();
      return store.getRun(id)!.practice;
    };
    expect(await upload({ practice: 'true' })).toBe(1);
    expect(await upload({ practice: 'false' })).toBe(0);
    expect(await upload({ input_name: 'sample: normal' })).toBe(1);
  });
});
