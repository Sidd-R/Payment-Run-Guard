import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadInputs, runChecks, type PriorPayment, type Results } from '@prg/engine';
import { ROOT } from '../src/config.ts';
import { buildDashboard, flagHistory, type DashboardPayment, type DashboardRun } from '../src/dashboard.ts';
import { vendorRisk } from '../src/risk.ts';
import { readCaseDir } from '../../../scripts/caseio.ts';

const files = (name: string): Record<string, string> => readCaseDir(join(ROOT, 'samples', name));
const check = (name: string, paid: PriorPayment[] = []): Results => runChecks(loadInputs(files(name)), paid);
const run = (id: string, results: Results): DashboardRun => ({ id, created_at: '', results });
/** Pay every RELEASE line of a result. */
const pay = (run_id: string, r: Results): DashboardPayment[] =>
  r.lines.filter((l) => l.outcome === 'RELEASE').map((l) => ({ run_id, batch_id: r.batch_id, line_no: l.line_no, vendor_id: l.vendor_id, invoice_no: l.invoice_no, amount_paise: l.amount }));
const asPrior = (p: DashboardPayment[]): PriorPayment[] => p.map((x) => ({ run_id: x.run_id, batch_id: x.batch_id, receipt_id: `PAY-${x.line_no}`, vendor_id: x.vendor_id, invoice_no: x.invoice_no!, paid_on: '2026-12-14' }));

