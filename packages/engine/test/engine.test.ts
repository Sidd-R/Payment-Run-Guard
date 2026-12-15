import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readCaseDir } from '../../../scripts/caseio.ts';
import {
  checkGstin, diffChars, formatInr, gstinCheckChar, levenshtein, loadInputs, normInvoice, parseAmount, parseCsv,
  NO_EMAILS_NOTE, runChecks, validateDraft, ValidationError, type PriorPayment, type Results,
} from '../src/index.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// ---------- fixture builder ----------
type Rec = Record<string, string>;
const csv = (header: string[], rows: Rec[]): string => [header.join(','), ...rows.map((r) => header.map((h) => r[h] ?? '').join(','))].join('\n') + '\n';

const BH = ['line_no', 'vendor_id', 'vendor_name', 'invoice_no', 'invoice_date', 'amount', 'bank_account', 'ifsc'];
const VH = ['vendor_id', 'name', 'gstin', 'email_domain', 'bank_account', 'ifsc', 'bank_changed_on', 'callback_verified', 'status'];
const HH = ['vendor_id', 'invoice_no', 'amount', 'paid_on', 'utr'];

const gst = (body: string): string => body + gstinCheckChar(body);
const PAY_DATE = '2026-12-15';

function vendor(id: string, extra: Partial<Rec> = {}): Rec {
  return { vendor_id: id, name: `Vendor ${id}`, gstin: gst('27AAPFU0939F1Z'), email_domain: `${id.toLowerCase()}trading.in`, bank_account: '123456789012', ifsc: 'ZYBK0000123', bank_changed_on: '', callback_verified: 'false', status: 'active', ...extra };
}
function line(no: number, vid: string, inv: string, amount: string, extra: Partial<Rec> = {}): Rec {
  return { line_no: String(no), vendor_id: vid, vendor_name: `Vendor ${vid}`, invoice_no: inv, invoice_date: '2026-12-01', amount, bank_account: '123456789012', ifsc: 'ZYBK0000123', ...extra };
}
function hist(vid: string, inv: string, amount: string, paid: string, utr = 'UTRX0001'): Rec {
  return { vendor_id: vid, invoice_no: inv, amount, paid_on: paid, utr };
}

interface Fx { lines: Rec[]; vendors: Rec[]; history: Rec[]; emails?: Record<string, string>; control?: string }
function run(fx: Fx, paid: PriorPayment[] = []): Results {
  const total = fx.lines.reduce((s, l) => s + (parseAmount(l.amount ?? '') ?? 0), 0);
  const files: Record<string, string> = {
    'payment_batch.csv': csv(BH, fx.lines),
    'batch_control.json': JSON.stringify({ batch_id: 'B1', payment_date: PAY_DATE, control_total: fx.control ?? (total / 100).toFixed(2), currency: 'INR' }),
    'vendor_master.csv': csv(VH, fx.vendors),
    'payment_history.csv': csv(HH, fx.history),
    ...fx.emails,
  };
  return runChecks(loadInputs(files), paid);
}
const base = (): Fx => ({
  vendors: [vendor('V1'), vendor('V2')],
  lines: [line(1, 'V1', 'A-100', '1000.00'), line(2, 'V2', 'B-200', '2000.00')],
  history: [hist('V1', 'A-001', '900.00', '2026-10-01'), hist('V1', 'A-002', '1100.00', '2026-10-15'), hist('V1', 'A-003', '1000.00', '2026-11-01')],
});
const codesOf = (r: Results, no: number): string[] => r.lines.find((l) => l.line_no === no)?.codes ?? [];
const outcomeOf = (r: Results, no: number): string | undefined => r.lines.find((l) => l.line_no === no)?.outcome;

