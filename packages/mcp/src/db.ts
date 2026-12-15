/** SQLite store shared by the API server and the MCP tools (one process, one file). */
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { normInvoice, type PriorPayment, type Results } from '@prg/engine';

export type RunStatus = 'running' | 'waiting_approval' | 'waiting_input' | 'completed' | 'failed' | 'cancelled';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'used';

export interface RunRow {
  id: string;
  created_at: string;
  finished_at: string | null;
  status: RunStatus;
  instruction: string;
  input_name: string;
  run_token: string;
  trueforge_session_id: string | null;
  turn_id: string | null;
  model: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cost_usd: number;
  summary_json: string | null;
  error: string | null;
  /** 1 for a practice run (samples): its payments are pretend, never block another run and are never blocked by one. */
  practice: number;
  /** The run this one re-ran with fixes (null for a fresh upload). */
  parent_run_id: string | null;
  /** The rule settings this run checks with, fixed when it started (null: the defaults). */
  settings_json: string | null;
  /** What was fixed before this re-run, as JSON (null for a fresh upload). */
  rerun_json: string | null;
}

/** The bank's bulk-payment file of a run. Once generated the run is locked: nothing more can be paid in it. */
export interface BankFileRow {
  run_id: string;
  file_name: string;
  sha256: string;
  line_count: number;
  total_paise: number;
  content: string;
  by_name: string;
  created_at: string;
}

/** A change to the rule settings or the paying account, with who made it and why. */
export interface SettingsLogRow { seq: number; key: string; created_at: string; by_name: string; reason: string; changes_json: string }

/** A person's decision to let a REVIEW line be paid. The rule outcome stays REVIEW; this sits beside it. */
export interface OverrideRow {
  id: string;
  run_id: string;
  line_no: number;
  reason: string;
  /** Typed by the person; recorded, not verified (the app has no sign-in). */
  by_name: string;
  created_at: string;
  revoked_at: string | null;
}

