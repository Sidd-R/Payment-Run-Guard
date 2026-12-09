/** bank-mock: the consequential tools. Both require a matching approved approval row. */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { formatInr, validateDraft } from '@prg/engine';
import { fail, text, type McpEndpointDef, type McpToolDef } from './http.ts';
import type { RunContext } from './context.ts';

const id = (prefix: string): string => `${prefix}-${randomBytes(4).toString('hex').toUpperCase()}`;

export const BANK_TOOLS = ['release_payment_batch', 'send_vendor_verification_request'] as const;

export function bankEndpoint(rc: RunContext): McpEndpointDef {
  const guard = (fn: McpToolDef['handler']): McpToolDef['handler'] => async (args, ctx) => {
    try { return await fn(args, ctx); } catch (err) { return fail(err instanceof Error ? err.message : String(err)); }
  };

  const release: McpToolDef = {
    name: 'release_payment_batch',
    description: 'Release (pay) the given batch lines through the mock bank. Requires human approval. Only lines whose outcome is RELEASE in the latest run_checks result are accepted; anything else is refused. Returns one receipt id per line.',
    inputSchema: { line_nos: z.array(z.number().int()).min(1) },
    annotations: { readOnlyHint: false, destructiveHint: true },
    handler: guard(async (a, ctx) => {
      const run = rc.run(ctx);
      const results = rc.results(run.id);
      const lineNos = (a.line_nos as number[]) ?? [];
      if (results.stop) return fail(`Refused: the run is stopped (C1). ${results.stop.reason}`);
      if (new Set(lineNos).size !== lineNos.length) return fail('Refused: line_nos contains duplicates.');
      const byNo = new Map(results.lines.map((l) => [l.line_no, l]));
      const bad = lineNos.filter((n) => byNo.get(n)?.outcome !== 'RELEASE');
      if (bad.length) {
        return fail(`Refused: only RELEASE lines can be paid. Not releasable: ${bad.map((n) => `line ${n} (${byNo.get(n)?.outcome ?? 'not in batch'})`).join(', ')}. Nothing was paid.`);
      }
      const paid = new Set(rc.store.payments(run.id).map((p) => p.line_no));
      const again = lineNos.filter((n) => paid.has(n));
      if (again.length) return fail(`Refused: already paid in this run: lines ${again.join(', ')}. Nothing was paid.`);
      const approvalId = rc.store.consumeApproval(run.id, 'release_payment_batch', { line_nos: lineNos });
      if (!approvalId) return fail('Refused: no human approval on record for exactly these lines. Nothing was paid.');
      const { ds } = rc.load(run.id);
      const insert = rc.store.db.prepare('INSERT INTO mock_payments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      const receipts = rc.store.db.transaction(() => lineNos.map((n) => {
        const l = ds.batch.find((x) => x.line_no === n)!;
        const receipt = id('PAY');
        insert.run(receipt, run.id, results.batch_id, n, l.vendor_id, l.amount, l.bank_account, l.ifsc, approvalId, new Date().toISOString());
        return { line_no: n, vendor_id: l.vendor_id, amount: formatInr(l.amount), receipt_id: receipt };
      }))();
      const total = lineNos.reduce((s, n) => s + (byNo.get(n)?.amount ?? 0), 0);
      return text({ released: receipts.length, total: formatInr(total), receipts });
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