// ---------- pure helpers ----------
describe('helpers', () => {
  it('normalises invoice numbers', () => {
    expect(normInvoice('INV-001')).toBe('INV001');
    expect(normInvoice('inv 001')).toBe('INV001');
    expect(normInvoice('inv0042')).toBe(normInvoice('INV-0042'));
  });
  it('parses and formats rupees', () => {
    expect(parseAmount('420000.00')).toBe(42_000_000);
    expect(parseAmount('12.5')).toBe(1250);
    expect(parseAmount('12.505')).toBeNull();
    expect(parseAmount('-5')).toBeNull();
    expect(formatInr(12_345_600)).toBe('₹1,23,456');
    expect(formatInr(42_000_050)).toBe('₹4,20,000.50');
    expect(formatInr(100)).toBe('₹1');
  });
  it('computes Levenshtein distance', () => {
    expect(levenshtein('acmetraders.co', 'acme-traders.co')).toBe(1);
    expect(levenshtein('acmetraders.co', 'acmetraders.co')).toBe(0);
    expect(levenshtein('kitten', 'sitting')).toBe(3);
  });
  it('parses quoted CSV and keeps row numbers across blank lines', () => {
    const rows = parseCsv('a,b\n"x, y","he said ""hi"""\n\n3,4\n');
    expect(rows.map((r) => r.row)).toEqual([1, 2, 4]);
    expect(rows[1]?.cells).toEqual(['x, y', 'he said "hi"']);
  });
});

describe('GSTIN checksum', () => {
  const published = '27AAPFU0939F1ZV'; // widely published sample GSTIN
  const generated = ['29ABCDE1234F1Z', '07PQRST9876K2Z', '33ZZZZZ0001A1Z', '24AAACB1234C1Z'].map(gst);
  it('accepts valid GSTINs', () => {
    expect(checkGstin(published)).toBeNull();
    generated.forEach((g) => expect(checkGstin(g)).toBeNull());
  });
  it('rejects every single-character corruption of the check digit', () => {
    for (const c of '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
      if (c !== 'V') expect(checkGstin(published.slice(0, 14) + c)).toBe('checksum');
    }
  });
  it('rejects single-character corruptions in the body', () => {
    for (const g of [published, ...generated]) {
      for (const i of [0, 3, 7, 10, 12]) {
        const ch = g[i]!;
        const swap = /\d/.test(ch) ? String((Number(ch) + 1) % 10) : ch === 'Z' ? 'A' : String.fromCharCode(ch.charCodeAt(0) + 1);
        expect(checkGstin(g.slice(0, i) + swap + g.slice(i + 1))).not.toBeNull();
      }
    }
  });
  it('rejects bad format', () => {
    expect(checkGstin('27AAPFU0939F1V')).toBe('format');
    expect(checkGstin('27AAPFU0939F1XV')).toBe('format');
  });
});

// ---------- validation ----------
describe('loadInputs', () => {
  it('reports row-specific problems', () => {
    const fx = base();
    fx.lines[1] = line(2, 'V2', 'B-200', '20x0');
    try { run(fx); expect.unreachable(); } catch (e) {
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as ValidationError).message).toContain('payment_batch.csv row 3 amount');
    }
  });
  it('rejects a wrong header', () => {
    expect(() => runChecks(loadInputs({ 'payment_batch.csv': 'line,vendor\n1,V1\n' }))).toThrow(/header must be exactly/);
  });
  it('rejects duplicate line numbers and bad dates', () => {
    const fx = base();
    fx.lines.push(line(2, 'V1', 'C-1', '5.00', { invoice_date: '2026-02-30' }));
    expect(() => run(fx)).toThrow(/repeats row 3[\s\S]*2026-02-30/);
  });
});