describe('dashboard totals', () => {
  it('is empty without runs', () => {
    expect(buildDashboard([], [])).toMatchObject({ batches: [], runs: 0, vendors: [], rules: [], totals: { released: { count: 0, amount: 0 } } });
  });

  it('matches the declared answer for hard-1', () => {
    const r = check('hard-1');
    const d = buildDashboard([run('a', r)], pay('a', r));
    expect(d.totals).toEqual({ released: { count: 8, amount: 148_663_709 }, held: { count: 3, amount: 64_011_666 }, review: { count: 1, amount: 4_151_149 }, awaiting: { count: 0, amount: 0 } });
    expect(d.vendors.map((v) => v.name)).toEqual(['Acme Traders', 'Lotus Cloud Systems', 'Tarang Electricals', 'Orchid Facility Services']);
    expect(d.rules.map((x) => [x.code, x.count])).toEqual([['R1', 1], ['R3', 1], ['R5', 1], ['R6', 1], ['R9', 1]]);
  });

  it('counts an overridden REVIEW line that was paid as released, not as review', () => {
    const r = check('hard-1');
    const l8 = r.lines.find((l) => l.line_no === 8)!;
    expect(l8.outcome).toBe('REVIEW');
    const d = buildDashboard([run('a', r)], [...pay('a', r), { run_id: 'a', batch_id: r.batch_id, line_no: 8, vendor_id: l8.vendor_id, invoice_no: l8.invoice_no, amount_paise: l8.amount }]);
    expect(d.totals.released).toEqual({ count: 9, amount: 148_663_709 + 4_151_149 });
    expect(d.totals.review).toEqual({ count: 0, amount: 0 });
    expect(d.rules.find((x) => x.code === 'R3')?.count).toBe(1); // the catch still counts
  });

  it('does not change when the same batch is run again', () => {
    const first = check('hard-1');
    const paid = pay('a', first);
    const once = buildDashboard([run('a', first)], paid);
    const again = check('hard-1', asPrior(paid));
    expect(again.headline.release.count).toBe(0); // everything already released is now held as R10
    const twice = buildDashboard([run('b', again), run('a', first)], paid);
    expect(twice.totals).toEqual(once.totals);
    // Same vendors, scores and reasons; only the run link moves to the latest run of the batch.
    const relink = (v: typeof once.vendors): typeof once.vendors => v.map((x) => ({ ...x, risk: x.risk && { ...x.risk, history: x.risk.history.map((e) => ({ ...e, run_id: 'latest' })) } }));
    expect(relink(twice.vendors)).toEqual(relink(once.vendors));
    expect(twice.vendors[0]!.risk!.history[0]!.run_id).toBe('b');
    expect(twice.rules).toEqual(once.rules);
    expect(twice.runs).toBe(2);
    expect(twice.batches).toMatchObject([{ runs: 2, latest_run_id: 'b' }]);
  });

  it('counts a payment once when the batch is paid again after a mock bank reset', () => {
    const r = check('normal');
    const d = buildDashboard([run('b', r), run('a', r)], [...pay('a', r), ...pay('b', r)]);
    expect(d.totals.released).toEqual({ count: 12, amount: 154_779_996 });
  });

  it('moves a held line to released when a corrected batch is paid', () => {
    const first = check('hard-1');
    const paid = pay('a', first);
    const fixed = files('hard-1');
    fixed['payment_history.csv'] = fixed['payment_history.csv']!.split(/\r?\n/).filter((l) => !l.includes('INV-0042')).join('\n');
    const second = runChecks(loadInputs(fixed), asPrior(paid));
    const d = buildDashboard([run('b', second), run('a', first)], [...paid, ...pay('b', second)]);
    expect(d.totals.released.count).toBe(9);
    expect(d.totals.held).toEqual({ count: 2, amount: 64_011_666 - 5_085_700 });
  });

  it('counts an invoice already released by a different batch as held', () => {
    const r = check('normal');
    const other = asPrior(pay('a', r)).slice(0, 1).map((p) => ({ ...p, batch_id: 'OTHER' }));
    const d = buildDashboard([run('b', check('normal', other))], []);
    expect(d.totals.held.count).toBe(1);
    expect(d.rules).toMatchObject([{ code: 'R10', count: 1 }]);
  });

  it('keeps a second copy inside the batch held after the first copy is paid', () => {
    const r = runChecks(loadInputs(readCaseDir(join(ROOT, 'tests', 'cases', 'r2-duplicate-in-batch'))));
    const d = buildDashboard([run('a', r)], pay('a', r));
    expect(d.totals.held.count).toBe(2);
    expect(d.rules).toMatchObject([{ code: 'R2', count: 2 }]);
  });

  it('shows a stopped batch without adding its lines to released, held or review', () => {
    const d = buildDashboard([run('a', check('hard-2'))], []);
    expect(d.stopped).toBe(1);
    expect(d.totals).toEqual({ released: { count: 0, amount: 0 }, held: { count: 0, amount: 0 }, review: { count: 0, amount: 0 }, awaiting: { count: 0, amount: 0 } });
    expect(d.rules.map((x) => [x.code, x.count])).toEqual([['C1', 1], ['R9', 1]]);
  });

  it('ranks flagged vendors by risk across batches, then by amount', () => {
    const a = check('hard-1');
    const stopped = check('hard-2');
    const d = buildDashboard([run('b', stopped), run('a', a)], []);
    expect(d.vendors.map((v) => [v.vendor_id, v.risk?.score, v.risk?.level])).toEqual([['V101', 25, 'medium'], ['V102', 25, 'medium'], ['V109', 10, 'low'], ['V105', 10, 'low'], ['V107', 5, 'low']]);
    // The reason links to the run that flagged it: hard-1 (run a), not the stopped hard-2 batch.
    expect(d.vendors[0]!.risk!.history).toEqual([{ batch_id: 'PRB-2026-W51-83', run_id: 'a', payment_date: '2026-12-16', lines: 1, codes: ['R5', 'R9'], points: 25 }]);
  });
  it('excludes the batch being viewed from the flag history', () => {
    const flags = flagHistory([run('a', check('hard-1'))], []);
    expect(flags.map((f) => f.vendor_id).sort()).toEqual(['V101', 'V105', 'V107', 'V109']);
    expect(vendorRisk(flags, '2026-12-16', 'PRB-2026-W51-83').size).toBe(0);
  });

  it('adds up separate batches and counts unusual lines', () => {
    const a = check('normal');
    const b = check('unusual');
    const d = buildDashboard([run('b', b), run('a', a)], pay('a', a));
    expect(d.batches).toHaveLength(2);
    expect(d.batches[0]).toMatchObject({ unusual: 3, awaiting: { count: 12 } });
    expect(d.totals.released.count).toBe(12);
  });
});
