/**
 * Audit export: one CSV row per payment line with its outcome, every reason and
 * its source refs, any manual review override, the release approval that covered it,
 * and the payment receipt.
 */
import { toRupeeString, type Results, type SourceRef } from '@prg/engine';
import { riskReason, type RiskEvent } from './risk.ts';

export interface AuditInput {
  run: { id: string; model: string | null; created_at: string; finished_at: string | null; status: string };
  results: Results;
  notes: Record<string, string>;
  approvals: Array<{ id: string; tool: string; args: unknown; status: string; decided_at: string | null }>;
  payments: Array<{ receipt_id: string; line_no: number; created_at: string; rail?: string; status?: string; rail_ref?: string | null; utr?: string | null }>;
  risk?: Record<string, { score: number; level: string; history?: RiskEvent[] }>;
  /** Overrides in force (not undone), one per line at most. */
  overrides?: Array<{ line_no: number; reason: string; by_name: string; created_at: string }>;
}

export const AUDIT_COLUMNS = [
  'batch_id', 'payment_date', 'run_id', 'line_no', 'source', 'vendor_id', 'vendor_name', 'invoice_no', 'amount_inr',
  'outcome', 'codes', 'reasons', 'reason_sources', 'notes', 'pattern_score', 'vendor_risk', 'vendor_risk_reason', 'investigator_note',
  'override_reason', 'override_by', 'override_at',
  'release_approval', 'approval_decided_at', 'receipt_id', 'paid_at', 'payout_rail', 'payout_status', 'rail_ref', 'utr',
] as const;

const refText = (r: SourceRef): string => `${r.file}${r.row === undefined ? '' : `:${r.row}`}${r.column ? `#${r.column}` : ''}`;

/** Quote a CSV cell, and neutralise text a spreadsheet would run as a formula (=, +, -, @, tab, CR). */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Approved-and-used shows as approved: the line was approved and the release went ahead. */
const approvalLabel = (status: string): string => (status === 'used' ? 'approved' : status);

export function buildAuditCsv(a: AuditInput): string {
  const { results: r } = a;
  const releases = a.approvals.filter((x) => x.tool === 'release_payment_batch');
  const rows = r.lines.map((l) => {
    const covering = releases.filter((x) => ((x.args as { line_nos?: number[] } | null)?.line_nos ?? []).includes(l.line_no)).reverse();
    const paid = a.payments.find((p) => p.line_no === l.line_no);
    // A paid line shows the approval the bank used; otherwise the latest one asked for it.
    const approval = (paid ? covering.find((x) => x.status === 'used') : undefined) ?? covering[0];
    const override = a.overrides?.find((o) => o.line_no === l.line_no);
    const risk = a.risk?.[l.vendor_id];
    return [
      r.batch_id, r.payment_date, a.run.id, l.line_no, refText({ file: 'payment_batch.csv', row: l.row }), l.vendor_id, l.vendor_name, l.invoice_no, toRupeeString(l.amount),
      l.outcome, l.codes.join(' '), l.hits.map((h) => `${h.code}: ${h.reason}`).join(' | '), l.hits.flatMap((h) => h.refs.map(refText)).join(' '),
      [...(r.stop ? [r.stop.reason] : []), ...l.notes].join(' | '),
      l.anomaly ? (l.anomaly.score === null ? 'n/a' : String(l.anomaly.score)) : '',
      risk ? `${risk.level} (${risk.score})` : '',
      risk?.history ? riskReason({ history: risk.history }) : '',
      a.notes[l.vendor_id] ?? '',
      override?.reason ?? '', override?.by_name ?? '', override?.created_at ?? '',
      approval ? approvalLabel(approval.status) : '', approval?.decided_at ?? '',
      paid?.receipt_id ?? '', paid?.created_at ?? '', paid ? (paid.rail ?? 'mock') : '', paid?.status ?? '', paid?.rail_ref ?? '', paid?.utr ?? '',
    ];
  });
  // UTF-8 BOM so Excel shows the ₹ sign and other non-ASCII text correctly.
  return '﻿' + [[...AUDIT_COLUMNS], ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** File name: batch id and the first part of the run id, safe on every OS. */
export const auditFileName = (batchId: string, runId: string): string => `${batchId.replace(/[^A-Za-z0-9._-]/g, '_')}-${runId.slice(0, 8)}-audit.csv`;