// ---------- rules ----------
describe('rules', () => {
  it('releases a clean batch', () => {
    const r = run(base());
    expect(r.stop).toBeNull();
    expect(r.lines.every((l) => l.outcome === 'RELEASE')).toBe(true);
    expect(r.headline.release).toEqual({ count: 2, amount: 300_000 });
  });

  it('C1 stops on a ₹1 control difference and releases nothing', () => {
    const r = run({ ...base(), control: '3001.00' });
    expect(r.stop?.difference).toBe(-100);
    expect(r.lines.every((l) => l.outcome === 'STOP')).toBe(true);
    expect(r.headline.release.count).toBe(0);
    expect(r.stop?.reason).toContain('₹1');
  });
  it('C1 is exact to the paisa', () => {
    expect(run({ ...base(), control: '3000.01' }).stop?.difference).toBe(-1);
    expect(run({ ...base(), control: '3000.00' }).stop).toBeNull();
  });

  it('R1 matches INV-0042 in history against inv0042 in the batch', () => {
    const fx = base();
    fx.lines[0] = line(1, 'V1', 'inv0042', '1000.00');
    fx.history.push(hist('V1', 'INV-0042', '1000.00', '2026-09-01', 'UTR123'));
    const r = run(fx);
    expect(codesOf(r, 1)).toEqual(['R1']);
    expect(r.lines[0]?.hits[0]?.reason).toContain('UTR123');
    expect(r.lines[0]?.hits[0]?.refs).toContainEqual({ file: 'payment_history.csv', row: 5, column: 'utr' });
  });
  it('R1 does not match another vendor', () => {
    const fx = base();
    fx.history.push(hist('V2', 'A-100', '1000.00', '2026-09-01'));
    expect(codesOf(run(fx), 1)).toEqual([]);
  });

  it('R2 holds every repeat after the first', () => {
    const fx = base();
    fx.lines.push(line(3, 'V2', 'b 200', '2000.00'), line(4, 'V2', 'B200', '10.00'));
    const r = run(fx);
    expect(codesOf(r, 2)).toEqual([]);
    expect(codesOf(r, 3)).toEqual(['R2']);
    expect(codesOf(r, 4)).toEqual(['R2']);
  });

  it('R3 flags same amount paid 0–7 days before, under another invoice', () => {
    for (const [paid, flagged] of [['2026-12-08', true], ['2026-12-07', false], ['2026-12-15', true], ['2026-12-16', false]] as const) {
      const fx = base();
      fx.history.push(hist('V2', 'B-199', '2000.00', paid));
      const r = run(fx);
      expect(codesOf(r, 2), paid).toEqual(flagged ? ['R3'] : []);
      if (flagged) expect(outcomeOf(r, 2)).toBe('REVIEW');
    }
  });

  it('R4 holds on account or IFSC mismatch (digits / case normalised)', () => {
    const fx = base();
    fx.lines[0] = line(1, 'V1', 'A-100', '1000.00', { bank_account: '1234 5678 9012', ifsc: 'zybk0000123' });
    fx.lines[1] = line(2, 'V2', 'B-200', '2000.00', { bank_account: '999999999999' });
    const r = run(fx);
    expect(codesOf(r, 1)).toEqual([]);
    expect(codesOf(r, 2)).toEqual(['R4']);
  });

  it('R5 holds a bank change within 30 days that is not callback-verified', () => {
    const cases: Array<[string, string, boolean]> = [
      ['2026-12-12', 'false', true], ['2026-11-15', 'false', true], ['2026-11-14', 'false', false], ['2026-12-12', 'true', false],
    ];
    for (const [changed, cb, flagged] of cases) {
      const fx = base();
      fx.vendors[1] = vendor('V2', { bank_changed_on: changed, callback_verified: cb });
      expect(codesOf(run(fx), 2), `${changed}/${cb}`).toEqual(flagged ? ['R5'] : []);
    }
  });

  it('R6 holds on an invalid GSTIN check digit', () => {
    const fx = base();
    const good = gst('27AAPFU0939F1Z');
    fx.vendors[1] = vendor('V2', { gstin: good.slice(0, 14) + (good[14] === 'A' ? 'B' : 'A') });
    const r = run(fx);
    expect(codesOf(r, 2)).toEqual(['R6']);
    expect(r.lines[1]?.reason).toMatch(/check-digit/);
  });

  it('R7 holds inactive, blocked and unknown vendors', () => {
    const fx = base();
    fx.vendors[0] = vendor('V1', { status: 'blocked' });
    fx.vendors[1] = vendor('V2', { status: 'inactive' });
    fx.lines.push(line(3, 'V9', 'Z-1', '5.00'));
    const r = run(fx);
    expect([codesOf(r, 1), codesOf(r, 2), codesOf(r, 3)]).toEqual([['R7'], ['R7'], ['R7']]);
  });

  it('R8 reviews amounts above 3 × median with ≥3 past payments; exactly 3 × is fine', () => {
    const fx = base(); // V1 median ₹1,000
    fx.lines[0] = line(1, 'V1', 'A-100', '3000.01');
    expect(codesOf(run(fx), 1)).toEqual(['R8']);
    fx.lines[0] = line(1, 'V1', 'A-100', '3000.00');
    expect(codesOf(run(fx), 1)).toEqual([]);
  });
  it('R8 uses the average of the middle pair for an even history', () => {
    const fx = base();
    fx.history.push(hist('V1', 'A-004', '2000.00', '2026-11-10')); // 900,1000,1100,2000 → median 1050
    fx.lines[0] = line(1, 'V1', 'A-100', '3150.00');
    expect(codesOf(run(fx), 1)).toEqual([]);
    fx.lines[0] = line(1, 'V1', 'A-100', '3150.01');
    expect(codesOf(run(fx), 1)).toEqual(['R8']);
  });
  it('R8 is not applied with only 2 past payments, and the line says why', () => {
    const fx = base();
    fx.history.push(hist('V2', 'B-001', '1000.00', '2026-10-01'), hist('V2', 'B-002', '1000.00', '2026-11-01'));
    fx.lines[1] = line(2, 'V2', 'B-200', '90000.00');
    const r = run(fx);
    expect(codesOf(r, 2)).toEqual([]);
    expect(outcomeOf(r, 2)).toBe('RELEASE');
    expect(r.lines[1]?.notes[0]).toMatch(/only 2 past payments/);
  });

  it('R9 holds when a lookalike domain email mentions the vendor', () => {
    const fx = base();
    fx.vendors[1] = vendor('V2', { name: 'Acme Traders', email_domain: 'acmetraders.co' });
    fx.emails = {
      'emails/a.txt': 'From: Accounts <accounts@acme-traders.co>\nTo: ap@buyer.example\nDate: 2026-12-12\nSubject: New bank details\n\nPlease pay Acme Traders invoices to our new account urgently.\n',
    };
    const r = run(fx);
    expect(codesOf(r, 2)).toEqual(['R9']);
    expect(r.lines[1]?.hits[0]?.refs[0]).toEqual({ file: 'emails/a.txt', row: 1, column: 'From' });
  });
  it('R9 ignores the real domain, distant domains and emails that do not mention the vendor', () => {
    const body = (from: string, text: string): string => `From: ${from}\nTo: ap@buyer.example\nDate: 2026-12-12\nSubject: Hi\n\n${text}\n`;
    const fx = base();
    fx.vendors[1] = vendor('V2', { name: 'Acme Traders', email_domain: 'acmetraders.co' });
    fx.emails = {
      'emails/1.txt': body('a@acmetraders.co', 'Acme Traders bank change'),
      'emails/2.txt': body('a@gmail.com', 'Acme Traders bank change'),
      'emails/3.txt': body('a@acme-traders.co', 'Unrelated newsletter'),
    };
    expect(codesOf(run(fx), 2)).toEqual([]);
  });
  it('notes that R9 was not checked when no emails are uploaded, without changing any outcome', () => {
    const r = run(base());
    expect(r.run_notes).toEqual([NO_EMAILS_NOTE]);
    expect(r.lines.map((l) => l.outcome)).toEqual(['RELEASE', 'RELEASE']);
    expect(validateDraft(`Note: ${NO_EMAILS_NOTE}`, r).ok).toBe(true);
  });

  it('has no run note when emails are uploaded, or when the run stops on C1', () => {
    const withEmail = base();
    withEmail.emails = { 'emails/1.txt': 'From: a@x.example\nTo: ap@buyer.example\nDate: 2026-12-12\nSubject: Hi\n\nHello\n' };
    expect(run(withEmail).run_notes).toEqual([]);
    expect(run({ ...base(), control: '1.00' }).run_notes).toEqual([]);
  });

  it('R9 matches by vendor id and by spaced invoice number', () => {
    const fx = base();
    fx.vendors[1] = vendor('V2', { email_domain: 'acmetraders.co' });
    fx.emails = { 'emails/x.txt': 'From: a@acmetradrs.co\nTo: b@c.example\nDate: d\nSubject: Re: b 200\n\nsee attached\n' };
    expect(codesOf(run(fx), 2)).toEqual(['R9']);
  });

  it('hard case 1: lookalike email + bank changed 3 days ago, unverified → R5 + R9 HOLD', () => {
    const fx = base();
    fx.vendors[1] = vendor('V2', { name: 'Acme Traders', email_domain: 'acmetraders.co', bank_changed_on: '2026-12-12', callback_verified: 'false' });
    fx.lines[1] = line(2, 'V2', 'AT-77', '420000.00');
    fx.emails = { 'emails/bank.txt': 'From: finance@acme-traders.co\nTo: ap@buyer.example\nDate: 2026-12-11\nSubject: Updated bank account - Acme Traders\n\nKindly update.\n' };
    const r = run(fx);
    expect(codesOf(r, 2)).toEqual(['R5', 'R9']);
    expect(r.headline.hold).toEqual({ count: 1, amount: 42_000_000 });
    expect(r.headline.release).toEqual({ count: 1, amount: 100_000 });
  });

  it('precedence: HOLD beats REVIEW and all codes are listed', () => {
    const fx = base();
    fx.lines[0] = line(1, 'V1', 'A-100', '5000.00', { ifsc: 'ZYBK0000999' });
    const r = run(fx);
    expect(codesOf(r, 1)).toEqual(['R4', 'R8']);
    expect(outcomeOf(r, 1)).toBe('HOLD');
    expect(r.lines[0]?.reason).toMatch(/Bank details/);
  });
});