export interface ApprovalRow {
  id: string;
  run_id: string;
  turn_id: string;
  thread_id: string;
  tool_call_id: string;
  tool: string;
  args_json: string;
  status: ApprovalStatus;
  created_at: string;
  decided_at: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL,
  instruction TEXT NOT NULL, input_name TEXT NOT NULL, run_token TEXT NOT NULL UNIQUE,
  trueforge_session_id TEXT, turn_id TEXT, model TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0, summary_json TEXT, error TEXT, practice INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS run_files (
  run_id TEXT NOT NULL, kind TEXT NOT NULL, filename TEXT NOT NULL, sha256 TEXT NOT NULL, path TEXT NOT NULL,
  PRIMARY KEY (run_id, filename)
);
CREATE TABLE IF NOT EXISTS run_events (
  run_id TEXT NOT NULL, seq INTEGER NOT NULL, ts TEXT NOT NULL, type TEXT NOT NULL, payload_json TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL, turn_id TEXT NOT NULL, thread_id TEXT NOT NULL, tool_call_id TEXT NOT NULL,
  tool TEXT NOT NULL, args_json TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT
);
CREATE TABLE IF NOT EXISTS check_results (
  run_id TEXT NOT NULL, seq INTEGER NOT NULL, created_at TEXT NOT NULL, results_json TEXT NOT NULL, PRIMARY KEY (run_id, seq)
);
CREATE TABLE IF NOT EXISTS investigator_notes (
  run_id TEXT NOT NULL, vendor_id TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (run_id, vendor_id)
);
CREATE TABLE IF NOT EXISTS mock_payments (
  receipt_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, batch_id TEXT NOT NULL, line_no INTEGER NOT NULL, vendor_id TEXT NOT NULL,
  amount_paise INTEGER NOT NULL, bank_account TEXT NOT NULL, ifsc TEXT NOT NULL, approval_id TEXT NOT NULL, created_at TEXT NOT NULL,
  invoice_no TEXT, invoice_key TEXT, voided_at TEXT, practice INTEGER NOT NULL DEFAULT 0,
  UNIQUE (run_id, line_no)
);
CREATE TABLE IF NOT EXISTS payout_rail_records (
  receipt_id TEXT PRIMARY KEY, rail TEXT NOT NULL, status TEXT NOT NULL, rail_ref TEXT, utr TEXT, detail TEXT
);
CREATE TABLE IF NOT EXISTS review_overrides (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL, line_no INTEGER NOT NULL, reason TEXT NOT NULL, by_name TEXT NOT NULL,
  created_at TEXT NOT NULL, revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS bank_files (
  run_id TEXT PRIMARY KEY, file_name TEXT NOT NULL, sha256 TEXT NOT NULL, line_count INTEGER NOT NULL, total_paise INTEGER NOT NULL,
  content TEXT NOT NULL, by_name TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, created_at TEXT NOT NULL, by_name TEXT NOT NULL, reason TEXT NOT NULL, changes_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mock_verification_requests (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL, vendor_id TEXT NOT NULL, to_domain TEXT NOT NULL, message TEXT NOT NULL,
  approval_id TEXT NOT NULL, created_at TEXT NOT NULL
);
`;

/** One real payment per vendor + normalised invoice, across every run. Practice and voided payments do not count. */
const PAYMENT_INDEX = `CREATE UNIQUE INDEX IF NOT EXISTS mock_payments_once_real ON mock_payments (vendor_id, invoice_key) WHERE voided_at IS NULL AND practice = 0`;

export interface PaymentInsert {
  receipt_id: string; run_id: string; batch_id: string; line_no: number; vendor_id: string; invoice_no: string;
  amount_paise: number; bank_account: string; ifsc: string; approval_id: string;
}

/** Calendar date in India for a stored UTC timestamp. */
const indiaDate = (iso: string): string => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

const now = (): string => new Date().toISOString();

/** Stable JSON for argument comparison (sorted keys; number arrays sorted). */
export function canonicalArgs(args: unknown): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      const items = v.map(norm);
      return items.every((x) => typeof x === 'number') ? [...(items as number[])].sort((a, b) => a - b) : items;
    }
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm((v as Record<string, unknown>)[k])]));
    }
    return v;
  };
  return JSON.stringify(norm(args));
}

export class Store {
  readonly db: Database.Database;

  constructor(file: string) {
    this.db = new Database(file);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(SCHEMA);
    this.migratePayments();
    this.migratePractice();
    this.migrateOverrides();
    this.addColumns('runs', ['parent_run_id TEXT', 'settings_json TEXT', 'rerun_json TEXT']);
    this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS review_overrides_active_once ON review_overrides (run_id, line_no) WHERE revoked_at IS NULL');
    this.db.exec(PAYMENT_INDEX);
  }

  /** Databases from before cross-run duplicate protection: add the columns and fill in past invoice numbers. */
  private migratePayments(): void {
    const cols = (this.db.pragma('table_info(mock_payments)') as Array<{ name: string }>).map((c) => c.name);
    if (cols.includes('invoice_key')) return;
    this.db.transaction(() => {
      for (const c of ['invoice_no', 'invoice_key', 'voided_at']) this.db.exec(`ALTER TABLE mock_payments ADD COLUMN ${c} TEXT`);
      const rows = this.db.prepare('SELECT receipt_id, run_id, line_no, vendor_id FROM mock_payments ORDER BY created_at, rowid').all() as Array<{ receipt_id: string; run_id: string; line_no: number; vendor_id: string }>;
      const seen = new Set<string>();
      for (const r of rows) {
        const invoice = this.latestResults<Results>(r.run_id)?.lines.find((l) => l.line_no === r.line_no)?.invoice_no;
        if (invoice === undefined) continue;
        // An invoice that was already paid twice keeps its key on the first payment only, so the unique index can be built.
        const key = normInvoice(invoice);
        const first = !seen.has(`${r.vendor_id}|${key}`);
        seen.add(`${r.vendor_id}|${key}`);
        this.db.prepare('UPDATE mock_payments SET invoice_no = ?, invoice_key = ? WHERE receipt_id = ?').run(invoice, first ? key : null, r.receipt_id);
      }
    })();
  }

  private addColumns(table: string, defs: string[]): void {
    const have = new Set((this.db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((c) => c.name));
    for (const def of defs) if (!have.has(def.split(' ')[0]!)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${def}`);
  }

