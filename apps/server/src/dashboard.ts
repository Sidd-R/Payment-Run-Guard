/**
 * Cross-run totals. Each batch is counted once, however many times it was run:
 * the latest run with results decides the state of its lines, and payments made
 * by any run of that batch count as released. Reset (voided) payments stay in
 * the totals, because the reset only clears the mock bank for another demo.
 */
import { normInvoice, RULE_LABELS, type Bucket, type Results, type RuleCode } from '@prg/engine';

export interface DashboardRun { id: string; created_at: string; results: Results }
export interface DashboardPayment { run_id: string; batch_id: string; line_no: number; vendor_id: string; invoice_no: string | null; amount_paise: number }

export interface DashboardBatch {
  batch_id: string;
  payment_date: string;
  runs: number;
  latest_run_id: string;
  stopped: boolean;
  released: Bucket;
  held: Bucket;
  review: Bucket;
  /** Clean lines not paid yet. */
  awaiting: Bucket;
  unusual: number;
}

export interface Dashboard {
  batches: DashboardBatch[];
  runs: number;
  stopped: number;
  totals: { released: Bucket; held: Bucket; review: Bucket; awaiting: Bucket };
  vendors: Array<{ vendor_id: string; name: string; lines: number; amount: number; codes: RuleCode[] }>;
  rules: Array<{ code: RuleCode; label: string; count: number }>;
}

const bucket = (): Bucket => ({ count: 0, amount: 0 });
const add = (b: Bucket, amount: number): void => { b.count += 1; b.amount += amount; };

/** `runs` newest first. */
export function buildDashboard(runs: DashboardRun[], payments: DashboardPayment[]): Dashboard {
  const byBatch = new Map<string, DashboardRun[]>();
  for (const r of runs) byBatch.set(r.results.batch_id, [...(byBatch.get(r.results.batch_id) ?? []), r]);

  const vendors = new Map<string, Dashboard['vendors'][number]>();
  const rules = new Map<RuleCode, number>();
  const countRule = (c: RuleCode): void => { rules.set(c, (rules.get(c) ?? 0) + 1); };

  const batches = [...byBatch].map(([batch_id, group]): DashboardBatch => {
    const latest = group[0]!;
    const { results } = latest;
    const released = new Map<string, number>();
    for (const p of payments.filter((x) => x.batch_id === batch_id)) {
      released.set(p.invoice_no === null ? `${p.run_id}#${p.line_no}` : `${p.vendor_id}|${normInvoice(p.invoice_no)}`, p.amount_paise);
    }
    const b: DashboardBatch = {
      batch_id, payment_date: results.payment_date, runs: group.length, latest_run_id: latest.id, stopped: results.stop !== null,
      released: { count: released.size, amount: [...released.values()].reduce((s, a) => s + a, 0) },
      held: bucket(), review: bucket(), awaiting: bucket(), unusual: results.lines.filter((l) => l.anomaly?.unusual).length,
    };
    if (results.stop) countRule('C1');

    for (const l of results.lines) {
      const codes = [...new Set(l.hits.map((h) => h.code))];
      // Paid by this very batch: "already paid" (R1/R10) on a re-run is the same payment, not a new catch.
      const paidHere = released.has(`${l.vendor_id}|${normInvoice(l.invoice_no)}`);
      if (paidHere && codes.every((c) => c === 'R1' || c === 'R10')) continue;
      if (codes.length) {
        codes.forEach(countRule);
        const v = vendors.get(l.vendor_id) ?? { vendor_id: l.vendor_id, name: l.vendor_name || l.vendor_id, lines: 0, amount: 0, codes: [] };
        v.lines += 1;
        v.amount += l.amount;
        v.codes = [...new Set([...v.codes, ...codes])];
        vendors.set(l.vendor_id, v);
      }
      if (l.outcome === 'HOLD') add(b.held, l.amount);
      else if (l.outcome === 'REVIEW') add(b.review, l.amount);
      else if (l.outcome === 'RELEASE') add(b.awaiting, l.amount);
    }
    return b;
  });

  const total = (k: 'released' | 'held' | 'review' | 'awaiting'): Bucket =>
    batches.reduce((s, b) => ({ count: s.count + b[k].count, amount: s.amount + b[k].amount }), bucket());

  return {
    batches,
    runs: runs.length,
    stopped: batches.filter((b) => b.stopped).length,
    totals: { released: total('released'), held: total('held'), review: total('review'), awaiting: total('awaiting') },
    vendors: [...vendors.values()].sort((a, b) => b.lines - a.lines || b.amount - a.amount || a.vendor_id.localeCompare(b.vendor_id)).slice(0, 5),
    rules: [...rules].map(([code, count]) => ({ code, label: RULE_LABELS[code], count })).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code, 'en', { numeric: true })),
  };
}