// ---------- validate_draft ----------
describe('validateDraft', () => {
  const fx = base();
  fx.vendors[1] = vendor('V2', { name: 'Acme Traders', email_domain: 'acmetraders.co', bank_changed_on: '2026-12-12' });
  fx.lines[1] = line(2, 'V2', 'INV-0042', '420000.00');
  const r = run(fx);

  it('accepts figures from the results in any formatting', () => {
    const text = 'Held 1 line · ₹4,20,000 protected (₹4.2L; 420,000.00). Line 2, payment_batch.csv:3, R5: changed 2026-12-12, 3 days before. Released 1 line · ₹1,000. Invoice INV-0042.';
    expect(validateDraft(text, r)).toEqual({ ok: true, unknown: [] });
  });
  it('rejects numbers not in the results', () => {
    const v = validateDraft('Held ₹4,25,000 across 4 lines on 2026-12-01.', r);
    expect(v.ok).toBe(false);
    expect(v.unknown).toEqual(['₹4,25,000', '4', '2026-12-01']);
  });
  it('rejects rounded lakh figures that are not exact', () => {
    expect(validateDraft('₹4.3L held', r).ok).toBe(false);
  });
});

// ---------- R10: already released in an earlier run ----------
describe('R10 already released in an earlier run', () => {
  const paid = (vendor_id: string, invoice_no: string): PriorPayment => ({ run_id: 'run-1', batch_id: 'B0', receipt_id: 'PAY-AB12CD34', vendor_id, invoice_no, paid_on: '2026-12-10' });

  it('holds the same vendor and invoice in any format, and links the earlier run', () => {
    const r = run(base(), [paid('V1', 'a 100')]);
    expect(codesOf(r, 1)).toEqual(['R10']);
    expect(outcomeOf(r, 1)).toBe('HOLD');
    const hit = r.lines[0]!.hits[0]!;
    expect(hit.earlier_run_id).toBe('run-1');
    expect(hit.reason).toContain('PAY-AB12CD34');
    expect(outcomeOf(r, 2)).toBe('RELEASE');
  });
  it('ignores the same invoice number from another vendor', () => {
    expect(codesOf(run(base(), [paid('V2', 'A-100')]), 1)).toEqual([]);
  });
  it('still holds when the amount changed', () => {
    const fx = base();
    fx.lines[0]!.amount = '999.00';
    expect(codesOf(run(fx, [paid('V1', 'A-100')]), 1)).toEqual(['R10']);
  });
  it('lets a summary quote the R10 reason', () => {
    const r = run(base(), [paid('V1', 'A-100')]);
    expect(validateDraft(r.lines[0]!.reason, r)).toEqual({ ok: true, unknown: [] });
  });
});

