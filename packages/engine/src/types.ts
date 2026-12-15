/** Shared engine types. Amounts are integer paise; dates are YYYY-MM-DD strings. */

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

export interface Hit {
  code: RuleCode;
  outcome: 'HOLD' | 'REVIEW';
  reason: string;
  refs: SourceRef[];
  /** R10 only: the earlier run that paid this invoice. */
  earlier_run_id?: string;
}

/** An invoice this app has already paid in another run. */
export interface PriorPayment {
  run_id: string;
  batch_id: string;
  receipt_id: string;
  vendor_id: string;
  invoice_no: string;
  paid_on: string;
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

export interface Results {
  batch_id: string;
  payment_date: string;
  stop: StopResult | null;
  lines: LineResult[];
  headline: { release: Bucket; hold: Bucket; review: Bucket };
  /** Notes about the whole run that do not change any outcome (e.g. R9 not checked because no emails were given). */
  run_notes: string[];
}
