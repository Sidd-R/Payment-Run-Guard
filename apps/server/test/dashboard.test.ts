import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadInputs, runChecks, type PriorPayment, type Results } from '@prg/engine';
import { ROOT } from '../src/config.ts';
import { buildDashboard, type DashboardPayment, type DashboardRun } from '../src/dashboard.ts';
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

  it('does not change when the same batch is run again', () => {
    const first = check('hard-1');
    const paid = pay('a', first);
    const once = buildDashboard([run('a', first)], paid);
    const again = check('hard-1', asPrior(paid));
    expect(again.headline.release.count).toBe(0); // everything already released is now held as R10
    const twice = buildDashboard([run('b', again), run('a', first)], paid);
    expect(twice.totals).toEqual(once.totals);
    expect(twice.vendors).toEqual(once.vendors);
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

  it('adds up separate batches and counts unusual lines', () => {
    const a = check('normal');
    const b = check('unusual');
    const d = buildDashboard([run('b', b), run('a', a)], pay('a', a));
    expect(d.batches).toHaveLength(2);
    expect(d.batches[0]).toMatchObject({ unusual: 3, awaiting: { count: 12 } });
    expect(d.totals.released.count).toBe(12);
  });
});
