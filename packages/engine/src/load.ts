import { parseCsv, type CsvRecord } from './csv.ts';
import { parseAmount } from './money.ts';
import type { BatchControl, Dataset, Email, HistoryRow, PaymentLine, Vendor, VendorStatus } from './types.ts';

export const FILES = {
  batch: 'payment_batch.csv',
  control: 'batch_control.json',
  vendors: 'vendor_master.csv',
  history: 'payment_history.csv',
} as const;

export const HEADERS = {
  batch: ['line_no', 'vendor_id', 'vendor_name', 'invoice_no', 'invoice_date', 'amount', 'bank_account', 'ifsc'],
  vendors: ['vendor_id', 'name', 'gstin', 'email_domain', 'bank_account', 'ifsc', 'bank_changed_on', 'callback_verified', 'status'],
  history: ['vendor_id', 'invoice_no', 'amount', 'paid_on', 'utr'],
} as const;

export const LIMITS = { batch: 200, vendors: 300, history: 2000, emails: 50 };
/** Longest CSV cell, batch id and email file name: a huge value would be repeated in every reason that quotes it. */
export const MAX_CELL = 200;
export const MAX_EMAIL_NAME = 120;

export interface Issue {
  file: string;
  row?: number;
  column?: string;
  message: string;
}

export class ValidationError extends Error {
  constructor(readonly issues: Issue[]) {
    super(issues.map(formatIssue).join('\n'));
    this.name = 'ValidationError';
  }
}

