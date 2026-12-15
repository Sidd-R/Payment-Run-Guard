import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { readCaseDir } from '../../../scripts/caseio.ts';
import { apEndpoint, bankEndpoint, RunContext, startMcpServer, Store, type PayoutRail, type RunningMcpServer } from '../src/index.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TOKEN = 'static-test-token';
let store: Store;
let server: RunningMcpServer;
const tmp = mkdtempSync(join(tmpdir(), 'prg-mcp-'));

function makeRun(files: Record<string, string>): { runId: string; token: string } {
  const runId = randomUUID();
  const token = randomUUID();
  store.createRun({ id: runId, instruction: 'test', input_name: 'test', run_token: token, model: null });
  for (const [name, content] of Object.entries(files)) {
    const path = join(tmp, runId, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    store.addFile(runId, name.startsWith('emails/') ? 'email' : name, name, createHash('sha256').update(content).digest('hex'), path);
  }
  return { runId, token };
}

async function client(endpoint: string, runToken?: string, bearer = TOKEN): Promise<Client> {
  const headers: Record<string, string> = { Authorization: `Bearer ${bearer}` };
  if (runToken) headers['X-Run-Token'] = runToken;
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(server.urlFor(endpoint)), { requestInit: { headers } }));
  return c;
}

async function call(c: Client, name: string, args: Record<string, unknown> = {}): Promise<{ error: boolean; body: any }> {
  const r = await c.callTool({ name, arguments: args });
  const t = (r.content as Array<{ text: string }>)[0]?.text ?? '';
  let body: unknown = t;
  try { body = JSON.parse(t); } catch { /* plain text */ }
  return { error: Boolean(r.isError), body };
}

function approve(runId: string, tool: string, args: unknown): void {
  const id = randomUUID();
  store.addApproval({ id, run_id: runId, turn_id: 't', thread_id: 'main', tool_call_id: id, tool, args_json: JSON.stringify(args) });
  store.decideApproval(id, 'approved');
}

beforeAll(async () => {
  store = new Store(':memory:');
  const rc = new RunContext(store);
  server = await startMcpServer({ port: 0, token: TOKEN, endpoints: [apEndpoint(rc), bankEndpoint(rc)] });
});
afterAll(async () => { await server.close(); });