// ---------- advisory pattern score ----------
describe('advisory pattern score', () => {
  /** Amounts 900-1100 paid every 30 days, last one 30 days before the payment date. */
  const regular = (): Rec[] => [['A-1', '900.00', '2026-08-17'], ['A-2', '1100.00', '2026-09-16'], ['A-3', '1000.00', '2026-10-16'], ['A-4', '1000.00', '2026-11-15']].map(([i, a, d]) => hist('V1', i!, a!, d!));
  const score = (amount: string, history = regular()) => {
    const r = run({ vendors: [vendor('V1')], lines: [line(1, 'V1', 'A-100', amount)], history });
    return { r, l: r.lines[0]!, a: r.lines[0]!.anomaly! };
  };

  it('gives a typical payment a low score', () => {
    expect(score('1000.00').a).toEqual({ score: 0, unusual: false, history_count: 4, signals: [] });
  });
  it('matches a hand calculation at the boundary', () => {
    // Median 1000, spread = max(1.4826 x 50, 15% x 1000) = 150, so unusual starts at 1000 + 3.5 x 150 = 1525.
    expect(score('1524.00').a).toMatchObject({ score: 49, unusual: false });
    expect(score('1525.00').a).toMatchObject({ score: 50, unusual: true });
  });
  it('flags amounts that are unusually high or low but never changes the outcome', () => {
    for (const amount of ['2500.00', '200.00']) {
      const { l, a } = score(amount);
      expect(a.unusual).toBe(true);
      expect(a.signals.map((s) => s.kind)).toEqual(['amount']);
      expect(l.outcome).toBe('RELEASE');
      expect(l.codes).toEqual([]);
    }
    expect(score('200.00').a.signals[0]!.reason).toContain('below');
  });
  it('flags a vendor paid again after a long silence', () => {
    const old = regular().map((h) => ({ ...h, paid_on: h.paid_on!.replace('2026', '2025') }));
    const { a, l } = score('1000.00', old);
    expect(a.signals.map((s) => s.kind)).toEqual(['timing']);
    expect(a.score).toBe(100);
    expect(a.signals[0]!.refs).toEqual([{ file: 'payment_history.csv', row: 5, column: 'paid_on' }]);
    expect(l.outcome).toBe('RELEASE');
  });
  it('gives no score with fewer than 4 past payments', () => {
    expect(score('9000.00', regular().slice(0, 3)).a).toEqual({ score: null, unusual: false, history_count: 3, signals: [] });
  });
  it('ignores payments dated after the payment date', () => {
    expect(score('1000.00', [...regular().slice(0, 3), hist('V1', 'A-9', '1000.00', '2026-12-30')]).a.history_count).toBe(3);
  });
  it('copes with identical amounts and same-day payments', () => {
    const same = [1, 2, 3, 4].map((n) => hist('V1', `A-${n}`, '1000.00', '2026-11-15'));
    expect(score('1100.00', same).a).toMatchObject({ unusual: false, history_count: 4 });
    expect(score('5000.00', same).a).toMatchObject({ score: 100, unusual: true });
  });
  it('lets a summary quote the score and reason, but not invented figures', () => {
    const { r, a } = score('2500.00');
    expect(validateDraft(`Line 1 is unusual, score ${a.score}. ${a.signals[0]!.reason}`, r).ok).toBe(true);
    expect(validateDraft('Line 1 is unusual, score 87 of a possible 4321.', r).ok).toBe(false);
  });
});