  /**
   * Databases from before practice mode: sample runs become practice runs, so their payments stop
   * blocking uploaded batches. The old index (which counted every payment) is replaced.
   */
  private migratePractice(): void {
    const has = (table: string): boolean => (this.db.pragma(`table_info(${table})`) as Array<{ name: string }>).some((c) => c.name === 'practice');
    this.db.transaction(() => {
      if (!has('runs')) {
        this.db.exec('ALTER TABLE runs ADD COLUMN practice INTEGER NOT NULL DEFAULT 0');
        this.db.exec("UPDATE runs SET practice = 1 WHERE input_name LIKE 'sample:%'");
      }
      if (!has('mock_payments')) {
        this.db.exec('ALTER TABLE mock_payments ADD COLUMN practice INTEGER NOT NULL DEFAULT 0');
        this.db.exec('UPDATE mock_payments SET practice = 1 WHERE run_id IN (SELECT id FROM runs WHERE practice = 1)');
      }
      this.db.exec('DROP INDEX IF EXISTS mock_payments_once');
    })();
  }

  /** Add named, revocable audit records to databases created by the earlier release-anyway schema. */
  private migrateOverrides(): void {
    const cols = (this.db.pragma('table_info(review_overrides)') as Array<{ name: string }>).map((c) => c.name);
    if (['id', 'by_name', 'revoked_at'].every((name) => cols.includes(name))) return;
    this.db.transaction(() => {
      this.db.exec('ALTER TABLE review_overrides RENAME TO review_overrides_legacy');
      this.db.exec(`CREATE TABLE review_overrides (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, line_no INTEGER NOT NULL, reason TEXT NOT NULL, by_name TEXT NOT NULL,
        created_at TEXT NOT NULL, revoked_at TEXT
      )`);
      const old = this.db.prepare('SELECT run_id, line_no, reason, created_at FROM review_overrides_legacy').all() as Array<{ run_id: string; line_no: number; reason: string; created_at: string }>;
      const insert = this.db.prepare('INSERT INTO review_overrides VALUES (?, ?, ?, ?, ?, ?, NULL)');
      for (const row of old) {
        insert.run(randomUUID(), row.run_id, row.line_no, row.reason, 'Unknown (legacy override)', row.created_at);
      }
      this.db.exec('DROP TABLE review_overrides_legacy');
    })();
  }

