import type { Results } from '@prg/engine';
import type { Approval, VerificationRequest } from './api';

/** Why a flagged vendor gets no verification email (checked in this order). */
const NO_EMAIL: Array<[string, string]> = [
  ['R1', 'Already paid before: drop the line. There is nothing to ask the vendor.'],
  ['R2', 'Entered twice in this batch: drop the extra line.'],
  ['R10', 'Already paid in an earlier run: drop the line.'],
  ['R7', 'Inactive or unknown vendor: fix the vendor master first.'],
  ['R4', 'Bank details differ from the vendor master: correct the batch line.'],
  ['R6', 'Invalid GSTIN: correct it in the vendor master.'],
  ['R3', 'Review only: you decide (Release anyway after the run).'],
  ['R8', 'Review only: you decide (Release anyway after the run).'],
];

export type EmailStatus = 'sent' | 'pending' | 'approved' | 'rejected' | 'next' | 'not_sent' | 'none';

export interface EmailPlanRow {
  vendor_id: string;
  name: string;
  lines: number[];
  codes: string[];
  status: EmailStatus;
  detail: string;
}

/**
 * One row per vendor with a HOLD or REVIEW line: whether a bank-detail verification email
 * goes to them (vendors held under R5 or R9, or any vendor the agent asked about) and where it stands.
 */
export function emailPlan(results: Results, approvals: Approval[], verifications: VerificationRequest[], live: boolean): EmailPlanRow[] {
  const vendors = new Map<string, { vendor_id: string; name: string; lines: number[]; codes: Set<string> }>();
  for (const l of results.lines) {
    if (l.outcome !== 'HOLD' && l.outcome !== 'REVIEW') continue;
    const v = vendors.get(l.vendor_id) ?? { vendor_id: l.vendor_id, name: l.vendor_name || l.vendor_id, lines: [], codes: new Set<string>() };
    v.lines.push(l.line_no);
    l.codes.forEach((c) => v.codes.add(c));
    vendors.set(l.vendor_id, v);
  }
  const asks = approvals.filter((a) => a.tool === 'send_vendor_verification_request');
  const rows = [...vendors.values()].map((v): EmailPlanRow => {
    const base = { vendor_id: v.vendor_id, name: v.name, lines: v.lines, codes: [...v.codes].sort() };
    const sent = verifications.find((x) => x.vendor_id === v.vendor_id);
    const mine = asks.filter((a) => String(a.args.vendor_id) === v.vendor_id);
    const emailed = v.codes.has('R5') || v.codes.has('R9') || mine.length > 0 || !!sent;
    if (!emailed) {
      const why = NO_EMAIL.find(([c]) => v.codes.has(c))?.[1] ?? 'No bank-detail risk to verify.';
      return { ...base, status: 'none', detail: why };
    }
    if (sent) return { ...base, status: 'sent', detail: `Sent ${sent.id} to accounts@${sent.to_domain}` };
    const last = mine[mine.length - 1];
    if (last?.status === 'pending') return { ...base, status: 'pending', detail: 'Waiting for your approval' };
    if (last?.status === 'approved' || last?.status === 'used') return { ...base, status: 'approved', detail: 'Approved, sending' };
    if (last?.status === 'rejected') return { ...base, status: 'rejected', detail: 'You rejected it: not sent' };
    return { ...base, status: live ? 'next' : 'not_sent', detail: live ? 'The agent will ask you next' : 'Not sent' };
  });
  const rank = (r: EmailPlanRow): number => (r.status === 'none' ? 1 : 0);
  return rows.sort((a, b) => rank(a) - rank(b) || a.lines[0]! - b.lines[0]!);
}