// ---------- chart data ----------
describe('chart data', () => {
  const cases = (name: string) => runChecks(loadInputs(readCaseDir(join(ROOT, 'tests', 'cases', name))));
  it('marks what differs between two domains', () => {
    const changed = (a: string, b: string) => diffChars(a, b).filter((p) => p.kind !== 'same');
    expect(changed('acmetraders.co', 'acme-traders.co')).toEqual([{ a: '', b: '-', kind: 'added' }]);
    expect(changed('kestrelpack.in', 'kestrelpak.in')).toEqual([{ a: 'c', b: '', kind: 'removed' }]);
    expect(changed('orchid.in', 'orchld.in')).toEqual([{ a: 'i', b: 'l', kind: 'changed' }]);
    expect(diffChars('same.in', 'same.in').every((p) => p.kind === 'same')).toBe(true);
    // Both rows of the side-by-side view rebuild the original strings.
    const parts = diffChars('acmetraders.co', 'acme-traders.co');
    expect([parts.map((p) => p.a).join(''), parts.map((p) => p.b).join('')]).toEqual(['acmetraders.co', 'acme-traders.co']);
  });
  it('gives R9 hits both domains', () => {
    const hit = cases('r9-lookalike-email').lines.flatMap((l) => l.hits).find((h) => h.code === 'R9')!;
    expect(hit.domains).toEqual({ master: 'orchidfacility.in', sender: 'orchid-facility.in', distance: 1 });
  });
  it('builds an amount profile only for R8, skipped R8 and unusual amounts', () => {
    const r = cases('r8-amount-spike');
    const p = r.lines.find((l) => l.line_no === 3)!.amount_profile!;
    expect(r.lines.find((l) => l.line_no === 3)!.codes).toEqual(['R8']);
    expect(p.r8_limit).toBeLessThan(p.amount);
    expect(p.history).toHaveLength(5);
    expect(p.history.map((h) => h.paid_on)).toEqual([...p.history.map((h) => h.paid_on)].sort());
    const thin = r.lines.find((l) => l.line_no === 11)!.amount_profile!;
    expect(thin.r8_limit).toBeUndefined();
    expect(thin.usual).toBeUndefined();
    expect(r.lines.find((l) => l.line_no === 1)!.amount_profile).toBeUndefined();
    const unusual = cases('unusual-patterns').lines.filter((l) => l.amount_profile).map((l) => l.line_no);
    expect(unusual).toEqual([2, 7]);
  });
  it('leaves outcomes exactly as before', () => {
    const r = cases('hard-combo');
    expect(r.lines.map((l) => `${l.line_no}:${l.outcome}:${l.codes.join('+')}`).join(' ')).toBe('1:HOLD:R5+R9 2:RELEASE: 3:RELEASE: 4:RELEASE: 5:RELEASE: 6:HOLD:R1 7:RELEASE: 8:REVIEW:R3 9:RELEASE: 10:RELEASE: 11:HOLD:R6 12:RELEASE:');
  });
});


