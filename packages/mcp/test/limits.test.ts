/**
 * Inputs at the documented limits (200 lines, 300 vendors, 2,000 history rows, 50 emails): every tool
 * result must stay under TrueForge's large-tool-response limit (24,000 characters), or the agent only
 * sees a 100-character preview.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { gstinCheckChar } from '@prg/engine';
import { apEndpoint, bankEndpoint, RunContext, Store, type McpToolDef } from '../src/index.ts';

const LIMIT = 24_000;
const tmp = mkdtempSync(join(tmpdir(), 'prg-limits-'));
let store: Store;
let tools: McpToolDef[];

beforeAll(() => {
  store = new Store(':memory:');
  const rc = new RunContext(store);
  tools = [...apEndpoint(rc).tools, ...bankEndpoint(rc).tools];
});

const gstin = (i: number): string => { const f = `27ABCDE${String(1000 + i)}F1Z`; return f + gstinCheckChar(f); };
const acct = (i: number): string => String(100000000000 + i);
const ifsc = (i: number): string => `HDFC0${String(i).padStart(6, '0')}`;
const rupees = (p: number): string => (p / 100).toFixed(2);

interface Line { v: number; inv: string; amt: number; acct?: string }
interface Spec { lines: Line[]; vendors: Array<{ i: number; gst?: string; changed?: string }>; history: Array<{ v: number; inv: string; amt: number; on: string }>; emails?: Record<string, string> }

function files(s: Spec): Record<string, string> {
  return {
    'payment_batch.csv': 'line_no,vendor_id,vendor_name,invoice_no,invoice_date,amount,bank_account,ifsc\n' +
      s.lines.map((l, k) => `${k + 1},V${l.v},Vendor ${l.v} Pvt Ltd,${l.inv},2026-12-01,${rupees(l.amt)},${l.acct ?? acct(l.v)},${ifsc(l.v)}`).join('\n'),
    'batch_control.json': JSON.stringify({ batch_id: 'PRB-LIMITS', payment_date: '2026-12-18', currency: 'INR', control_total: rupees(s.lines.reduce((t, l) => t + l.amt, 0)) }),
    'vendor_master.csv': 'vendor_id,name,gstin,email_domain,bank_account,ifsc,bank_changed_on,callback_verified,status\n' +
      s.vendors.map((v) => `V${v.i},Vendor ${v.i} Pvt Ltd,${v.gst ?? gstin(v.i)},vendor${v.i}.in,${acct(v.i)},${ifsc(v.i)},${v.changed ?? ''},false,active`).join('\n'),
    'payment_history.csv': 'vendor_id,invoice_no,amount,paid_on,utr\n' + s.history.map((h, k) => `V${h.v},${h.inv},${rupees(h.amt)},${h.on},UTR${String(k).padStart(10, '0')}`).join('\n'),
    ...s.emails,
  };
}

function makeRun(f: Record<string, string>): { runId: string; ctx: { headers: Record<string, string> } } {
  const runId = randomUUID();
  const token = randomUUID();
  store.createRun({ id: runId, instruction: 'limits', input_name: 'limits', run_token: token, model: null });
  for (const [name, content] of Object.entries(f)) {
    const p = join(tmp, runId, name);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
    store.addFile(runId, name.startsWith('emails/') ? 'email' : name, name, createHash('sha256').update(content).digest('hex'), p);
  }
  return { runId, ctx: { headers: { 'x-run-token': token } } };
}

async function call(ctx: object, name: string, args: Record<string, unknown> = {}): Promise<{ chars: number; error: boolean; body: any }> {
  const r = await tools.find((t) => t.name === name)!.handler(args, ctx as never);
  const t = (r.content as Array<{ text: string }>)[0]?.text ?? '';
  let body: unknown = t;
  try { body = JSON.parse(t); } catch { /* plain text */ }
  expect(t.length, `${name} result size`).toBeLessThanOrEqual(LIMIT);
  return { chars: t.length, error: Boolean(r.isError), body };
}

/** load_inputs, run_checks and every page of get_flagged_lines; returns the first result and all lines. */
async function checkAll(s: Spec): Promise<{ runId: string; ctx: object; first: any; lines: any[]; pages: number }> {
  const { runId, ctx } = makeRun(files(s));
  const id = (await call(ctx, 'load_inputs')).body.dataset_id as string;
  const first = (await call(ctx, 'run_checks', { dataset_id: id })).body;
  const lines = [...first.flagged_lines];
  let next = first.next_offset as number | null;
  let pages = 1;
  while (next !== null) {
    const p = (await call(ctx, 'get_flagged_lines', { dataset_id: id, offset: next })).body;
    lines.push(...p.flagged_lines);
    next = p.next_offset;
    pages++;
  }
  return { runId, ctx, first, lines, pages };
}

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);

