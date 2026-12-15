/**
 * Fix and re-run: a reviewer fixes held lines in the app (drop a line, pay the account on file,
 * correct a GSTIN, record a callback), and the corrected batch runs again as a new run linked to
 * this one. The original files are never changed; the new run gets corrected copies, and every
 * fix is recorded with who made it.
 */
import { checkGstin, csvCell, formatInr, loadInputs, maskAccount, parseCsv, toRupeeString, type Dataset, type Results, type RuleCode } from '@prg/engine';
import { HttpError } from './errors.ts';

export type FixAction = 'remove' | 'use_master_bank' | 'correct_gstin' | 'record_callback';
export const FIX_ACTIONS: readonly FixAction[] = ['remove', 'use_master_bank', 'correct_gstin', 'record_callback'];

/** What a reviewer asks for one line. value: the new GSTIN; note: what the callback confirmed. */
export interface FixRequest { line_no: number; action: FixAction; value?: string; note?: string }

/** A fix as applied and recorded on the new run. */
export interface AppliedFix { line_no: number; action: FixAction; code: RuleCode | null; text: string; note?: string }

export interface RerunRecord {
  from_run_id: string;
  by_name: string;
  created_at: string;
  fixes: AppliedFix[];
  /** Lines already paid in the original run: they are not paid again, so they are left out. */
  left_out_paid: number[];
  control_total: { from: number; to: number };
}

/** The rule a fix answers. Remove answers any flag. */
const FIX_RULE: Record<Exclude<FixAction, 'remove'>, RuleCode> = { use_master_bank: 'R4', correct_gstin: 'R6', record_callback: 'R5' };

function rewriteCsv(text: string, edit: (cell: (col: string) => string, set: (col: string, v: string) => void) => boolean): string {
  const [head, ...rows] = parseCsv(text);
  if (!head) return text;
  const cols = head.cells.map((c) => c.trim().toLowerCase());
  const out = [head.cells];
  for (const r of rows) {
    const cells = [...r.cells];
    const keep = edit((col) => cells[cols.indexOf(col)] ?? '', (col, v) => { cells[cols.indexOf(col)] = v; });
    if (keep) out.push(cells);
  }
  return `${out.map((cells) => cells.map(csvCell).join(',')).join('\n')}\n`;
}

/**
 * Corrected copies of the run's files, and the record of what changed. Lines paid in the original
 * run and removed lines are left out, and the control total drops by exactly their amounts.
 */