  // ---- runs ----
  createRun(r: Pick<RunRow, 'id' | 'instruction' | 'input_name' | 'run_token' | 'model'> & { practice?: boolean } & Partial<Pick<RunRow, 'parent_run_id' | 'settings_json' | 'rerun_json'>>): void {
    this.db.prepare(`INSERT INTO runs (id, created_at, status, instruction, input_name, run_token, model, practice, parent_run_id, settings_json, rerun_json) VALUES (?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(r.id, now(), r.instruction, r.input_name, r.run_token, r.model, r.practice ? 1 : 0, r.parent_run_id ?? null, r.settings_json ?? null, r.rerun_json ?? null);
  }
  /** The run made by fixing and re-running this one, if any. */
  childRun(runId: string): RunRow | undefined {
    return this.db.prepare('SELECT * FROM runs WHERE parent_run_id = ? ORDER BY created_at, rowid LIMIT 1').get(runId) as RunRow | undefined;
  }
  getRun(id: string): RunRow | undefined {
    return this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as RunRow | undefined;
  }
  runByToken(token: string): RunRow | undefined {
    return token ? (this.db.prepare('SELECT * FROM runs WHERE run_token = ?').get(token) as RunRow | undefined) : undefined;
  }
  listRuns(): RunRow[] {
    return this.db.prepare('SELECT * FROM runs ORDER BY created_at DESC, rowid DESC').all() as RunRow[];
  }
  updateRun(id: string, patch: Partial<Omit<RunRow, 'id'>>): void {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    this.db.prepare(`UPDATE runs SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...patch, id });
  }

  // ---- files ----
  addFile(runId: string, kind: string, filename: string, sha256: string, path: string): void {
    this.db.prepare('INSERT OR REPLACE INTO run_files VALUES (?, ?, ?, ?, ?)').run(runId, kind, filename, sha256, path);
  }
  files(runId: string): Array<{ kind: string; filename: string; sha256: string; path: string }> {
    return this.db.prepare('SELECT kind, filename, sha256, path FROM run_files WHERE run_id = ? ORDER BY filename').all(runId) as never;
  }

  // ---- events ----
  addEvent(runId: string, type: string, payload: unknown): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM run_events WHERE run_id = ?').get(runId) as { seq: number };
    this.db.prepare('INSERT INTO run_events VALUES (?, ?, ?, ?, ?)').run(runId, row.seq, now(), type, JSON.stringify(payload));
    return row.seq;
  }
  events(runId: string, afterSeq = 0): Array<{ seq: number; ts: string; type: string; payload: unknown }> {
    return (this.db.prepare('SELECT seq, ts, type, payload_json FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq').all(runId, afterSeq) as Array<{ seq: number; ts: string; type: string; payload_json: string }>)
      .map((e) => ({ seq: e.seq, ts: e.ts, type: e.type, payload: JSON.parse(e.payload_json) as unknown }));
  }

  // ---- approvals ----
  addApproval(a: Omit<ApprovalRow, 'status' | 'created_at' | 'decided_at'>): void {
    this.db.prepare(`INSERT OR IGNORE INTO approvals (id, run_id, turn_id, thread_id, tool_call_id, tool, args_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`)
      .run(a.id, a.run_id, a.turn_id, a.thread_id, a.tool_call_id, a.tool, a.args_json, now());
  }
  approvals(runId: string): ApprovalRow[] {
    return this.db.prepare('SELECT * FROM approvals WHERE run_id = ? ORDER BY created_at').all(runId) as ApprovalRow[];
  }
  getApproval(id: string): ApprovalRow | undefined {
    return this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id) as ApprovalRow | undefined;
  }
  decideApproval(id: string, status: 'approved' | 'rejected'): boolean {
    return this.db.prepare(`UPDATE approvals SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'`).run(status, now(), id).changes === 1;
  }
  /** Claim an approved, unused approval for exactly this tool call. Returns its id or null. */
  consumeApproval(runId: string, tool: string, args: unknown): string | null {
    const canon = canonicalArgs(args);
    const rows = this.db.prepare(`SELECT * FROM approvals WHERE run_id = ? AND tool = ? AND status = 'approved'`).all(runId, tool) as ApprovalRow[];
    const match = rows.find((r) => canonicalArgs(JSON.parse(r.args_json)) === canon);
    if (!match) return null;
    const ok = this.db.prepare(`UPDATE approvals SET status = 'used' WHERE id = ? AND status = 'approved'`).run(match.id).changes === 1;
    return ok ? match.id : null;
  }

  // ---- check results / notes ----
  saveResults(runId: string, results: unknown): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM check_results WHERE run_id = ?').get(runId) as { seq: number };
    this.db.prepare('INSERT INTO check_results VALUES (?, ?, ?, ?)').run(runId, row.seq, now(), JSON.stringify(results));
    return row.seq;
  }
  latestResults<T>(runId: string): T | undefined {
    const row = this.db.prepare('SELECT results_json FROM check_results WHERE run_id = ? ORDER BY seq DESC LIMIT 1').get(runId) as { results_json: string } | undefined;
    return row ? (JSON.parse(row.results_json) as T) : undefined;
  }
  saveNote(runId: string, vendorId: string, note: string): void {
    // Named columns: databases from a short-lived build also have a signals_json column.
    this.db.prepare('INSERT OR REPLACE INTO investigator_notes (run_id, vendor_id, note, created_at) VALUES (?, ?, ?, ?)').run(runId, vendorId, note, now());
  }
  notes(runId: string): Record<string, string> {
    const rows = this.db.prepare('SELECT vendor_id, note FROM investigator_notes WHERE run_id = ?').all(runId) as Array<{ vendor_id: string; note: string }>;
    return Object.fromEntries(rows.map((r) => [r.vendor_id, r.note]));
  }

  // ---- review overrides ----
  addOverride(o: Pick<OverrideRow, 'id' | 'run_id' | 'line_no' | 'reason' | 'by_name'>): OverrideRow {
    const row: OverrideRow = { ...o, created_at: now(), revoked_at: null };
    this.db.prepare('INSERT INTO review_overrides (id, run_id, line_no, reason, by_name, created_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, NULL)').run(row.id, row.run_id, row.line_no, row.reason, row.by_name, row.created_at);
    return row;
  }
  /** Every override of a run, oldest first, including undone ones (audit trail). */
  overrides(runId: string): OverrideRow[] {
    return this.db.prepare('SELECT * FROM review_overrides WHERE run_id = ? ORDER BY created_at, rowid').all(runId) as OverrideRow[];
  }
  /** The override in force for each line (not undone). */
  activeOverrides(runId: string): Map<number, OverrideRow> {
    return new Map(this.overrides(runId).filter((o) => !o.revoked_at).map((o) => [o.line_no, o]));
  }
  revokeOverride(runId: string, lineNo: number): boolean {
    return this.db.prepare('UPDATE review_overrides SET revoked_at = ? WHERE run_id = ? AND line_no = ? AND revoked_at IS NULL').run(now(), runId, lineNo).changes > 0;
  }

  // ---- mock bank ----
  addPayment(p: PaymentInsert): void {
    // A practice run's payments are marked practice, so they sit outside the one-payment-per-invoice index.
    this.db.prepare(`INSERT INTO mock_payments (receipt_id, run_id, batch_id, line_no, vendor_id, amount_paise, bank_account, ifsc, approval_id, created_at, invoice_no, invoice_key, practice)
      VALUES (@receipt_id, @run_id, @batch_id, @line_no, @vendor_id, @amount_paise, @bank_account, @ifsc, @approval_id, @created_at, @invoice_no, @invoice_key,
        COALESCE((SELECT practice FROM runs WHERE id = @run_id), 0))`)
      .run({ ...p, created_at: now(), invoice_key: normInvoice(p.invoice_no) });
  }
  /**
   * Invoices really paid by every other run (practice and voided payments excluded). A practice run sees
   * none: it always starts from a clean bank, however often the same sample is run.
   */
  priorPayments(exceptRunId: string): PriorPayment[] {
    if (this.getRun(exceptRunId)?.practice) return [];
    const rows = this.db.prepare('SELECT run_id, batch_id, receipt_id, vendor_id, invoice_no, amount_paise AS amount, created_at FROM mock_payments WHERE run_id != ? AND invoice_key IS NOT NULL AND voided_at IS NULL AND practice = 0 ORDER BY created_at, rowid').all(exceptRunId) as Array<Omit<PriorPayment, 'paid_on'> & { created_at: string }>;
    return rows.map(({ created_at, ...p }) => ({ ...p, paid_on: indiaDate(created_at) }));
  }
  /** Every payment ever made, reset ones included (reporting). */
  allPayments(): Array<{ run_id: string; batch_id: string; line_no: number; vendor_id: string; invoice_no: string | null; amount_paise: number }> {
    return this.db.prepare('SELECT run_id, batch_id, line_no, vendor_id, invoice_no, amount_paise FROM mock_payments ORDER BY created_at, rowid').all() as never;
  }
  /** Real payments that block their invoice from being paid again. */
  livePaymentCount(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM mock_payments WHERE voided_at IS NULL AND practice = 0').get() as { n: number }).n;
  }
  /** Tests only (there is no reset in the app): past payments stay on record but no longer block. */
  voidPayments(): number {
    return this.db.prepare('UPDATE mock_payments SET voided_at = ? WHERE voided_at IS NULL').run(now()).changes;
  }
  /** A run's payments with the account each was paid to (for the bank file). */
  paymentDetails(runId: string): Array<{ receipt_id: string; line_no: number; vendor_id: string; invoice_no: string | null; amount_paise: number; bank_account: string; ifsc: string; rail: string }> {
    return this.db.prepare(`SELECT p.receipt_id, p.line_no, p.vendor_id, p.invoice_no, p.amount_paise, p.bank_account, p.ifsc, COALESCE(r.rail, 'mock') AS rail
      FROM mock_payments p LEFT JOIN payout_rail_records r ON r.receipt_id = p.receipt_id WHERE p.run_id = ? ORDER BY p.line_no`).all(runId) as never;
  }
  payments(runId: string): Array<{ receipt_id: string; line_no: number; vendor_id: string; amount_paise: number; created_at: string; rail: string; status: string; rail_ref: string | null; utr: string | null; detail: string | null }> {
    return this.db.prepare(`SELECT p.receipt_id, p.line_no, p.vendor_id, p.amount_paise, p.created_at,
      COALESCE(r.rail, 'mock') AS rail, COALESCE(r.status, 'PAID') AS status, r.rail_ref, r.utr, r.detail
      FROM mock_payments p LEFT JOIN payout_rail_records r ON r.receipt_id = p.receipt_id WHERE p.run_id = ? ORDER BY p.line_no`).all(runId) as never;
  }
  // ---- bank files ----
  bankFile(runId: string): BankFileRow | undefined {
    return this.db.prepare('SELECT * FROM bank_files WHERE run_id = ?').get(runId) as BankFileRow | undefined;
  }
  /** False if the run already has a bank file (there is only ever one). */
  addBankFile(f: Omit<BankFileRow, 'created_at'>): boolean {
    return this.db.prepare(`INSERT OR IGNORE INTO bank_files VALUES (@run_id, @file_name, @sha256, @line_count, @total_paise, @content, @by_name, @created_at)`)
      .run({ ...f, created_at: now() }).changes === 1;
  }

  // ---- settings (rule settings, paying account), every change logged ----
  getSetting<T>(key: string): T | null {
    const row = this.db.prepare('SELECT value_json FROM app_settings WHERE key = ?').get(key) as { value_json: string } | undefined;
    return row ? (JSON.parse(row.value_json) as T) : null;
  }
  setSetting(key: string, value: unknown, log: { by_name: string; reason: string; changes: string[] }): void {
    this.db.transaction(() => {
      this.db.prepare('INSERT INTO app_settings VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at').run(key, JSON.stringify(value), now());
      this.db.prepare('INSERT INTO settings_log (key, created_at, by_name, reason, changes_json) VALUES (?, ?, ?, ?, ?)').run(key, now(), log.by_name, log.reason, JSON.stringify(log.changes));
    })();
  }
  settingsLog(): SettingsLogRow[] {
    return this.db.prepare('SELECT * FROM settings_log ORDER BY seq DESC').all() as SettingsLogRow[];
  }

  verificationRequests(runId: string): Array<{ id: string; vendor_id: string; to_domain: string; message: string; created_at: string }> {
    return this.db.prepare('SELECT id, vendor_id, to_domain, message, created_at FROM mock_verification_requests WHERE run_id = ? ORDER BY created_at').all(runId) as never;
  }
}
