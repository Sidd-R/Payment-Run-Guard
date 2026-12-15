/**
 * Advisory pattern score per payment line: how far the amount and the payment
 * timing sit from the vendor's own history. Plain robust statistics (median and
 * median absolute deviation), so every score can be explained and re-computed
 * by hand. It never changes an outcome.
 */
import { FILES } from './load.ts';
import { formatInr } from './money.ts';
import { daysBetween } from './normalize.ts';
import type { Anomaly, AnomalySignal, Dataset, PaymentLine } from './types.ts';

export const ANOMALY = {
  /** Fewer past payments than this: no score, because the "usual" range would be guesswork. */
  minHistory: 4,
  /** Distance from the median, in spreads, at which a line counts as unusual (score 50). */
  cutoff: 3.5,
  /** Smallest spread as a share of the median, so very regular vendors are not flagged for tiny changes. */
  minAmountSpread: 0.15,
  minGapSpread: 0.25,
  unusualScore: 50,
};

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
}

export interface Fit { score: number; median: number; low: number; high: number }

/** Cite at most this many history rows (the reason gives the full count). */
const MAX_REFS = 10;

/** Score one value against past values. 1.4826 scales the MAD to a standard deviation. */
export function fit(value: number, past: number[], minSpreadShare: number): Fit | null {
  const m = median(past);
  const spread = Math.max(1.4826 * median(past.map((x) => Math.abs(x - m))), minSpreadShare * m);
  if (spread <= 0) return null;
  const distance = Math.abs(value - m) / spread;
  return {
    score: Math.min(100, Math.floor((distance / ANOMALY.cutoff) * ANOMALY.unusualScore)),
    median: m, low: Math.max(0, m - ANOMALY.cutoff * spread), high: m + ANOMALY.cutoff * spread,
  };
}

const wholeRupees = (paise: number): string => formatInr(Math.round(paise / 100) * 100);

/** unusualAt: the score at which a line is marked unusual (a rule setting); the score itself does not change. */
export function scoreLine(l: PaymentLine, ds: Dataset, unusualAt = ANOMALY.unusualScore): Anomaly {
  const pay = ds.control.payment_date;
  const past = ds.history.filter((h) => h.vendor_id === l.vendor_id && daysBetween(h.paid_on, pay) >= 0);
  if (past.length < ANOMALY.minHistory) return { score: null, unusual: false, history_count: past.length, signals: [] };

  const signals: AnomalySignal[] = [];
  const amount = fit(l.amount, past.map((h) => h.amount), ANOMALY.minAmountSpread);
  if (amount) {
    signals.push({
      kind: 'amount', score: amount.score,
      reason: `Amount ${formatInr(l.amount)} is ${l.amount > amount.median ? 'above' : 'below'} this vendor's usual range of ${wholeRupees(amount.low)} to ${wholeRupees(amount.high)} (median ${wholeRupees(amount.median)} over ${past.length} past payments).`,
      refs: [{ file: FILES.batch, row: l.row, column: 'amount' }, ...past.slice(0, MAX_REFS).map((h) => ({ file: FILES.history, row: h.row, column: 'amount' }))],
    });
  }

  // Payments on the same day count as one payment date.
  const byDate = [...past].sort((a, b) => a.paid_on.localeCompare(b.paid_on)).filter((h, i, all) => h.paid_on !== all[i - 1]?.paid_on);
  const last = byDate.at(-1);
  if (last && byDate.length >= ANOMALY.minHistory) {
    const gaps = byDate.slice(1).map((h, i) => daysBetween(byDate[i]!.paid_on, h.paid_on));
    const gap = daysBetween(last.paid_on, pay);
    const timing = fit(gap, gaps, ANOMALY.minGapSpread);
    if (timing) {
      signals.push({
        kind: 'timing', score: timing.score,
        reason: `This payment comes ${gap} days after the vendor's last one on ${last.paid_on}; the usual gap is ${Math.ceil(timing.low)} to ${Math.floor(timing.high)} days.`,
        refs: [{ file: FILES.history, row: last.row, column: 'paid_on' }],
      });
    }
  }

  const score = Math.max(0, ...signals.map((s) => s.score));
  return {
    score, unusual: score >= unusualAt, history_count: past.length,
    signals: signals.filter((s) => s.score >= unusualAt).sort((a, b) => b.score - a.score),
  };
}
