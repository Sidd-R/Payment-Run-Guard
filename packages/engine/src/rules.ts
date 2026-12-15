import { ANOMALY, fit, scoreLine } from './anomaly.ts';
import { checkGstin } from './gstin.ts';
import { FILES } from './load.ts';
import { maskAccount } from './mask.ts';
import { formatInr } from './money.ts';
import { daysBetween, levenshtein, normAccount, normIfsc, normInvoice } from './normalize.ts';
import type { Bucket, Dataset, Email, AmountProfile, Hit, HistoryRow, LineResult, Outcome, PaymentLine, PriorPayment, Results, RuleCode, SourceRef, Vendor } from './types.ts';

export const THRESHOLDS = { r3Days: 7, r5Days: 30, r8Multiple: 3, r8MinHistory: 3, r9MaxDistance: 2 };

export const RULE_LABELS: Record<RuleCode, string> = {
  C1: 'Control total mismatch',
  R1: 'Already paid in history',
  R2: 'Repeated in the batch',
  R3: 'Same amount paid recently',
  R4: 'Bank details differ from master',
  R5: 'Unverified bank change',
  R6: 'Invalid GSTIN',
  R7: 'Vendor inactive or unknown',
  R8: 'Amount above 3 times the median',
  R9: 'Lookalike email domain',
  R10: 'Already released in an earlier run',
};

const B = FILES.batch;
const V = FILES.vendors;
const H = FILES.history;

const bref = (l: PaymentLine, column?: string): SourceRef => ({ file: B, row: l.row, column });
const vref = (v: Vendor, column?: string): SourceRef => ({ file: V, row: v.row, column });
const href = (h: HistoryRow, column?: string): SourceRef => ({ file: H, row: h.row, column });

const hold = (code: RuleCode, reason: string, refs: SourceRef[]): Hit => ({ code, outcome: 'HOLD', reason, refs });
const review = (code: RuleCode, reason: string, refs: SourceRef[]): Hit => ({ code, outcome: 'REVIEW', reason, refs });

/** Median ×2 as an integer, so comparisons stay exact in paise. */
function twiceMedian(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? 2 * (s[mid] ?? 0) : (s[mid - 1] ?? 0) + (s[mid] ?? 0);
}

/** Does the email mention this vendor by id, name or one of its batch invoice numbers? */
export function mentions(email: Email, vendorId: string, names: string[], invoices: string[]): boolean {
  const text = `${email.subject}\n${email.body}`;
  const idRe = new RegExp(`(^|[^A-Za-z0-9])${vendorId.replace(/[^A-Za-z0-9]/g, '\\$&')}([^A-Za-z0-9]|$)`, 'i');
  if (vendorId && idRe.test(text)) return true;
  const flat = text.toLowerCase().replace(/\s+/g, ' ');
  if (names.some((n) => n.trim() && flat.includes(n.toLowerCase().replace(/\s+/g, ' ').trim()))) return true;
  // Invoice numbers: compare normalised tokens and adjacent token pairs ("inv 0042").
  const tokens = text.split(/\s+/).map(normInvoice).filter(Boolean);
  const grams = new Set(tokens);
  tokens.forEach((t, i) => { if (tokens[i + 1]) grams.add(t + tokens[i + 1]); });
  return invoices.some((inv) => inv && grams.has(inv));
}

/** Two different accounts can share their last four digits: then show six. */
function maskPair(a: string, b: string): [string, string] {
  const keep = normAccount(a).slice(-4) === normAccount(b).slice(-4) ? 6 : 4;
  return [maskAccount(a, keep), maskAccount(b, keep)];
}

