/** bank-mock: the consequential tools. Both require a matching approved approval row. */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { formatInr, normInvoice, validateDraft, verificationMessageProblem } from '@prg/engine';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { fail, text, type McpEndpointDef, type McpToolDef } from './http.ts';
import type { RunRow } from './db.ts';
import type { RunContext } from './context.ts';
import { mockRail, type PayoutRail } from './rails.ts';
import { PAGE_CHARS } from './view.ts';

const id = (prefix: string): string => `${prefix}-${randomBytes(4).toString('hex').toUpperCase()}`;

export const BANK_TOOLS = ['release_payment_batch', 'send_vendor_verification_request'] as const;

export interface BankEndpoint extends McpEndpointDef {
  /** Invoke the same checked release path without exposing a separate API payment workflow. */
  release(run: RunRow, lineNos: number[]): Promise<CallToolResult>;
}

export function bankEndpoint(rc: RunContext, rail: PayoutRail = mockRail): BankEndpoint {
  /** vendor|invoice keys a release call is paying right now (the rail call is async). */
  const inFlight = new Set<string>();
  /** Practice runs only ever clash with themselves; real runs share one key space. */
  const invoiceKey = (run: RunRow, l: { vendor_id: string; invoice_no: string }): string => `${run.practice ? `practice:${run.id}` : 'real'}|${l.vendor_id}|${normInvoice(l.invoice_no)}`;
  const guard = (fn: McpToolDef['handler']): McpToolDef['handler'] => async (args, ctx) => {
    try { return await fn(args, ctx); } catch (err) { return fail(err instanceof Error ? err.message : String(err)); }
  };

  /**
   * Every check before money moves: no C1 stop, no duplicates, only RELEASE lines (or REVIEW lines a person
   * overrode with a reason), not already paid here or in another run, not being paid right now, and an
   * approved, unused approval for exactly these lines.
   */
  async function releaseLines(run: RunRow, lineNos: number[]): Promise<CallToolResult> {
    const results = rc.results(run.id);
    if (results.stop) return fail(`Refused: the run is stopped (C1). ${results.stop.reason}`);
    const file = rc.store.bankFile(run.id);
    if (file) return fail(`Refused: the bank file ${file.file_name} was generated for this run, so the run is locked. Nothing was paid.`);
    if (!lineNos.length) return fail('Refused: no lines given. Nothing was paid.');
    if (new Set(lineNos).size !== lineNos.length) return fail('Refused: line_nos contains duplicates.');
    const byNo = new Map(results.lines.map((l) => [l.line_no, l]));
    const overridden = rc.store.activeOverrides(run.id);
    const payable = (n: number): boolean => { const o = byNo.get(n)?.outcome; return o === 'RELEASE' || (o === 'REVIEW' && overridden.has(n)); };
    const bad = lineNos.filter((n) => !payable(n));
    if (bad.length) {
      return fail(`Refused: only RELEASE lines, or REVIEW lines a person has overridden, can be paid. Not releasable: ${bad.map((n) => `line ${n} (${byNo.get(n)?.outcome ?? 'not in batch'})`).join(', ')}. Nothing was paid.`);
    }
    const paid = new Set(rc.store.payments(run.id).map((p) => p.line_no));
    const again = lineNos.filter((n) => paid.has(n));
    if (again.length) return fail(`Refused: already paid in this run: lines ${again.join(', ')}. Nothing was paid.`);
    const { ds } = rc.load(run.id);
    const lines = lineNos.map((n) => ds.batch.find((x) => x.line_no === n)!);
    // Another run may have paid the same invoice after this run was checked.
    const prior = new Map(rc.store.priorPayments(run.id).map((p) => [`${p.vendor_id}|${normInvoice(p.invoice_no)}`, p]));
    const repeats = lines.flatMap((l) => { const p = prior.get(`${l.vendor_id}|${normInvoice(l.invoice_no)}`); return p ? [`line ${l.line_no} (${l.invoice_no}, receipt ${p.receipt_id})`] : []; });
    const busy = lines.filter((l) => inFlight.has(invoiceKey(run, l))).map((l) => `line ${l.line_no} (${l.invoice_no})`);
    if (busy.length) return fail(`Refused: another run is paying the same invoice right now: ${busy.join(', ')}. Nothing was paid. Call run_checks again to get the updated outcomes.`);
    if (repeats.length) return fail(`Refused: already paid in an earlier run: ${repeats.join(', ')}. Nothing was paid. Call run_checks again to get the updated outcomes.`);
    const approvalId = rc.store.consumeApproval(run.id, 'release_payment_batch', { line_nos: lineNos });
    if (!approvalId) return fail('Refused: no human approval on record for exactly these lines. Nothing was paid.');
    // Hold these invoices while the rail is paying, so a concurrent run cannot pay them in the meantime.
    lines.forEach((l) => inFlight.add(invoiceKey(run, l)));
    let outcome;
    try {
      outcome = await rail.pay(run.id, results.batch_id, lines.map((l) => ({ line_no: l.line_no, vendor_id: l.vendor_id, vendor_name: byNo.get(l.line_no)?.vendor_name || l.vendor_id, invoice_no: l.invoice_no, amount_paise: l.amount })));
    } finally {
      lines.forEach((l) => inFlight.delete(invoiceKey(run, l)));
    }
    const record = rc.store.db.prepare('INSERT INTO payout_rail_records VALUES (?, ?, ?, ?, ?, ?)');
    const receipts = rc.store.db.transaction(() => outcome.map((o) => {
      const l = lines.find((x) => x.line_no === o.line_no)!;
      if (o.paid) {
        rc.store.addPayment({ receipt_id: o.receipt_id, run_id: run.id, batch_id: results.batch_id, line_no: l.line_no, vendor_id: l.vendor_id, invoice_no: l.invoice_no, amount_paise: l.amount, bank_account: l.bank_account, ifsc: l.ifsc, approval_id: approvalId });
        record.run(o.receipt_id, rail.name, o.status, o.rail_ref ?? null, o.utr ?? null, o.detail ?? null);
      }
      return { line_no: o.line_no, vendor_id: l.vendor_id, amount: formatInr(l.amount), paid: o.paid, receipt_id: o.paid ? o.receipt_id : undefined, status: o.status, ...(o.rail_ref ? { rail_ref: o.rail_ref } : {}), ...(o.utr ? { utr: o.utr } : {}), ...(o.detail ? { detail: o.detail } : {}) };
    }))();
    const paidRows = receipts.filter((r) => r.paid);
    const total = paidRows.reduce((s, r) => s + (byNo.get(r.line_no)?.amount ?? 0), 0);
    const notPaid = receipts.filter((r) => !r.paid).map((r) => r.line_no);
    // A large batch gets one short line per receipt, so the result stays under TrueForge's tool-response limit.
    const compact = JSON.stringify(receipts).length > PAGE_CHARS;
    const shown = compact
      ? receipts.map((r) => `line ${r.line_no}: ${r.paid ? `${r.receipt_id ?? ''} ` : 'not paid '}${r.status}${r.utr ? ` UTR ${r.utr}` : ''}${!r.paid && r.detail ? ` (${r.detail.slice(0, 120)})` : ''}`)
      : receipts;
    return text({ rail: rail.name, released: paidRows.length, total: formatInr(total), ...(notPaid.length ? { not_paid_lines: notPaid } : {}), receipts: shown });
  }

  const release: McpToolDef = {
    name: 'release_payment_batch',
    description: `Release (pay) the given batch lines through the ${rail.name === 'mock' ? 'mock bank' : 'Cashfree Payouts sandbox (test money only)'}. Requires human approval. Only lines whose outcome is RELEASE in the latest run_checks result are accepted, plus REVIEW lines that the human reviewer chose to release anyway in the app; never an invoice already paid in another run; anything else (HOLD, STOP, other REVIEW lines) is refused. Returns one receipt per line with its payout status; lines the rail did not pay are listed as not paid.`,
    inputSchema: { line_nos: z.array(z.number().int()).min(1) },
    annotations: { readOnlyHint: false, destructiveHint: true },
    handler: guard(async (a, ctx) => releaseLines(rc.run(ctx), (a.line_nos as number[]) ?? [])),
  };

  const verify: McpToolDef = {
    name: 'send_vendor_verification_request',
    description: "Send a verification request to a held or reviewed vendor through the mock outbox, addressed to the vendor master's email domain (never to the sender of a suspicious email). Requires human approval. The message must pass validate_draft, and must not contain links or email addresses other than the vendor's own domain.",
    inputSchema: { vendor_id: z.string(), message: z.string().min(1).max(4000) },
    annotations: { readOnlyHint: false, destructiveHint: true },
    handler: guard(async (a, ctx) => {
      const run = rc.run(ctx);
      const results = rc.results(run.id);
      const vid = String(a.vendor_id);
      const message = String(a.message);
      if (!results.lines.some((l) => l.vendor_id === vid && (l.outcome === 'HOLD' || l.outcome === 'REVIEW'))) {
        return fail(`Refused: vendor ${vid} has no HOLD or REVIEW line in this run.`);
      }
      const v = rc.load(run.id).ds.vendors.find((x) => x.vendor_id === vid);
      if (!v) return fail(`Refused: vendor ${vid} is not in the vendor master, so there is no trusted address to write to.`);
      const content = verificationMessageProblem(message, v.email_domain);
      if (content) return fail(content);
      const check = validateDraft(message, results);
      if (!check.ok) return fail(`Refused: the message contains figures not in the results: ${check.unknown.join(', ')}.`);
      const approvalId = rc.store.consumeApproval(run.id, 'send_vendor_verification_request', { vendor_id: vid, message });
      if (!approvalId) return fail('Refused: no human approval on record for this exact message. Nothing was sent.');
      const reqId = id('VER');
      rc.store.db.prepare('INSERT INTO mock_verification_requests VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(reqId, run.id, vid, v.email_domain, message, approvalId, new Date().toISOString());
      return text({ request_id: reqId, sent_to: `accounts@${v.email_domain}`, vendor_id: vid });
    }),
  };

  return { name: 'bank-mock', tools: [release, verify], release: (run, lineNos) => releaseLines(run, lineNos).catch((err: unknown) => fail(err instanceof Error ? err.message : String(err))) };
}