export function applyFixes(runId: string, files: Record<string, string>, results: Results, paidLines: number[], fixes: FixRequest[], byName: string): { files: Record<string, string>; record: RerunRecord } {
  if (results.stop) throw new HttpError(409, 'The run is stopped (C1): correct the batch or the control total and upload it again.');
  if (!Array.isArray(fixes) || !fixes.length) throw new HttpError(400, 'Choose at least one fix.');
  const ds: Dataset = loadInputs(files);
  const byNo = new Map(results.lines.map((l) => [l.line_no, l]));
  const paid = new Set(paidLines);
  const applied: AppliedFix[] = [];
  const seen = new Set<string>();
  const removed = new Set<number>();
  const bank = new Map<number, { account: string; ifsc: string }>();
  const gstin = new Map<string, string>();
  const callback = new Set<string>();

  for (const f of fixes) {
    const line = byNo.get(Number(f?.line_no));
    if (!line) throw new HttpError(400, `Line ${String(f?.line_no)} is not in this batch.`);
    if (!FIX_ACTIONS.includes(f.action)) throw new HttpError(400, `Line ${line.line_no}: unknown fix "${String(f.action)}".`);
    if (paid.has(line.line_no)) throw new HttpError(409, `Line ${line.line_no} is already paid, so there is nothing to fix.`);
    if (seen.has(`${line.line_no}|${f.action}`)) throw new HttpError(400, `Line ${line.line_no}: the same fix is listed twice.`);
    seen.add(`${line.line_no}|${f.action}`);
    const v = ds.vendors.find((x) => x.vendor_id === line.vendor_id);
    const codes = line.hits.map((h) => h.code);

    if (f.action === 'remove') {
      if (line.outcome !== 'HOLD' && line.outcome !== 'REVIEW') throw new HttpError(400, `Line ${line.line_no} is not held or in review; there is no reason to remove it.`);
      removed.add(line.line_no);
      applied.push({ line_no: line.line_no, action: 'remove', code: line.codes[0] ?? null, text: `Removed from the batch (${line.codes.join(', ')}): ${line.reason}` });
      continue;
    }
    const rule = FIX_RULE[f.action];
    if (!codes.includes(rule)) throw new HttpError(400, `Line ${line.line_no} has no ${rule} hold, so "${f.action}" does not apply.`);
    if (!v) throw new HttpError(400, `Vendor ${line.vendor_id} is not in the vendor master.`);
    const batchLine = ds.batch.find((b) => b.line_no === line.line_no)!;

    if (f.action === 'use_master_bank') {
      bank.set(line.line_no, { account: v.bank_account, ifsc: v.ifsc });
      applied.push({ line_no: line.line_no, action: f.action, code: rule,
        text: `Bank details set to the account on file (${maskAccount(v.bank_account)}, ${v.ifsc}); the batch had ${maskAccount(batchLine.bank_account)}, ${batchLine.ifsc}.` });
    } else if (f.action === 'correct_gstin') {
      const g = String(f.value ?? '').trim().toUpperCase();
      const problem = checkGstin(g);
      if (problem) throw new HttpError(400, `Line ${line.line_no}: ${g || 'the GSTIN'} is not a valid GSTIN (${problem === 'format' ? 'wrong format' : 'the check character does not match'}).`);
      if (g === v.gstin.trim().toUpperCase()) throw new HttpError(400, `Line ${line.line_no}: that is the GSTIN already on file.`);
      const other = gstin.get(v.vendor_id);
      if (other && other !== g) throw new HttpError(400, `Vendor ${v.vendor_id} was given two different GSTINs.`);
      gstin.set(v.vendor_id, g);
      applied.push({ line_no: line.line_no, action: f.action, code: rule, text: `GSTIN of ${v.name || v.vendor_id} corrected from ${v.gstin} to ${g} in the vendor master.` });
    } else {
      const note = String(f.note ?? '').trim();
      if (note.length < 10 || note.length > 500) throw new HttpError(400, `Line ${line.line_no}: say who you called and what they confirmed (10 to 500 characters).`);
      callback.add(v.vendor_id);
      applied.push({ line_no: line.line_no, action: f.action, code: rule, note,
        text: `Bank change of ${v.name || v.vendor_id} verified by callback on the number on file: "${note}"` });
    }
  }
  for (const n of removed) {
    if (applied.some((a) => a.line_no === n && a.action !== 'remove')) throw new HttpError(400, `Line ${n}: either remove it or fix it, not both.`);
  }

  const carried = results.lines.filter((l) => !paid.has(l.line_no) && !removed.has(l.line_no));
  if (!carried.length) throw new HttpError(400, 'Nothing is left to run: every line is either paid or removed.');
  const to = carried.reduce((s, l) => s + l.amount, 0);

  const out = { ...files };
  out['payment_batch.csv'] = rewriteCsv(files['payment_batch.csv'] ?? '', (cell, set) => {
    const n = Number(cell('line_no'));
    if (paid.has(n) || removed.has(n)) return false;
    const b = bank.get(n);
    if (b) { set('bank_account', b.account); set('ifsc', b.ifsc); }
    return true;
  });
  if (gstin.size || callback.size) {
    out['vendor_master.csv'] = rewriteCsv(files['vendor_master.csv'] ?? '', (cell, set) => {
      const id = cell('vendor_id').trim();
      const g = gstin.get(id);
      if (g) set('gstin', g);
      if (callback.has(id)) set('callback_verified', 'true');
      return true;
    });
  }
  const control = JSON.parse(files['batch_control.json'] ?? '{}') as Record<string, unknown>;
  out['batch_control.json'] = `${JSON.stringify({ ...control, control_total: toRupeeString(to) }, null, 2)}\n`;
  loadInputs(out); // the corrected batch must still be a valid upload

  return {
    files: out,
    record: {
      from_run_id: runId, by_name: byName, created_at: new Date().toISOString(),
      fixes: applied.sort((a, b) => a.line_no - b.line_no),
      left_out_paid: [...paid].filter((n) => byNo.has(n)).sort((a, b) => a - b),
      control_total: { from: ds.control.control_total, to },
    },
  };
}

/** How the re-run turned out against the run it fixed: the holds it cleared, those still held, and the lines removed. */
export function rerunOutcome(parent: Results, child: Results | null, rec: RerunRecord): { cleared: number[]; still_held: number[]; removed: number[]; new_holds: number[] } | null {
  if (!child) return null;
  const now = new Map(child.lines.map((l) => [l.line_no, l.outcome]));
  const wasHeld = parent.lines.filter((l) => l.outcome === 'HOLD').map((l) => l.line_no);
  const removed = rec.fixes.filter((f) => f.action === 'remove').map((f) => f.line_no);
  return {
    cleared: wasHeld.filter((n) => now.has(n) && now.get(n) !== 'HOLD' && now.get(n) !== 'STOP'),
    still_held: wasHeld.filter((n) => now.get(n) === 'HOLD'),
    removed,
    new_holds: child.lines.filter((l) => l.outcome === 'HOLD' && !wasHeld.includes(l.line_no)).map((l) => l.line_no),
  };
}

/** One sentence for the change log, e.g. "Control total ₹21,68,265.24 → ₹14,86,637.09". */
export const controlText = (c: RerunRecord['control_total']): string => `Control total ${formatInr(c.from)} → ${formatInr(c.to)}`;