function lineHits(l: PaymentLine, ds: Dataset, firstSeen: Map<string, PaymentLine>, paid: PriorPayment[]): { hits: Hit[]; notes: string[] } {
  const hits: Hit[] = [];
  const notes: string[] = [];
  const pay = ds.control.payment_date;
  const inv = normInvoice(l.invoice_no);
  const past = ds.history.filter((h) => h.vendor_id === l.vendor_id);
  const v = ds.vendors.find((x) => x.vendor_id === l.vendor_id);

  // R1: already paid.
  for (const h of past.filter((x) => normInvoice(x.invoice_no) === inv)) {
    hits.push(hold('R1', `Invoice ${l.invoice_no} was already paid as ${h.invoice_no} on ${h.paid_on} (UTR ${h.utr || 'not recorded'}, ${H} row ${h.row}).`,
      [bref(l, 'invoice_no'), href(h, 'invoice_no'), href(h, 'utr')]));
  }

  // R10: already released by this app in another run, whatever the uploaded history says.
  const prior = paid.find((p) => p.vendor_id === l.vendor_id && normInvoice(p.invoice_no) === inv);
  if (prior) {
    hits.push({
      ...hold('R10', `Invoice ${l.invoice_no} was already released in an earlier run (batch ${prior.batch_id}, receipt ${prior.receipt_id}, on ${prior.paid_on}).`, [bref(l, 'invoice_no')]),
      earlier_run_id: prior.run_id,
    });
  }

  // R2: repeated within the batch (every line after the first).
  const key = `${l.vendor_id}|${inv}`;
  const first = firstSeen.get(key);
  if (first && first !== l) {
    hits.push(hold('R2', `Invoice ${l.invoice_no} repeats line ${first.line_no} (${B} row ${first.row}) in this batch.`,
      [bref(l, 'invoice_no'), bref(first, 'invoice_no')]));
  }

  // R3: same amount paid recently under a different invoice.
  const recent = past.filter((h) => {
    const d = daysBetween(h.paid_on, pay);
    return h.amount === l.amount && d >= 0 && d <= THRESHOLDS.r3Days && normInvoice(h.invoice_no) !== inv;
  });
  for (const h of recent) {
    hits.push(review('R3', `The same amount ${formatInr(l.amount)} was paid to this vendor ${daysBetween(h.paid_on, pay)} days before the payment date under invoice ${h.invoice_no} (${H} row ${h.row}).`,
      [bref(l, 'amount'), href(h, 'amount'), href(h, 'paid_on')]));
  }

  if (!v) {
    hits.push(hold('R7', `Vendor ${l.vendor_id} is not in the vendor master.`, [bref(l, 'vendor_id')]));
  } else {
    // R4: bank details differ from the master.
    const acctDiff = normAccount(l.bank_account) !== normAccount(v.bank_account);
    const ifscDiff = normIfsc(l.ifsc) !== normIfsc(v.ifsc);
    if (acctDiff || ifscDiff) {
      const [lineAcct, masterAcct] = maskPair(l.bank_account, v.bank_account);
      const what = [acctDiff && `account ${lineAcct} vs master ${masterAcct}`, ifscDiff && `IFSC ${l.ifsc} vs master ${v.ifsc}`].filter(Boolean).join(' and ');
      hits.push(hold('R4', `Bank details differ from the vendor master (${V} row ${v.row}): ${what}.`, [
        ...(acctDiff ? [bref(l, 'bank_account'), vref(v, 'bank_account')] : []),
        ...(ifscDiff ? [bref(l, 'ifsc'), vref(v, 'ifsc')] : []),
      ]));
    }
    // R5: recent unverified bank change.
    if (v.bank_changed_on && !v.callback_verified) {
      const d = daysBetween(v.bank_changed_on, pay);
      if (d >= 0 && d <= THRESHOLDS.r5Days) {
        hits.push(hold('R5', `The vendor's bank account was changed on ${v.bank_changed_on}, ${d} days before the payment date, and the change has not been verified by callback.`,
          [vref(v, 'bank_changed_on'), vref(v, 'callback_verified')]));
      }
    }
    // R6: GSTIN.
    const problem = checkGstin(v.gstin);
    if (problem) {
      hits.push(hold('R6', problem === 'format'
        ? `Vendor GSTIN ${v.gstin} is not in the valid GSTIN format.`
        : `Vendor GSTIN ${v.gstin} fails the check-digit test.`, [vref(v, 'gstin')]));
    }
    // R7: status.
    if (v.status !== 'active') {
      hits.push(hold('R7', `Vendor status in the master is ${v.status}.`, [vref(v, 'status')]));
    }
    // R9: lookalike sender domain.
    const invoices = ds.batch.filter((x) => x.vendor_id === l.vendor_id).map((x) => normInvoice(x.invoice_no));
    for (const e of ds.emails) {
      const dist = levenshtein(e.from_domain, v.email_domain);
      if (dist >= 1 && dist <= THRESHOLDS.r9MaxDistance && mentions(e, v.vendor_id, [v.name, l.vendor_name], invoices)) {
        hits.push({
          ...hold('R9', `Email ${e.file} about this vendor came from ${e.from_domain}, a lookalike of the vendor's domain ${v.email_domain}.`,
            [{ file: e.file, row: e.from_row, column: 'From' }, vref(v, 'email_domain')]),
          domains: { master: v.email_domain, sender: e.from_domain, distance: dist },
        });
      }
    }
  }

  // R8: unusually large amount.
  if (past.length > 0) {
    const m2 = twiceMedian(past.map((h) => h.amount));
    const over = 2 * l.amount > THRESHOLDS.r8Multiple * m2;
    const median = formatInr(Math.round(m2 / 2));
    if (past.length >= THRESHOLDS.r8MinHistory && over) {
      hits.push(review('R8', `Amount ${formatInr(l.amount)} is more than 3 times the median ${median} of the vendor's ${past.length} past payments.`,
        [bref(l, 'amount'), ...past.map((h) => href(h, 'amount'))]));
    } else if (past.length < THRESHOLDS.r8MinHistory && over) {
      notes.push(`R8 not applied: amount ${formatInr(l.amount)} is more than 3 times the median ${median}, but the vendor has only ${past.length} past payments (R8 needs at least 3).`);
    }
  }
  return { hits, notes };
}