describe('MCP server', () => {
  it('binds to 127.0.0.1 and rejects a wrong bearer token', async () => {
    expect(server.urlFor('ap-mcp')).toMatch(/^http:\/\/127\.0\.0\.1:/);
    const res = await fetch(server.urlFor('ap-mcp'), { method: 'POST', headers: { Authorization: 'Bearer nope', 'Content-Type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(401);
    await expect(client('ap-mcp', undefined, 'wrong')).rejects.toThrow();
  });
  it('lists the tools', async () => {
    const ap = await client('ap-mcp');
    expect((await ap.listTools()).tools.map((t) => t.name).sort()).toEqual(['check_domain', 'load_inputs', 'read_vendor_emails', 'run_checks', 'save_investigator_note', 'validate_draft']);
    const bank = await client('bank-mock');
    expect((await bank.listTools()).tools.map((t) => t.name).sort()).toEqual(['release_payment_batch', 'send_vendor_verification_request']);
  });
  it('refuses calls without a known run token', async () => {
    const r = await call(await client('ap-mcp', 'not-a-run'), 'load_inputs');
    expect(r.error).toBe(true);
    expect(r.body).toMatch(/not linked/);
  });
});

describe('hard-1 sample end to end through the tools', () => {
  let ap: Client; let bank: Client; let runId: string; let datasetId: string; let checks: any;
  beforeAll(async () => {
    const run = makeRun(readCaseDir(join(ROOT, 'samples', 'hard-1')));
    runId = run.runId;
    ap = await client('ap-mcp', run.token);
    bank = await client('bank-mock', run.token);
  });

  it('loads and checks', async () => {
    const loaded = await call(ap, 'load_inputs');
    expect(loaded.error).toBe(false);
    datasetId = loaded.body.dataset_id;
    expect(loaded.body.rows.payment_batch).toBe(12);
    checks = (await call(ap, 'run_checks', { dataset_id: datasetId })).body;
    const acme = checks.flagged_lines.find((l: any) => l.line_no === 1);
    expect(acme.codes).toEqual(['R5', 'R9']);
    expect(acme.amount).toBe('₹4,20,000');
    expect(acme.reasons[1].refs).toContain('emails/02_bank_change.txt:1#From');
    expect(checks.vendors_to_investigate).toContain('V101');
    expect(checks.releasable_line_nos).not.toContain(1);
  });
  it('rejects an unknown dataset id', async () => {
    expect((await call(ap, 'run_checks', { dataset_id: 'ds_bogus' })).error).toBe(true);
  });
  it('reads vendor emails with code-computed domain distance', async () => {
    const r = (await call(ap, 'read_vendor_emails', { vendor_id: 'V101' })).body;
    expect(r.emails[0]).toMatchObject({ file: 'emails/02_bank_change.txt', from_domain: 'acme-traders.co', domain_edit_distance: 1 });
    expect((await call(ap, 'check_domain', { vendor_id: 'V101', from_domain: 'acme-traders.co' })).body.verdict).toBe('lookalike');
  });
  it('validates drafts against the results', async () => {
    expect((await call(ap, 'validate_draft', { kind: 'summary', text: 'Held ₹4,20,000 on line 1.' })).body).toEqual({ ok: true });
    expect(JSON.parse(store.getRun(runId)!.summary_json!).text).toContain('₹4,20,000');
    expect((await call(ap, 'validate_draft', { kind: 'summary', text: 'Held ₹4,21,000.' })).body.ok).toBe(false);
  });
  it('refuses to release without approval', async () => {
    const r = await call(bank, 'release_payment_batch', { line_nos: checks.releasable_line_nos });
    expect(r.error).toBe(true);
    expect(r.body).toMatch(/no human approval/);
    expect(store.payments(runId)).toHaveLength(0);
  });
  it('refuses a held line even when it was approved', async () => {
    approve(runId, 'release_payment_batch', { line_nos: [1, 2] });
    const r = await call(bank, 'release_payment_batch', { line_nos: [1, 2] });
    expect(r.body).toMatch(/line 1 \(HOLD\)/);
    expect(store.payments(runId)).toHaveLength(0);
  });
  it('refuses when approved lines differ from the call', async () => {
    approve(runId, 'release_payment_batch', { line_nos: [2] });
    expect((await call(bank, 'release_payment_batch', { line_nos: [2, 4] })).error).toBe(true);
  });
  it('releases exactly the approved clean lines once, with receipts', async () => {
    const lines = [...checks.releasable_line_nos].reverse();
    approve(runId, 'release_payment_batch', { line_nos: checks.releasable_line_nos });
    const r = await call(bank, 'release_payment_batch', { line_nos: lines });
    expect(r.error).toBe(false);
    expect(r.body.receipts).toHaveLength(lines.length);
    expect(r.body.receipts[0].receipt_id).toMatch(/^PAY-/);
    expect(store.payments(runId)).toHaveLength(lines.length);
    expect((await call(bank, 'release_payment_batch', { line_nos: lines })).error).toBe(true);
  });
  it('pays a REVIEW line only after a human "release anyway" override plus approval, and never a HOLD line', async () => {
    const review = checks.flagged_lines.find((l: any) => l.outcome === 'REVIEW').line_no as number;
    approve(runId, 'release_payment_batch', { line_nos: [review] });
    expect((await call(bank, 'release_payment_batch', { line_nos: [review] })).body).toContain(`line ${review} (REVIEW)`);
    store.addOverrides(runId, [1], 'trying to force a held line');
    approve(runId, 'release_payment_batch', { line_nos: [1] });
    expect((await call(bank, 'release_payment_batch', { line_nos: [1] })).body).toMatch(/line 1 \(HOLD\)/);
    store.addOverrides(runId, [review], 'Checked with the vendor: a separate invoice');
    const r = await call(bank, 'release_payment_batch', { line_nos: [review] });
    expect(r.error).toBe(false);
    expect(store.payments(runId).map((p) => p.line_no)).toContain(review);
    expect(store.payments(runId).map((p) => p.line_no)).not.toContain(1);
  });
  it('sends a verification request to the master domain only after approval', async () => {
    const message = 'Please confirm the bank account change made on 2026-12-13 for the ₹4,20,000 payment on line 1.';
    expect((await call(bank, 'send_vendor_verification_request', { vendor_id: 'V101', message })).error).toBe(true);
    approve(runId, 'send_vendor_verification_request', { vendor_id: 'V101', message });
    const r = await call(bank, 'send_vendor_verification_request', { vendor_id: 'V101', message });
    expect(r.body.sent_to).toBe('accounts@acmetraders.co');
    approve(runId, 'send_vendor_verification_request', { vendor_id: 'V102', message: 'x' });
    expect((await call(bank, 'send_vendor_verification_request', { vendor_id: 'V102', message: 'x' })).body).toMatch(/no HOLD or REVIEW/);
  });
});

describe('stops and validation failures', () => {
  it('refuses any release on a C1 stop', async () => {
    const run = makeRun(readCaseDir(join(ROOT, 'samples', 'hard-2')));
    const ap = await client('ap-mcp', run.token);
    const bank = await client('bank-mock', run.token);
    const ds = (await call(ap, 'load_inputs')).body.dataset_id;
    const checks = (await call(ap, 'run_checks', { dataset_id: ds })).body;
    expect(checks.stop.difference).toBe('₹1');
    approve(run.runId, 'release_payment_batch', { line_nos: [3] });
    expect((await call(bank, 'release_payment_batch', { line_nos: [3] })).body).toMatch(/stopped \(C1\)/);
  });
  it('reports row-specific validation problems', async () => {
    const files = readCaseDir(join(ROOT, 'samples', 'normal'));
    files['payment_batch.csv'] = files['payment_batch.csv']!.replace(/\n2,/, '\nX,');
    const run = makeRun(files);
    const r = await call(await client('ap-mcp', run.token), 'load_inputs');
    expect(r.error).toBe(true);
    expect(r.body).toMatch(/payment_batch.csv row 3 line_no: "X" is not a whole number/);
  });
});

describe('payout rail outcomes', () => {
  it('records only the lines the rail paid, and lets an unpaid line be released again after a new approval', async () => {
    const run = makeRun(readCaseDir(join(ROOT, 'samples', 'hard-1')));
    const ap = await client('ap-mcp', run.token);
    const loaded = await call(ap, 'load_inputs');
    const checks = (await call(ap, 'run_checks', { dataset_id: loaded.body.dataset_id })).body;
    const lines: number[] = checks.releasable_line_nos;
    const failOnce = new Set([lines[0]]);
    const rail: PayoutRail = {
      name: 'cashfree-sandbox',
      pay: async (_r, _b, ls) => ls.map((l) => (failOnce.delete(l.line_no)
        ? { line_no: l.line_no, receipt_id: `PAY-F${l.line_no}`, paid: false, status: 'FAILED' }
        : { line_no: l.line_no, receipt_id: `PAY-OK${l.line_no}`, paid: true, status: 'RECEIVED', rail_ref: `cf${l.line_no}` })),
    };
    const release = bankEndpoint(new RunContext(store), rail).tools.find((t) => t.name === 'release_payment_batch')!;
    const ctx = { headers: { 'x-run-token': run.token } } as never;
    const body = (r: any): any => JSON.parse(r.content[0].text);

    approve(run.runId, 'release_payment_batch', { line_nos: lines });
    const first = body(await release.handler({ line_nos: lines }, ctx));
    expect(first.released).toBe(lines.length - 1);
    expect(first.not_paid_lines).toEqual([lines[0]]);
    expect(store.payments(run.runId).map((p) => p.line_no)).not.toContain(lines[0]);
    expect(store.payments(run.runId).find((p) => p.line_no === lines[1])).toMatchObject({ rail: 'cashfree-sandbox', status: 'RECEIVED', rail_ref: `cf${lines[1]}` });

    approve(run.runId, 'release_payment_batch', { line_nos: [lines[0]] });
    const retry = body(await release.handler({ line_nos: [lines[0]] }, ctx));
    expect(retry.released).toBe(1);
    expect(store.payments(run.runId)).toHaveLength(lines.length);
  });
});
