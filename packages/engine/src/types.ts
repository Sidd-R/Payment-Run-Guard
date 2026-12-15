/** Shared engine types. Amounts are integer paise; dates are YYYY-MM-DD strings. */
import type { RuleSettings } from './settings.ts';

/** Where a figure came from. `row` is the spreadsheet row (header = row 1). */
export interface SourceRef {
  file: string;
  row?: number;
  column?: string;
}

export interface PaymentLine {
  row: number;
  line_no: number;
  vendor_id: string;
  vendor_name: string;
  invoice_no: string;
  invoice_date: string;
  amount: number;
  bank_account: string;
  ifsc: string;
}

export interface BatchControl {
  batch_id: string;
  payment_date: string;
  control_total: number;
  currency: 'INR';
}

export type VendorStatus = 'active' | 'inactive' | 'blocked';

export interface Vendor {
  row: number;
  vendor_id: string;
  name: string;
  gstin: string;
  email_domain: string;
  bank_account: string;
  ifsc: string;
  bank_changed_on: string | null;
  callback_verified: boolean;
  status: VendorStatus;
}

export interface HistoryRow {
  row: number;
  vendor_id: string;
  invoice_no: string;
  amount: number;
  paid_on: string;
  utr: string;
}

export interface Email {
  file: string;
  from: string;
  from_domain: string;
  from_row: number;
  to: string;
  date: string;
  subject: string;
  body: string;
}

export interface Dataset {
  batch: PaymentLine[];
  control: BatchControl;
  vendors: Vendor[];
  history: HistoryRow[];
  emails: Email[];
}

export type RuleCode = 'C1' | 'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'R6' | 'R7' | 'R8' | 'R9' | 'R10';
export type Outcome = 'STOP' | 'HOLD' | 'REVIEW' | 'RELEASE';

/**
 * Side-by-side proof for a reviewer: this line next to what it was matched with (or, with one
 * column, the facts the rule used). Account numbers are masked.
 */
export interface Evidence {
  columns: [string] | [string, string];
  rows: Array<{
    label: string;
    values: [string] | [string, string];
    /** How the two values compare; same-normalised: equal once case, spaces and punctuation are ignored. */
    match?: 'same' | 'same-normalised' | 'differs';
  }>;
}

export interface Hit {
  code: RuleCode;
  outcome: 'HOLD' | 'REVIEW';
  reason: string;
  refs: SourceRef[];
  /** Missing on results saved before evidence existed, and for R8 and R9 (they have their own charts). */
  evidence?: Evidence;
  /** R10 only: the earlier run that paid this invoice. */
  earlier_run_id?: string;
  /** R9 only: the two domains, for a side-by-side view. */
  domains?: { master: string; sender: string; distance: number };
}

/** The vendor's past amounts around a line, for a chart. Set when R8 matched, R8 was skipped, or the amount is unusual. */
export interface AmountProfile {
  amount: number;
  /** The latest past payments, oldest first (at most 100; history_count is the full number). */
  history: Array<{ row: number; amount: number; paid_on: string }>;
  history_count?: number;
  median: number;
  /** R8 limit (3 x median); present when the vendor has enough history for R8. */
  r8_limit?: number;
  /** Usual range from the pattern score; present when the vendor has enough history for a score. */
  usual?: { low: number; high: number };
}

/** An invoice this app has already paid in another run. */
export interface PriorPayment {
  run_id: string;
  batch_id: string;
  receipt_id: string;
  vendor_id: string;
  invoice_no: string;
  paid_on: string;
  /** Paise; missing on payments recorded by older versions. */
  amount?: number;
}

export interface AnomalySignal {
  kind: 'amount' | 'timing';
  score: number;
  reason: string;
  refs: SourceRef[];
}

/** Advisory pattern score. Never changes an outcome. */
export interface Anomaly {
  /** 0-100, where 50 or more is unusual; null when the vendor has too little history. */
  score: number | null;
  unusual: boolean;
  history_count: number;
  /** Only the signals that are unusual, highest score first. */
  signals: AnomalySignal[];
}

export interface LineResult {
  line_no: number;
  row: number;
  vendor_id: string;
  vendor_name: string;
  invoice_no: string;
  amount: number;
  outcome: Outcome;
  codes: RuleCode[];
  /** One sentence: the reason of the first hit with the line's outcome. */
  reason: string;
  hits: Hit[];
  /** Informational notes that do not change the outcome (e.g. R8 skipped). */
  notes: string[];
  /** Missing on results saved before the score existed. */
  anomaly?: Anomaly;
  amount_profile?: AmountProfile;
  refs: SourceRef[];
}

export interface StopResult {
  code: 'C1';
  batch_total: number;
  control_total: number;
  difference: number;
  reason: string;
  refs: SourceRef[];
}

export interface Bucket {
  count: number;
  amount: number;
}

/** An email with text aimed at an AI assistant or the reviewer (advisory; never changes an outcome). */
export interface EmailAlert {
  file: string;
  signals: string[];
  /** Vendors the email concerns. */
  vendor_ids: string[];
}

export interface Results {
  batch_id: string;
  payment_date: string;
  stop: StopResult | null;
  lines: LineResult[];
  headline: { release: Bucket; hold: Bucket; review: Bucket };
  /** Notes about the whole run that do not change any outcome (e.g. R9 not checked because no emails were given). */
  run_notes: string[];
  /** Emails with prompt-injection signals (missing on results saved before this check existed). */
  email_alerts?: EmailAlert[];
  /** The rule settings the checks ran with (missing on results saved before settings existed: the defaults). */
  settings?: RuleSettings;
}
