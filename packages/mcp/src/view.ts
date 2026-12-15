/**
 * Model-facing views of tool results, kept under TrueForge's large-tool-response limit
 * (6,000 tokens, about 24,000 characters, per response): long lists are paged by size.
 */
import { formatInr, vendorEmails, type Dataset, type LineResult, type Results, type RuleCode, type SourceRef } from '@prg/engine';

/** Characters per page: half the single-response limit, so two results in one turn stay under the combined one. */
export const PAGE_CHARS = 12_000;
/** Most vendors investigated by subagents in one run. */
export const MAX_INVESTIGATIONS = 10;
/** Most bank-detail verification requests drafted in one run (each needs its own approval). */
export const MAX_VERIFICATIONS = 5;
const MAX_REFS = 6;
/** Above this many lines to report, each line is shown in short form and the summary groups lines by rule. */
export const LARGE_RUN = 40;

export const refText = (r: SourceRef): string => `${r.file}${r.row === undefined ? '' : `:${r.row}`}${r.column ? `#${r.column}` : ''}`;

/** Items from offset that fit in budget characters of JSON (always at least one), and where the next page starts. */
export function page<T>(items: T[], offset: number, budget = PAGE_CHARS): { items: T[]; next_offset: number | null } {
  const out: T[] = [];
  let used = 0;
  for (let i = offset; i < items.length; i++) {
    const size = JSON.stringify(items[i]).length + 1;
    if (out.length && used + size > budget) return { items: out, next_offset: i };
    out.push(items[i] as T);
    used += size;
  }
  return { items: out, next_offset: null };
}

const cite = (refs: SourceRef[]): string[] => [
  ...refs.slice(0, MAX_REFS).map(refText),
  ...(refs.length > MAX_REFS ? [`and ${refs.length - MAX_REFS} more rows`] : []),
];

/** Lines the summary must mention: HOLD and REVIEW lines, lines with notes, and lines with an unusual pattern score. */
function reported(r: Results): LineResult[] {
  if (r.stop) return [];
  return r.lines.filter((l) => l.outcome === 'HOLD' || l.outcome === 'REVIEW' || l.notes.length || l.anomaly?.unusual);
}

function lineView(l: LineResult, short: boolean): unknown {
  if (short) {
    return {
      line_no: l.line_no, vendor_id: l.vendor_id, vendor_name: l.vendor_name, invoice_no: l.invoice_no, amount: formatInr(l.amount),
      outcome: l.outcome, codes: l.codes, source: refText({ file: 'payment_batch.csv', row: l.row }),
      reason: l.hits.find((h) => h.outcome === l.outcome)?.reason ?? l.hits[0]?.reason ?? null,
      ...(l.notes.length ? { notes: l.notes } : {}),
      ...(l.anomaly?.unusual ? { pattern_score: l.anomaly.score } : {}),
    };
  }
  return {
    line_no: l.line_no, vendor_id: l.vendor_id, vendor_name: l.vendor_name, invoice_no: l.invoice_no, amount: formatInr(l.amount),
    outcome: l.outcome, codes: l.codes, source: refText({ file: 'payment_batch.csv', row: l.row }),
    reasons: l.hits.map((h) => ({ code: h.code, reason: h.reason, refs: cite(h.refs) })),
    ...(l.notes.length ? { notes: l.notes } : {}),
    // Advisory only: never changes the outcome.
    ...(l.anomaly?.unusual ? { pattern: { score: l.anomaly.score, reasons: l.anomaly.signals.map((s) => s.reason) } } : {}),
  };
}

/** One page of the lines to report, from the saved results. */
export function linesPage(r: Results, offset: number, budget = PAGE_CHARS): { flagged_lines: unknown[]; flagged_total: number; offset: number; next_offset: number | null } {
  const lines = reported(r);
  const all = lines.map((l) => lineView(l, lines.length > LARGE_RUN));
  const p = page(all, offset, budget);
  return { flagged_lines: p.items, flagged_total: all.length, offset, next_offset: p.next_offset };
}

/**
 * Vendors worth a subagent: a HOLD or REVIEW line for a reason other than R10, and at least one email that
 * concerns them. Lookalike-domain and bank-detail holds go first; at most MAX_INVESTIGATIONS.
 */