/** Shown when no vendor emails were uploaded, so the reviewer knows R9 did not run. */
export const NO_EMAILS_NOTE = 'No vendor emails were provided, so R9 (lookalike-domain email) was not checked. All other checks ran as normal.';

/** Past amounts for the chart beside R8 and the pattern score. Only built for lines that need it. */
function amountProfile(l: PaymentLine, ds: Dataset, hits: Hit[], notes: string[], unusualAmount: boolean): AmountProfile | undefined {
  if (!unusualAmount && !hits.some((h) => h.code === 'R8') && !notes.some((n) => n.startsWith('R8 not applied'))) return undefined;
  const past = ds.history.filter((h) => h.vendor_id === l.vendor_id);
  if (!past.length) return undefined;
  const m2 = twiceMedian(past.map((h) => h.amount));
  // The usual range uses the same history as the pattern score (payments on or before the payment date).
  const scored = past.filter((h) => h.paid_on <= ds.control.payment_date).map((h) => h.amount);
  const range = scored.length >= ANOMALY.minHistory ? fit(l.amount, scored, ANOMALY.minAmountSpread) : null;
  return {
    amount: l.amount,
    history: past.map((h) => ({ row: h.row, amount: h.amount, paid_on: h.paid_on })).sort((a, b) => a.paid_on.localeCompare(b.paid_on)),
    median: m2 / 2,
    ...(past.length >= THRESHOLDS.r8MinHistory ? { r8_limit: (THRESHOLDS.r8Multiple * m2) / 2 } : {}),
    ...(range ? { usual: { low: range.low, high: range.high } } : {}),
  };
}

const ORDER: RuleCode[] = ['C1', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9', 'R10'];

function outcomeOf(hits: Hit[]): Outcome {
  if (hits.some((h) => h.outcome === 'HOLD')) return 'HOLD';
  if (hits.length) return 'REVIEW';
  return 'RELEASE';
}

function bucket(lines: LineResult[], o: Outcome): Bucket {
  const sel = lines.filter((l) => l.outcome === o);
  return { count: sel.length, amount: sel.reduce((s, l) => s + l.amount, 0) };
}

/** Apply C1 and R1–R10 to a loaded dataset. Pure and deterministic. `paid` lists invoices released in other runs. */
export function runChecks(ds: Dataset, paid: PriorPayment[] = []): Results {
  const sorted = [...ds.batch].sort((a, b) => a.line_no - b.line_no);
  const firstSeen = new Map<string, PaymentLine>();
  for (const l of sorted) {
    const key = `${l.vendor_id}|${normInvoice(l.invoice_no)}`;
    if (!firstSeen.has(key)) firstSeen.set(key, l);
  }

  const total = ds.batch.reduce((s, l) => s + l.amount, 0);
  const diff = total - ds.control.control_total;
  const stop = diff === 0 ? null : {
    code: 'C1' as const,
    batch_total: total,
    control_total: ds.control.control_total,
    difference: diff,
    reason: `The batch adds up to ${formatInr(total)} but the control total is ${formatInr(ds.control.control_total)}: a difference of ${formatInr(Math.abs(diff))}. Nothing can be released until the batch is corrected.`,
    refs: [{ file: FILES.control, column: 'control_total' }, { file: B, column: 'amount' }],
  };

  const lines: LineResult[] = sorted.map((l) => {
    const { hits, notes } = lineHits(l, ds, firstSeen, paid);
    const anomaly = scoreLine(l, ds);
    const lineOutcome = outcomeOf(hits);
    const outcome: Outcome = stop ? 'STOP' : lineOutcome;
    const codes = [...new Set(hits.map((h) => h.code))].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
    const lead = hits.find((h) => h.outcome === lineOutcome);
    return {
      line_no: l.line_no, row: l.row, vendor_id: l.vendor_id, vendor_name: l.vendor_name, invoice_no: l.invoice_no, amount: l.amount,
      outcome, codes: stop ? ['C1', ...codes] : codes,
      reason: stop ? 'Run stopped: the batch total does not match the control total.' : lead?.reason ?? 'No rule matched; safe to release.',
      hits, notes, anomaly, amount_profile: amountProfile(l, ds, hits, notes, anomaly.signals.some((s) => s.kind === 'amount')), refs: [bref(l)],
    };
  });

  return {
    batch_id: ds.control.batch_id,
    payment_date: ds.control.payment_date,
    stop,
    lines,
    headline: { release: bucket(lines, 'RELEASE'), hold: bucket(lines, 'HOLD'), review: bucket(lines, 'REVIEW') },
    run_notes: !stop && ds.emails.length === 0 ? [NO_EMAILS_NOTE] : [],
  };
}