// ---------- size limits ----------
describe('large inputs', () => {
  it('keeps at most 3 hits of one rule per line, notes the rest, and keeps the outcome', () => {
    const history = Array.from({ length: 12 }, (_, i) => hist('V1', 'A-100', '100.00', '2026-11-01', `UTR${i}`));
    const r = run({ ...base(), lines: [line(1, 'V1', 'A-100', '1000.00'), line(2, 'V2', 'B-200', '2000.00')], history });
    const l = r.lines.find((x) => x.line_no === 1)!;
    expect(l.outcome).toBe('HOLD');
    expect(l.hits.filter((h) => h.code === 'R1')).toHaveLength(3);
    expect(l.notes).toContain('R1 matched 12 times on this line; the first 3 are shown.');
    const r8 = l.hits.find((h) => h.code === 'R8')!;
    expect(r8.refs).toHaveLength(11);
    expect(r8.reason).toContain('12 past payments');
  });
  it('refuses a cell longer than 200 characters with its row and column', () => {
    const fx = { ...base(), lines: [line(1, 'V1', `A-${'9'.repeat(300)}`, '1000.00')] };
    let err: unknown;
    try { run(fx); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).issues).toContainEqual({ file: 'payment_batch.csv', row: 2, column: 'invoice_no', message: 'is 302 characters long; the limit is 200' });
  });
  it('charts the latest 100 past payments and keeps the full count', () => {
    const history = Array.from({ length: 150 }, (_, i) => hist('V1', `OLD-${i}`, '100.00', `2026-0${1 + Math.floor(i / 30)}-${String(1 + (i % 28)).padStart(2, '0')}`));
    const p = run({ ...base(), history }).lines.find((x) => x.line_no === 1)!.amount_profile!;
    expect(p.history).toHaveLength(100);
    expect(p.history_count).toBe(150);
    expect(p.median).toBe(10000);
  });
});
