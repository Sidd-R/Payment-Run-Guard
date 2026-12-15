/** bank-mock: the consequential tools. Both require a matching approved approval row. */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { formatInr, validateDraft } from '@prg/engine';
import { fail, text, type McpEndpointDef, type McpToolDef } from './http.ts';
import type { RunContext } from './context.ts';
import { mockRail, type PayoutRail } from './rails.ts';

const id = (prefix: string): string => `${prefix}-${randomBytes(4).toString('hex').toUpperCase()}`;

export const BANK_TOOLS = ['release_payment_batch', 'send_vendor_verification_request'] as const;

export function bankEndpoint(rc: RunContext, rail: PayoutRail = mockRail): McpEndpointDef {
  const guard = (fn: McpToolDef['handler']): McpToolDef['handler'] => async (args, ctx) => {
    try { return await fn(args, ctx); } catch (err) { return fail(err instanceof Error ? err.message : String(err)); }
  };

  const release: McpToolDef = {
    name: 'release_payment_batch',
    description: `Release (pay) the given batch lines through the ${rail.name === 'mock' ? 'mock bank' : 'Cashfree Payouts sandbox (test money only)'}. Requires human approval. Only lines whose outcome is RELEASE in the latest run_checks result are accepted, plus REVIEW lines that the human reviewer chose to release anyway in the app; anything else (HOLD, STOP, other REVIEW lines) is refused. Returns one receipt per line with its payout status; lines the rail did not pay are listed as not paid.`,
    inputSchema: { line_nos: z.array(z.number().int()).min(1) },
    annotations: { readOnlyHint: false, destructiveHint: true },
    handler: guard(async (a, ctx) => {
      const run = rc.run(ctx);
      const results = rc.results(run.id);
      const lineNos = (a.line_nos as number[]) ?? [];
      if (results.stop) return fail(`Refused: the run is stopped (C1). ${results.stop.reason}`);
      if (new Set(lineNos).size !== lineNos.length) return fail('Refused: line_nos contains duplicates.');
      const byNo = new Map(results.lines.map((l) => [l.line_no, l]));
      // A REVIEW line is payable only if a human chose "Release anyway" for it in the app (never set by the model).
      const overridden = new Set(rc.store.overrides(run.id).map((o) => o.line_no));
      const payable = (n: number): boolean => byNo.get(n)?.outcome === 'RELEASE' || (byNo.get(n)?.outcome === 'REVIEW' && overridden.has(n));
      const bad = lineNos.filter((n) => !payable(n));
      if (bad.length) {
        return fail(`Refused: only RELEASE lines, and REVIEW lines a reviewer chose to release anyway in the app, can be paid. Not releasable: ${bad.map((n) => `line ${n} (${byNo.get(n)?.outcome ?? 'not in batch'})`).join(', ')}. Nothing was paid.`);
      }
      const paid = new Set(rc.store.payments(run.id).map((p) => p.line_no));
      const again = lineNos.filter((n) => paid.has(n));
      if (again.length) return fail(`Refused: already paid in this run: lines ${again.join(', ')}. Nothing was paid.`);
      const approvalId = rc.store.consumeApproval(run.id, 'release_payment_batch', { line_nos: lineNos });
      if (!approvalId) return fail('Refused: no human approval on record for exactly these lines. Nothing was paid.');
      const { ds } = rc.load(run.id);
      const lines = lineNos.map((n) => {
        const l = ds.batch.find((x) => x.line_no === n)!;
        return { src: l, payout: { line_no: n, vendor_id: l.vendor_id, vendor_name: byNo.get(n)?.vendor_name || l.vendor_id, invoice_no: l.invoice_no, amount_paise: l.amount } };
      });
      const outcome = await rail.pay(run.id, results.batch_id, lines.map((x) => x.payout));
      const insert = rc.store.db.prepare('INSERT INTO mock_payments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      const record = rc.store.db.prepare('INSERT INTO payout_rail_records VALUES (?, ?, ?, ?, ?, ?)');
      const receipts = rc.store.db.transaction(() => outcome.map((o) => {
        const l = lines.find((x) => x.payout.line_no === o.line_no)!.src;
        if (o.paid) {
          insert.run(o.receipt_id, run.id, results.batch_id, o.line_no, l.vendor_id, l.amount, l.bank_account, l.ifsc, approvalId, new Date().toISOString());
          record.run(o.receipt_id, rail.name, o.status, o.rail_ref ?? null, o.utr ?? null, o.detail ?? null);
        }
        return { line_no: o.line_no, vendor_id: l.vendor_id, amount: formatInr(l.amount), paid: o.paid, receipt_id: o.paid ? o.receipt_id : undefined, status: o.status, ...(o.rail_ref ? { rail_ref: o.rail_ref } : {}), ...(o.utr ? { utr: o.utr } : {}), ...(o.detail ? { detail: o.detail } : {}) };
      }))();
      const paidRows = receipts.filter((r) => r.paid);
      const total = paidRows.reduce((s, r) => s + (byNo.get(r.line_no)?.amount ?? 0), 0);
      const notPaid = receipts.filter((r) => !r.paid).map((r) => r.line_no);
      return text({ rail: rail.name, released: paidRows.length, total: formatInr(total), ...(notPaid.length ? { not_paid_lines: notPaid } : {}), receipts });
    }),
  };

  const verify: McpToolDef = {
    name: 'send_vendor_verification_request',
    description: "Send a verification request to a held or reviewed vendor through the mock outbox, addressed to the vendor master's email domain (never to the sender of a suspicious email). Requires human approval. The message must pass validate_draft.",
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

  return { name: 'bank-mock', tools: [release, verify] };
}