describe('inputs at the limits', () => {
  it('pages 200 lines held on many rules, with at most 10 investigations and 5 verifications', async () => {
    const vendors = range(200).map((i) => ({ i, gst: i % 2 ? '27ABCDE1234F1Z0' : undefined, changed: '2026-12-10' }));
    const history = range(200).flatMap((v) => range(10).map((j) => ({ v, inv: j === 1 ? `INV-${v}` : `OLD-${v}-${j}`, amt: 100_000 + j, on: '2026-11-01' })));
    const emails = Object.fromEntries(range(50).map((e) => [`emails/${e}.txt`,
      `From: AR <ar@vendor${e * 4}.inn>\nTo: ap@buyer.example\nDate: 2026-12-10\nSubject: New bank details\n\nNew bank details for V${e * 4 - 3}, V${e * 4 - 2}, V${e * 4 - 1} and V${e * 4}. ${'Please hurry. '.repeat(60)}`]));
    const r = await checkAll({ lines: range(200).map((v) => ({ v, inv: `INV-${v}`, amt: 9_000_000 + v, acct: acct(900 + v) })), vendors, history, emails });
    expect(r.lines.map((l) => l.line_no)).toEqual(range(200));
    expect(r.first.large_run).toBe(true);
    expect(r.first.lines_by_code.R4).toHaveLength(200);
    expect(r.first.vendors_to_investigate).toHaveLength(10);
    expect(r.first.investigation_note).toMatch(/only the first 10/);
    expect(r.first.vendors_to_verify).toHaveLength(5);
    expect(r.first.verification_note).toMatch(/195 more vendors/);
    expect(r.pages).toBeLessThanOrEqual(8);
    const mail = await call(r.ctx, 'read_vendor_emails', { vendor_id: 'V1' });
    expect(mail.body.emails[0].domain_edit_distance).toBe(2);
  });

  it('keeps a pathological batch small: one invoice 200 times, already paid 2,000 times', async () => {
    const r = await checkAll({
      lines: range(200).map(() => ({ v: 1, inv: 'INV-1', amt: 9_000_000 })),
      vendors: [{ i: 1 }],
      history: range(2000).map(() => ({ v: 1, inv: 'INV-1', amt: 100_000, on: '2026-12-15' })),
    });
    expect(r.lines).toHaveLength(200);
    expect(r.lines.every((l) => l.outcome === 'HOLD')).toBe(true);
    expect(r.lines[0].notes).toContain('R1 matched 2000 times on this line; the first 3 are shown.');
    expect(JSON.stringify(store.latestResults(r.runId)).length).toBeLessThan(5_000_000);
  });

  it('releases 200 lines with a compact receipt list', async () => {
    const r = await checkAll({ lines: range(200).map((v) => ({ v, inv: `INV-${v}`, amt: 100_000 + v })), vendors: range(200).map((i) => ({ i })), history: [] });
    expect(r.first.releasable_line_nos).toEqual(range(200));
    const a = randomUUID();
    store.addApproval({ id: a, run_id: r.runId, turn_id: 't', thread_id: 'main', tool_call_id: a, tool: 'release_payment_batch', args_json: JSON.stringify({ line_nos: range(200) }) });
    store.decideApproval(a, 'approved');
    const rel = await call(r.ctx, 'release_payment_batch', { line_nos: range(200) });
    expect(rel.body.released).toBe(200);
    expect(rel.body.receipts[0]).toMatch(/^line 1: PAY-\S+ PAID$/);
  });

  it('pages 50 long emails about one vendor, lookalike sender first', async () => {
    const emails = Object.fromEntries(range(50).map((e) => [`emails/${e}.txt`,
      `From: AR <ar@${e === 50 ? 'vendor1.inn' : 'vendor1.in'}>\nTo: ap@buyer.example\nDate: 2026-12-10\nSubject: V1 invoice ${e}\n\nV1 here. ${'x'.repeat(10_000)}`]));
    const { ctx } = makeRun(files({ lines: [{ v: 1, inv: 'INV-1', amt: 100_000 }], vendors: [{ i: 1 }], history: [], emails }));
    const seen: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const p: any = (await call(ctx, 'read_vendor_emails', { vendor_id: 'V1', offset })).body;
      seen.push(...p.emails.map((e: any) => e.file));
      offset = p.next_offset;
    }
    expect(seen[0]).toBe('emails/50.txt');
    expect(new Set(seen).size).toBe(50);
  });

  it('lists the first 40 problems of an invalid upload and the total', async () => {
    const bad = (n: number, cols: number): string => range(n).map(() => Array(cols).fill('??').join(',')).join('\n');
    const { ctx } = makeRun({
      'payment_batch.csv': 'line_no,vendor_id,vendor_name,invoice_no,invoice_date,amount,bank_account,ifsc\n' + bad(250, 8),
      'batch_control.json': '{}',
      'vendor_master.csv': 'vendor_id,name,gstin,email_domain,bank_account,ifsc,bank_changed_on,callback_verified,status\n' + bad(350, 9),
      'payment_history.csv': 'vendor_id,invoice_no,amount,paid_on,utr\n' + bad(2100, 5),
    });
    const r = await call(ctx, 'load_inputs');
    expect(r.error).toBe(true);
    expect(r.body).toMatch(/the first 40 of \d+/);
    expect(r.body).toMatch(/more problems, all listed in the app/);
  });
});