export function formatIssue(i: Issue): string {
  const where = [i.file, i.row === undefined ? '' : `row ${i.row}`, i.column ?? ''].filter(Boolean).join(' ');
  return `${where}: ${i.message}`;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function isDate(s: string): boolean {
  return DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
}

type Row = Record<string, string>;

/** Check the header and turn records into column→value maps. */
function table(file: string, text: string | undefined, header: readonly string[], limit: number, issues: Issue[]): Array<{ row: number; v: Row }> {
  if (text === undefined) {
    issues.push({ file, message: 'required file is missing' });
    return [];
  }
  const [head, ...records] = parseCsv(text);
  const got = head?.cells.map((h) => h.trim()) ?? [];
  const missing = header.filter((h) => !got.includes(h));
  const extra = got.filter((h) => !header.includes(h));
  if (missing.length || extra.length) {
    issues.push({
      file,
      row: 1,
      message: `header must be exactly: ${header.join(', ')}` +
        (missing.length ? `; missing ${missing.join(', ')}` : '') +
        (extra.length ? `; unexpected ${extra.join(', ')}` : ''),
    });
    return [];
  }
  if (records.length > limit) issues.push({ file, message: `has ${records.length} rows; the limit is ${limit}` });
  return records.map((r: CsvRecord) => {
    if (r.cells.length !== got.length) {
      issues.push({ file, row: r.row, message: `has ${r.cells.length} cells, expected ${got.length}` });
    }
    const v: Row = {};
    got.forEach((h, i) => {
      const cell = (r.cells[i] ?? '').trim();
      if (cell.length > MAX_CELL) issues.push({ file, row: r.row, column: h, message: `is ${cell.length} characters long; the limit is ${MAX_CELL}` });
      v[h] = cell.slice(0, MAX_CELL);
    });
    return { row: r.row, v };
  });
}

function need(file: string, row: number, v: Row, cols: readonly string[], issues: Issue[]): boolean {
  let ok = true;
  for (const c of cols) {
    if (!v[c]) { issues.push({ file, row, column: c, message: 'is empty' }); ok = false; }
  }
  return ok;
}

function amount(file: string, row: number, text: string, issues: Issue[]): number {
  const paise = parseAmount(text);
  if (paise === null || paise === 0) {
    issues.push({ file, row, column: 'amount', message: `"${text}" is not a positive amount with at most 2 decimals` });
    return 0;
  }
  return paise;
}

/**
 * Bank details are written into the bank file, so only digits (with optional spaces or hyphens between
 * them) and a well-formed IFSC are accepted: a comma, quote or line break could add a payment record.
 */
function bankDetails(file: string, row: number, v: Row, issues: Issue[]): void {
  const acct = v.bank_account ?? '';
  const digits = acct.replace(/\D/g, '').length;
  if (acct && (!/^\d[\d -]*\d$/.test(acct) || digits < 9 || digits > 18)) {
    issues.push({ file, row, column: 'bank_account', message: `"${acct}" is not a bank account number: 9 to 18 digits, optionally grouped with spaces or hyphens` });
  }
  const ifsc = (v.ifsc ?? '').toUpperCase();
  if (ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
    issues.push({ file, row, column: 'ifsc', message: `"${v.ifsc}" is not an IFSC: 4 letters, a zero, then 6 letters or digits (like ABCD0123456)` });
  }
}

function date(file: string, row: number, column: string, text: string, issues: Issue[]): void {
  if (!isDate(text)) issues.push({ file, row, column, message: `"${text}" is not a date in YYYY-MM-DD form` });
}

function loadBatch(text: string | undefined, issues: Issue[]): PaymentLine[] {
  const f = FILES.batch;
  const seen = new Map<number, number>();
  const rows = table(f, text, HEADERS.batch, LIMITS.batch, issues);
  if (text !== undefined && rows.length === 0 && !issues.some((i) => i.file === f)) issues.push({ file: f, message: 'has no payment lines' });
  return rows.map(({ row, v }) => {
    need(f, row, v, ['line_no', 'vendor_id', 'invoice_no', 'invoice_date', 'amount', 'bank_account', 'ifsc'], issues);
    const lineNo = Number(v.line_no);
    if (!/^\d+$/.test(v.line_no ?? '')) issues.push({ file: f, row, column: 'line_no', message: `"${v.line_no}" is not a whole number` });
    else if (seen.has(lineNo)) issues.push({ file: f, row, column: 'line_no', message: `${lineNo} repeats row ${seen.get(lineNo)}` });
    else seen.set(lineNo, row);
    if (v.invoice_date) date(f, row, 'invoice_date', v.invoice_date, issues);
    bankDetails(f, row, v, issues);
    return {
      row, line_no: lineNo, vendor_id: v.vendor_id ?? '', vendor_name: v.vendor_name ?? '',
      invoice_no: v.invoice_no ?? '', invoice_date: v.invoice_date ?? '',
      amount: v.amount ? amount(f, row, v.amount, issues) : 0,
      bank_account: v.bank_account ?? '', ifsc: v.ifsc ?? '',
    };
  });
}

function loadControl(text: string | undefined, issues: Issue[]): BatchControl {
  const f = FILES.control;
  const out: BatchControl = { batch_id: '', payment_date: '', control_total: 0, currency: 'INR' };
  if (text === undefined) { issues.push({ file: f, message: 'required file is missing' }); return out; }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { issues.push({ file: f, message: 'is not valid JSON' }); return out; }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) { issues.push({ file: f, message: 'must be a JSON object' }); return out; }
  const o = raw as Record<string, unknown>;
  const str = (k: string): string => (typeof o[k] === 'string' || typeof o[k] === 'number' ? String(o[k]).trim() : '');
  out.batch_id = str('batch_id');
  out.payment_date = str('payment_date');
  if (!out.batch_id) issues.push({ file: f, column: 'batch_id', message: 'is missing' });
  if (out.batch_id.length > MAX_CELL) { issues.push({ file: f, column: 'batch_id', message: `is ${out.batch_id.length} characters long; the limit is ${MAX_CELL}` }); out.batch_id = out.batch_id.slice(0, MAX_CELL); }
  if (!isDate(out.payment_date)) issues.push({ file: f, column: 'payment_date', message: `"${out.payment_date}" is not a date in YYYY-MM-DD form` });
  const total = parseAmount(str('control_total'));
  if (total === null) issues.push({ file: f, column: 'control_total', message: `"${str('control_total')}" is not an amount with at most 2 decimals` });
  out.control_total = total ?? 0;
  if (o.currency !== 'INR') issues.push({ file: f, column: 'currency', message: `must be "INR", got ${JSON.stringify(o.currency)}` });
  return out;
}

const STATUSES: VendorStatus[] = ['active', 'inactive', 'blocked'];