function investigations(r: Results, ds: Dataset): { ids: string[]; skipped: number } {
  if (r.stop) return { ids: [], skipped: 0 };
  const rank = (codes: string[]): number => (codes.includes('R9') ? 0 : codes.includes('R5') ? 1 : codes.includes('R4') ? 2 : 3);
  const best = new Map<string, number>();
  for (const l of r.lines) {
    if ((l.outcome !== 'HOLD' && l.outcome !== 'REVIEW') || !l.codes.some((c) => c !== 'R10')) continue;
    best.set(l.vendor_id, Math.min(best.get(l.vendor_id) ?? 9, rank(l.codes)));
  }
  const max = r.settings?.r9MaxDistance;
  const withEmail = [...best.keys()].filter((v) => vendorEmails(ds, v, max).length > 0).sort((a, b) => (best.get(a) ?? 9) - (best.get(b) ?? 9));
  return { ids: withEmail.slice(0, MAX_INVESTIGATIONS), skipped: Math.max(0, withEmail.length - MAX_INVESTIGATIONS) };
}

/** Vendors held under R9 (lookalike email) or R5 (unverified bank change), R9 first; at most MAX_VERIFICATIONS. */
function verifications(r: Results): { ids: string[]; skipped: number } {
  if (r.stop) return { ids: [], skipped: 0 };
  const of = (code: RuleCode): string[] => r.lines.filter((l) => l.outcome === 'HOLD' && l.codes.includes(code)).map((l) => l.vendor_id);
  const all = [...new Set([...of('R9'), ...of('R5')])];
  return { ids: all.slice(0, MAX_VERIFICATIONS), skipped: Math.max(0, all.length - MAX_VERIFICATIONS) };
}

const largeRun = (r: Results): boolean => reported(r).length > LARGE_RUN;

/** For a large run: each rule code (and "pattern" for the advisory score) with the line numbers it flagged. */
function linesByCode(r: Results): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const l of reported(r)) {
    for (const c of l.codes) (out[c] ??= []).push(l.line_no);
    if (l.anomaly?.unusual) (out.pattern ??= []).push(l.line_no);
  }
  return out;
}

/** The run_checks result: headline, release list and run notes, plus the first page of lines to report. */
export function resultsView(r: Results, ds: Dataset, datasetId: string): unknown {
  const inv = investigations(r, ds);
  const ver = verifications(r);
  const head = {
    dataset_id: datasetId,
    batch_id: r.batch_id,
    payment_date: r.payment_date,
    stop: r.stop && {
      code: 'C1', reason: r.stop.reason, batch_total: formatInr(r.stop.batch_total), control_total: formatInr(r.stop.control_total),
      difference: formatInr(r.stop.difference), refs: r.stop.refs.map(refText),
    },
    headline: {
      release: `${r.headline.release.count} lines · ${formatInr(r.headline.release.amount)}`,
      hold: `${r.headline.hold.count} lines · ${formatInr(r.headline.hold.amount)} protected`,
      review: `${r.headline.review.count} lines · ${formatInr(r.headline.review.amount)}`,
    },
    run_notes: r.run_notes ?? [],
    releasable_line_nos: r.stop ? [] : r.lines.filter((l) => l.outcome === 'RELEASE').map((l) => l.line_no),
    vendors_to_investigate: inv.ids,
    ...(largeRun(r) ? { large_run: true, lines_by_code: linesByCode(r) } : {}),
    ...(inv.skipped ? { investigation_note: `${inv.skipped} more flagged ${inv.skipped === 1 ? 'vendor has' : 'vendors have'} emails; only the first ${MAX_INVESTIGATIONS} are investigated. Their emails are in the app.` } : {}),
    vendors_to_verify: ver.ids,
    ...(ver.skipped ? { verification_note: `${ver.skipped} more ${ver.skipped === 1 ? 'vendor is' : 'vendors are'} held under R5 or R9; only the first ${MAX_VERIFICATIONS} get a verification request in this run. Verify the others directly.` } : {}),
  };
  const lines = linesPage(r, 0, Math.max(2_000, PAGE_CHARS - JSON.stringify(head).length));
  return { ...head, ...lines };
}
