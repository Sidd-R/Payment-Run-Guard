import { ANOMALY, fit, scoreLine } from './anomaly.ts';
import { checkGstin, gstinCheckChar } from './gstin.ts';
import { emailAlertNotes, emailAlerts } from './injection.ts';
import { FILES } from './load.ts';
import { maskAccount } from './mask.ts';
import { formatInr } from './money.ts';
import { daysBetween, levenshtein, normAccount, normIfsc, normInvoice } from './normalize.ts';
import { DEFAULT_SETTINGS, type RuleSettings } from './settings.ts';
import type { Bucket, Dataset, Email, AmountProfile, Evidence, Hit, HistoryRow, LineResult, Outcome, PaymentLine, PriorPayment, Results, RuleCode, SourceRef, Vendor } from './types.ts';

/** The default thresholds (the published rubric). A run may use other values: see RuleSettings. */
export const THRESHOLDS = {
  r3Days: DEFAULT_SETTINGS.r3Days, r5Days: DEFAULT_SETTINGS.r5Days, r8Multiple: DEFAULT_SETTINGS.r8Multiple,
  r8MinHistory: DEFAULT_SETTINGS.r8MinHistory, r9MaxDistance: DEFAULT_SETTINGS.r9MaxDistance,
};

export const RULE_LABELS: Record<RuleCode, string> = {
  C1: 'Control total mismatch',
  R1: 'Already paid in history',
  R2: 'Repeated in the batch',
  R3: 'Same amount paid recently',
  R4: 'Bank details differ from master',
  R5: 'Unverified bank change',
  R6: 'Invalid GSTIN',
  R7: 'Vendor inactive or unknown',
  R8: 'Amount far above the median',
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

/** One row of a comparison, marked same, same once normalised, or different. */
function cmp(label: string, a: string, b: string, norm?: (s: string) => string): Evidence['rows'][number] {
  return { label, values: [a, b], match: a === b ? 'same' : norm && norm(a) === norm(b) ? 'same-normalised' : 'differs' };
}
const fact = (label: string, value: string): Evidence['rows'][number] => ({ label, values: [value] });

/** Two different accounts can share their last four digits: then show six. */
function maskPair(a: string, b: string): [string, string] {
  const keep = normAccount(a).slice(-4) === normAccount(b).slice(-4) ? 6 : 4;
  return [maskAccount(a, keep), maskAccount(b, keep)];
}

function lineHits(l: PaymentLine, ds: Dataset, firstSeen: Map<string, PaymentLine>, paid: PriorPayment[], s: RuleSettings): { hits: Hit[]; notes: string[] } {
  const all: Hit[] = [];
  const notes: string[] = [];
  // Optional rules a team turned off are not checked at all (the run notes say so).
  const hits = { push: (h: Hit): void => { if (!s.off.includes(h.code)) all.push(h); } };
  const pay = ds.control.payment_date;
  const inv = normInvoice(l.invoice_no);
  const past = ds.history.filter((h) => h.vendor_id === l.vendor_id);
  const v = ds.vendors.find((x) => x.vendor_id === l.vendor_id);

  // R1: already paid.
  for (const h of past.filter((x) => normInvoice(x.invoice_no) === inv)) {
    hits.push({
      ...hold('R1', `Invoice ${l.invoice_no} was already paid as ${h.invoice_no} on ${h.paid_on} (UTR ${h.utr || 'not recorded'}, ${H} row ${h.row}).`,
        [bref(l, 'invoice_no'), href(h, 'invoice_no'), href(h, 'utr')]),
      evidence: { columns: ['This line', `Paid before · history row ${h.row}`], rows: [
        cmp('Invoice', l.invoice_no, h.invoice_no, normInvoice),
        cmp('Amount', formatInr(l.amount), formatInr(h.amount)),
        { label: 'Status', values: [`Due ${pay}`, `Paid ${h.paid_on} · UTR ${h.utr || 'not recorded'}`] },
      ] },
    });
  }

  // R10: already released by this app in another run, whatever the uploaded history says.
  const prior = paid.find((p) => p.vendor_id === l.vendor_id && normInvoice(p.invoice_no) === inv);
  if (prior) {
    hits.push({
      ...hold('R10', `Invoice ${l.invoice_no} was already released in an earlier run (batch ${prior.batch_id}, receipt ${prior.receipt_id}, on ${prior.paid_on}).`, [bref(l, 'invoice_no')]),
      earlier_run_id: prior.run_id,
      evidence: { columns: ['This line', `Earlier run · batch ${prior.batch_id}`], rows: [
        cmp('Invoice', l.invoice_no, prior.invoice_no, normInvoice),
        ...(prior.amount === undefined ? [] : [cmp('Amount', formatInr(l.amount), formatInr(prior.amount))]),
        { label: 'Status', values: [`Due ${pay}`, `Paid ${prior.paid_on} · receipt ${prior.receipt_id}`] },
      ] },
    });
  }

  // R2: repeated within the batch (every line after the first).
  const key = `${l.vendor_id}|${inv}`;
  const first = firstSeen.get(key);
  if (first && first !== l) {
    const [mine, theirs] = maskPair(l.bank_account, first.bank_account);
    hits.push({
      ...hold('R2', `Invoice ${l.invoice_no} repeats line ${first.line_no} (${B} row ${first.row}) in this batch.`,
        [bref(l, 'invoice_no'), bref(first, 'invoice_no')]),
      evidence: { columns: ['This line', `Line ${first.line_no} · row ${first.row}`], rows: [
        cmp('Invoice', l.invoice_no, first.invoice_no, normInvoice),
        cmp('Amount', formatInr(l.amount), formatInr(first.amount)),
        cmp('Invoice date', l.invoice_date, first.invoice_date),
        cmp('Bank account', mine, theirs),
      ] },
    });
  }

  // R3: same amount paid recently under a different invoice.
  const recent = past.filter((h) => {
    const d = daysBetween(h.paid_on, pay);
    return h.amount === l.amount && d >= 0 && d <= s.r3Days && normInvoice(h.invoice_no) !== inv;
  });
  for (const h of recent) {
    hits.push({
      ...review('R3', `The same amount ${formatInr(l.amount)} was paid to this vendor ${daysBetween(h.paid_on, pay)} days before the payment date under invoice ${h.invoice_no} (${H} row ${h.row}).`,
        [bref(l, 'amount'), href(h, 'amount'), href(h, 'paid_on')]),
      evidence: { columns: ['This line', `Paid ${daysBetween(h.paid_on, pay)} days earlier · history row ${h.row}`], rows: [
        cmp('Amount', formatInr(l.amount), formatInr(h.amount)),
        cmp('Invoice', l.invoice_no, h.invoice_no, normInvoice),
        { label: 'Date', values: [`Due ${pay}`, `Paid ${h.paid_on}`] },
      ] },
    });
  }

  if (!v) {
    hits.push({ ...hold('R7', `Vendor ${l.vendor_id} is not in the vendor master.`, [bref(l, 'vendor_id')]),
      evidence: { columns: ['Vendor master'], rows: [fact('Vendor id', `${l.vendor_id}: no such vendor`)] } });
  } else {
    // R4: bank details differ from the master.
    const acctDiff = normAccount(l.bank_account) !== normAccount(v.bank_account);
    const ifscDiff = normIfsc(l.ifsc) !== normIfsc(v.ifsc);
    if (acctDiff || ifscDiff) {
      const [lineAcct, masterAcct] = maskPair(l.bank_account, v.bank_account);
      const what = [acctDiff && `account ${lineAcct} vs master ${masterAcct}`, ifscDiff && `IFSC ${l.ifsc} vs master ${v.ifsc}`].filter(Boolean).join(' and ');
      hits.push({
        ...hold('R4', `Bank details differ from the vendor master (${V} row ${v.row}): ${what}.`, [
          ...(acctDiff ? [bref(l, 'bank_account'), vref(v, 'bank_account')] : []),
          ...(ifscDiff ? [bref(l, 'ifsc'), vref(v, 'ifsc')] : []),
        ]),
        evidence: { columns: ['This line', `Vendor master · row ${v.row}`], rows: [
          cmp('Bank account', lineAcct, masterAcct),
          cmp('IFSC', l.ifsc, v.ifsc, normIfsc),
        ] },
      });
    }
    // R5: recent unverified bank change.
    if (v.bank_changed_on && !v.callback_verified) {
      const d = daysBetween(v.bank_changed_on, pay);
      if (d >= 0 && d <= s.r5Days) {
        hits.push({
          ...hold('R5', `The vendor's bank account was changed on ${v.bank_changed_on}, ${d} days before the payment date, and the change has not been verified by callback.`,
            [vref(v, 'bank_changed_on'), vref(v, 'callback_verified')]),
          evidence: { columns: [`Vendor master · row ${v.row}`], rows: [
            fact('Bank account changed', `${v.bank_changed_on}, ${d} days before payment (limit ${s.r5Days})`),
            fact('Account on file', maskAccount(v.bank_account)),
            fact('Callback verified', 'No'),
          ] },
        });
      }
    }
    // R6: GSTIN.
    const problem = checkGstin(v.gstin);
    if (problem) {
      const g = v.gstin.trim().toUpperCase();
      hits.push({
        ...hold('R6', problem === 'format'
          ? `Vendor GSTIN ${v.gstin} is not in the valid GSTIN format.`
          : `Vendor GSTIN ${v.gstin} fails the check-digit test.`, [vref(v, 'gstin')]),
        evidence: { columns: [`Vendor master · row ${v.row}`], rows: [
          fact('GSTIN', v.gstin || '(blank)'),
          fact('Problem', problem === 'format'
            ? `${g.length} characters; a GSTIN is 15: state code, 10-character PAN, entity number, Z, check character`
            : `Last character should be ${gstinCheckChar(g.slice(0, 14))}, found ${g[14]}`),
        ] },
      });
    }
    // R7: status.
    if (v.status !== 'active') {
      hits.push({ ...hold('R7', `Vendor status in the master is ${v.status}.`, [vref(v, 'status')]),
        evidence: { columns: [`Vendor master · row ${v.row}`], rows: [fact('Status', v.status), fact('Payable', 'Only active vendors')] } });
    }
    // R9: lookalike sender domain.
    const invoices = ds.batch.filter((x) => x.vendor_id === l.vendor_id).map((x) => normInvoice(x.invoice_no));
    for (const e of ds.emails) {
      const dist = levenshtein(e.from_domain, v.email_domain);
      if (dist >= 1 && dist <= s.r9MaxDistance && mentions(e, v.vendor_id, [v.name, l.vendor_name], invoices)) {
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
    const over = 2 * l.amount > s.r8Multiple * m2;
    const median = formatInr(Math.round(m2 / 2));
    if (past.length >= s.r8MinHistory && over) {
      hits.push(review('R8', `Amount ${formatInr(l.amount)} is more than ${s.r8Multiple} times the median ${median} of the vendor's ${past.length} past payments.`,
        [bref(l, 'amount'), ...past.slice(0, MAX_HISTORY_REFS).map((h) => href(h, 'amount'))]));
    } else if (past.length < s.r8MinHistory && over && !s.off.includes('R8')) {
      notes.push(`R8 not applied: amount ${formatInr(l.amount)} is more than ${s.r8Multiple} times the median ${median}, but the vendor has only ${past.length} past payments (R8 needs at least ${s.r8MinHistory}).`);
    }
  }
  return { hits: capRepeats(all, notes), notes };
}

/** The outcome needs one hit; a line keeps at most this many of one rule, so a pathological file cannot balloon the results. */
export const MAX_HITS_PER_CODE = 3;
/** R8 cites the line and at most this many of the vendor's history rows (its reason gives the full count). */
export const MAX_HISTORY_REFS = 10;

function capRepeats(hits: Hit[], notes: string[]): Hit[] {
  const seen = new Map<RuleCode, number>();
  const kept = hits.filter((h) => { const n = (seen.get(h.code) ?? 0) + 1; seen.set(h.code, n); return n <= MAX_HITS_PER_CODE; });
  for (const [code, n] of seen) if (n > MAX_HITS_PER_CODE) notes.push(`${code} matched ${n} times on this line; the first ${MAX_HITS_PER_CODE} are shown.`);
  return kept;
}

/** Shown when no vendor emails were uploaded, so the reviewer knows R9 did not run. */
export const NO_EMAILS_NOTE = 'No vendor emails were provided, so R9 (lookalike-domain email) was not checked. All other checks ran as normal.';

/** The chart shows at most this many of a vendor's latest payments (the median uses all of them). */
const CHART_POINTS = 100;

/** Past amounts for the chart beside R8 and the pattern score. Only built for lines that need it. */
function amountProfile(l: PaymentLine, ds: Dataset, hits: Hit[], notes: string[], unusualAmount: boolean, s: RuleSettings): AmountProfile | undefined {
  if (!unusualAmount && !hits.some((h) => h.code === 'R8') && !notes.some((n) => n.startsWith('R8 not applied'))) return undefined;
  const past = ds.history.filter((h) => h.vendor_id === l.vendor_id);
  if (!past.length) return undefined;
  const m2 = twiceMedian(past.map((h) => h.amount));
  // The usual range uses the same history as the pattern score (payments on or before the payment date).
  const scored = past.filter((h) => h.paid_on <= ds.control.payment_date).map((h) => h.amount);
  const range = scored.length >= ANOMALY.minHistory ? fit(l.amount, scored, ANOMALY.minAmountSpread) : null;
  return {
    amount: l.amount,
    history: past.map((h) => ({ row: h.row, amount: h.amount, paid_on: h.paid_on })).sort((a, b) => a.paid_on.localeCompare(b.paid_on)).slice(-CHART_POINTS),
    history_count: past.length,
    median: m2 / 2,
    ...(past.length >= s.r8MinHistory && !s.off.includes('R8') ? { r8_limit: Math.round((s.r8Multiple * m2) / 2) } : {}),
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

/**
 * Apply C1 and R1–R10 to a loaded dataset. Pure and deterministic. `paid` lists invoices released in other runs;
 * `settings` are the team's thresholds (the rubric by default).
 */
export function runChecks(ds: Dataset, paid: PriorPayment[] = [], settings: RuleSettings = DEFAULT_SETTINGS): Results {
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
    const { hits, notes } = lineHits(l, ds, firstSeen, paid, settings);
    const anomaly = scoreLine(l, ds, settings.unusualScore);
    const lineOutcome = outcomeOf(hits);
    const outcome: Outcome = stop ? 'STOP' : lineOutcome;
    const codes = [...new Set(hits.map((h) => h.code))].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
    const lead = hits.find((h) => h.outcome === lineOutcome);
    return {
      line_no: l.line_no, row: l.row, vendor_id: l.vendor_id, vendor_name: l.vendor_name, invoice_no: l.invoice_no, amount: l.amount,
      outcome, codes: stop ? ['C1', ...codes] : codes,
      reason: stop ? 'Run stopped: the batch total does not match the control total.' : lead?.reason ?? 'No rule matched; safe to release.',
      hits, notes, anomaly, amount_profile: amountProfile(l, ds, hits, notes, anomaly.signals.some((s) => s.kind === 'amount'), settings), refs: [bref(l)],
    };
  });

  const alerts = emailAlerts(ds, settings.r9MaxDistance);
  return {
    batch_id: ds.control.batch_id,
    payment_date: ds.control.payment_date,
    stop,
    lines,
    headline: { release: bucket(lines, 'RELEASE'), hold: bucket(lines, 'HOLD'), review: bucket(lines, 'REVIEW') },
    run_notes: stop ? [] : [
      ...(ds.emails.length === 0 && !settings.off.includes('R9') ? [NO_EMAILS_NOTE] : []),
      ...(settings.off.length ? [`${settings.off.join(', ')} ${settings.off.length === 1 ? 'is' : 'are'} turned off in Rule settings, so ${settings.off.length === 1 ? 'it was' : 'they were'} not checked.`] : []),
      ...emailAlertNotes(alerts),
    ],
    email_alerts: stop ? [] : alerts,
    settings,
  };
}