function loadVendors(text: string | undefined, issues: Issue[]): Vendor[] {
  const f = FILES.vendors;
  const seen = new Map<string, number>();
  return table(f, text, HEADERS.vendors, LIMITS.vendors, issues).map(({ row, v }) => {
    need(f, row, v, ['vendor_id', 'name', 'gstin', 'email_domain', 'bank_account', 'ifsc', 'callback_verified', 'status'], issues);
    const id = v.vendor_id ?? '';
    if (id && seen.has(id)) issues.push({ file: f, row, column: 'vendor_id', message: `${id} repeats row ${seen.get(id)}` });
    else seen.set(id, row);
    if (v.bank_changed_on) date(f, row, 'bank_changed_on', v.bank_changed_on, issues);
    bankDetails(f, row, v, issues);
    const cb = (v.callback_verified ?? '').toLowerCase();
    if (v.callback_verified && cb !== 'true' && cb !== 'false') issues.push({ file: f, row, column: 'callback_verified', message: `must be true or false, got "${v.callback_verified}"` });
    const status = (v.status ?? '').toLowerCase() as VendorStatus;
    if (v.status && !STATUSES.includes(status)) issues.push({ file: f, row, column: 'status', message: `must be active, inactive or blocked, got "${v.status}"` });
    return {
      row, vendor_id: id, name: v.name ?? '', gstin: v.gstin ?? '', email_domain: (v.email_domain ?? '').toLowerCase(),
      bank_account: v.bank_account ?? '', ifsc: v.ifsc ?? '', bank_changed_on: v.bank_changed_on || null,
      callback_verified: cb === 'true', status,
    };
  });
}

function loadHistory(text: string | undefined, issues: Issue[]): HistoryRow[] {
  const f = FILES.history;
  return table(f, text, HEADERS.history, LIMITS.history, issues).map(({ row, v }) => {
    need(f, row, v, ['vendor_id', 'invoice_no', 'amount', 'paid_on'], issues);
    if (v.paid_on) date(f, row, 'paid_on', v.paid_on, issues);
    return {
      row, vendor_id: v.vendor_id ?? '', invoice_no: v.invoice_no ?? '',
      amount: v.amount ? amount(f, row, v.amount, issues) : 0, paid_on: v.paid_on ?? '', utr: v.utr ?? '',
    };
  });
}

/** Parse one email: header lines, a blank line, then the body. */
export function parseEmail(file: string, text: string, issues: Issue[]): Email | null {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const headers: Record<string, { value: string; row: number }> = {};
  let i = 0;
  for (; i < lines.length && lines[i]?.trim() !== ''; i++) {
    const m = /^([A-Za-z-]+):\s*(.*)$/.exec(lines[i] ?? '');
    if (m?.[1] && m[2] !== undefined) headers[m[1].toLowerCase()] = { value: m[2].trim(), row: i + 1 };
  }
  const missing = ['from', 'to', 'date', 'subject'].filter((h) => !headers[h]);
  if (missing.length) {
    issues.push({ file, message: `missing header line(s): ${missing.map((h) => h[0]?.toUpperCase() + h.slice(1) + ':').join(' ')}` });
    return null;
  }
  const from = headers.from!;
  const domain = /@([A-Za-z0-9.-]+)/.exec(from.value)?.[1]?.toLowerCase();
  if (!domain) {
    issues.push({ file, row: from.row, column: 'From', message: `"${from.value}" has no email address` });
    return null;
  }
  return {
    file, from: from.value, from_domain: domain, from_row: from.row, to: headers.to!.value,
    date: headers.date!.value, subject: headers.subject!.value, body: lines.slice(i + 1).join('\n'),
  };
}

/**
 * Validate and parse the uploaded files. Keys are file names; emails are
 * keyed `emails/<name>.txt`. Throws ValidationError listing every problem.
 */
export function loadInputs(files: Record<string, string>): Dataset {
  const issues: Issue[] = [];
  const batch = loadBatch(files[FILES.batch], issues);
  const control = loadControl(files[FILES.control], issues);
  const vendors = loadVendors(files[FILES.vendors], issues);
  const history = loadHistory(files[FILES.history], issues);
  const emailNames = Object.keys(files).filter((k) => k.startsWith('emails/')).sort();
  if (emailNames.length > LIMITS.emails) issues.push({ file: 'emails/', message: `has ${emailNames.length} files; the limit is ${LIMITS.emails}` });
  for (const n of emailNames) if (n.length > MAX_EMAIL_NAME) issues.push({ file: `${n.slice(0, 40)}…`, message: `file name is ${n.length} characters long; the limit is ${MAX_EMAIL_NAME}` });
  const emails = emailNames
    .map((name) => parseEmail(name, files[name] ?? '', issues))
    .filter((e): e is Email => e !== null);
  if (issues.length) throw new ValidationError(issues);
  return { batch, control, vendors, history, emails };
}
