/**
 * Vendor risk: how often a vendor was flagged in earlier batches, with old flags
 * fading. Simple points so a reviewer can check it by hand. It is shown next to the
 * vendor and never changes an outcome.
 */
import type { RuleCode } from '@prg/engine';
import { daysBetween } from '@prg/engine';

export const RISK = {
  /** A flag counts half after this many days (by payment date). */
  halfLifeDays: 90,
  /**
   * Points per flagged line: the highest of its rules. R10 (already released by this app) scores
   * nothing: it comes from running a batch again, not from anything the vendor did.
   */
  points: { R4: 25, R5: 25, R7: 25, R9: 25, R1: 10, R2: 10, R6: 10, R3: 5, R8: 5 } as Partial<Record<RuleCode, number>>,
  medium: 25,
  high: 50,
};

/** One flagged payment line in one batch (latest run of that batch). */
export interface Flag { batch_id: string; run_id: string; payment_date: string; vendor_id: string; name: string; codes: RuleCode[] }

export type RiskLevel = 'low' | 'medium' | 'high';

/** Why a vendor has points: one entry per earlier batch that flagged it. */
export interface RiskEvent {
  batch_id: string;
  /** The run whose results counted for that batch (its latest run). */
  run_id: string;
  payment_date: string;
  lines: number;
  codes: RuleCode[];
  /** Points this batch adds today, after fading. Rounded for display. */
  points: number;
}

export interface VendorRisk {
  vendor_id: string;
  name: string;
  /** 0-100. */
  score: number;
  level: RiskLevel;
  /** Batches with at least one flagged line for this vendor. */
  batches: number;
  lines: number;
  codes: RuleCode[];
  last_flagged: string;
  /** The batches behind the score, newest first. */
  history: RiskEvent[];
}

export const linePoints = (codes: RuleCode[]): number => Math.max(0, ...codes.map((c) => RISK.points[c] ?? 0));
export const riskLevel = (score: number): RiskLevel => (score >= RISK.high ? 'high' : score >= RISK.medium ? 'medium' : 'low');

/** Plain-text reason, for the CSV export: "R5, R9 in PRB-1 (2026-12-16): 25 points; ...". */
export const riskReason = (r: Pick<VendorRisk, 'history'>): string =>
  r.history.map((e) => `${e.codes.join(', ')} in ${e.batch_id} (${e.payment_date}${e.lines > 1 ? `, ${e.lines} lines` : ''}): ${e.points} point${e.points === 1 ? '' : 's'}`).join('; ');

/**
 * Risk per vendor from flags dated on or before `asOf`. `excludeBatch` leaves out
 * the batch being reviewed, so its own flags do not count as history.
 */
export function vendorRisk(flags: Flag[], asOf: string, excludeBatch?: string): Map<string, VendorRisk> {
  const byVendor = new Map<string, { name: string; events: Map<string, RiskEvent & { raw: number }> }>();
  for (const f of flags) {
    if (f.batch_id === excludeBatch || f.payment_date > asOf) continue;
    const pts = linePoints(f.codes);
    if (!pts) continue;
    const v = byVendor.get(f.vendor_id) ?? { name: f.name, events: new Map() };
    const e = v.events.get(f.batch_id) ?? { batch_id: f.batch_id, run_id: f.run_id, payment_date: f.payment_date, lines: 0, codes: [], points: 0, raw: 0 };
    e.raw += pts * 0.5 ** (daysBetween(f.payment_date, asOf) / RISK.halfLifeDays);
    e.lines += 1;
    e.codes = [...new Set([...e.codes, ...f.codes])];
    v.events.set(f.batch_id, e);
    byVendor.set(f.vendor_id, v);
  }
  return new Map([...byVendor].map(([vendor_id, { name, events }]) => {
    const list = [...events.values()].sort((a, b) => b.payment_date.localeCompare(a.payment_date) || a.batch_id.localeCompare(b.batch_id));
    const score = Math.min(100, Math.round(list.reduce((s, e) => s + e.raw, 0)));
    const risk: VendorRisk = {
      vendor_id, name, score, level: riskLevel(score), batches: list.length,
      lines: list.reduce((s, e) => s + e.lines, 0),
      codes: [...new Set(list.flatMap((e) => e.codes))],
      last_flagged: list[0]?.payment_date ?? '',
      history: list.map(({ raw, ...e }) => ({ ...e, points: Math.round(raw) })),
    };
    return [vendor_id, risk];
  }));
}
