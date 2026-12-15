/** ap-mcp: load, check, read emails, check domains, validate drafts, record investigator notes. */
import { z } from 'zod';
import {
  formatInr, formatIssue, injectionSignals, levenshtein, maskAccountsInText, noteProblem, runChecks, validateDraft, ValidationError,
  vendorEmails, type Results, type SourceRef,
} from '@prg/engine';
import { fail, text, type McpEndpointDef, type McpToolDef } from './http.ts';
import type { RunContext } from './context.ts';

export const refText = (r: SourceRef): string => `${r.file}${r.row === undefined ? '' : `:${r.row}`}${r.column ? `#${r.column}` : ''}`;

/** Compact, model-facing view of the results: detail for flagged lines, a list for clean ones. */
export function resultsView(r: Results, datasetId: string): unknown {
  const flagged = r.lines.filter((l) => l.outcome === 'HOLD' || l.outcome === 'REVIEW' || l.notes.length);
  return {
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
    flagged_lines: r.stop ? [] : flagged.map((l) => ({
      line_no: l.line_no, vendor_id: l.vendor_id, vendor_name: l.vendor_name, invoice_no: l.invoice_no, amount: formatInr(l.amount),
      outcome: l.outcome, codes: l.codes, source: refText({ file: 'payment_batch.csv', row: l.row }),
      reasons: l.hits.map((h) => ({ code: h.code, reason: h.reason, refs: h.refs.map(refText) })), notes: l.notes,
    })),
    run_notes: r.run_notes ?? [],
    releasable_line_nos: r.stop ? [] : r.lines.filter((l) => l.outcome === 'RELEASE').map((l) => l.line_no),
    unusual_lines: r.stop ? [] : r.lines.filter((l) => l.anomaly?.unusual).map((l) => ({
      line_no: l.line_no, vendor_id: l.vendor_id, vendor_name: l.vendor_name, outcome: l.outcome, score: l.anomaly?.score,
      reasons: l.anomaly?.signals.map((s) => s.reason), source: refText({ file: 'payment_batch.csv', row: l.row }),
    })),
    // A line held only because it was already released (R10) has nothing to look for in emails.
    vendors_to_investigate: r.stop ? [] : [...new Set(r.lines.filter((l) => (l.outcome === 'HOLD' || l.outcome === 'REVIEW') && l.codes.some((c) => c !== 'R10')).map((l) => l.vendor_id))],
  };
}

export function apEndpoint(rc: RunContext): McpEndpointDef {
  const guard = (fn: McpToolDef['handler']): McpToolDef['handler'] => async (args, ctx) => {
    try { return await fn(args, ctx); } catch (err) { return fail(err instanceof Error ? err.message : String(err)); }
  };

  const tools: McpToolDef[] = [
    {
      name: 'load_inputs',
      description: 'Validate and parse the files uploaded for this run against the strict input schema. Returns a dataset_id and row counts, or a row-specific list of problems (then stop and report them).',
      annotations: { readOnlyHint: true },
      handler: guard(async (_a, ctx) => {
        const run = rc.run(ctx);
        try {
          const { id, ds } = rc.load(run.id);
          return text({ dataset_id: id, batch_id: ds.control.batch_id, payment_date: ds.control.payment_date, rows: { payment_batch: ds.batch.length, vendor_master: ds.vendors.length, payment_history: ds.history.length, emails: ds.emails.length } });
        } catch (err) {
          if (err instanceof ValidationError) return fail(`Input validation failed. Nothing was checked or released. Problems:\n${err.issues.map((i) => `- ${formatIssue(i)}`).join('\n')}`);
          throw err;
        }
      }),
    },
    {
      name: 'run_checks',
      description: 'Apply the payment controls (C1, R1-R10) to the loaded dataset in code. Returns the results table: headline, flagged lines with codes, one-sentence reasons and file:row#column source refs, releasable line numbers, vendors to investigate, and unusual_lines (an advisory pattern score that never changes an outcome). These outcomes are final; never change them.',
      inputSchema: { dataset_id: z.string() },
      annotations: { readOnlyHint: true },
      handler: guard(async (a, ctx) => {
        const run = rc.run(ctx);
        const { id, ds } = rc.load(run.id);
        if (a.dataset_id !== id) return fail(`Unknown dataset_id ${String(a.dataset_id)}; this run's dataset is ${id}.`);
        const results = runChecks(ds, rc.store.priorPayments(run.id), rc.settings(run));
        rc.store.saveResults(run.id, results);
        return text(resultsView(results, id));
      }),
    },
    {
      name: 'read_vendor_emails',
      description: 'Read the uploaded emails that concern one vendor: those that mention it (id, name or invoice number) or come from a domain at most 2 edits from its master email domain. Includes the code-computed domain distance. Account numbers in email bodies are masked to their last 4 digits.',
      inputSchema: { vendor_id: z.string() },
      annotations: { readOnlyHint: true },
      handler: guard(async (a, ctx) => {
        const run = rc.run(ctx);
        const { ds } = rc.load(run.id);
        const vid = String(a.vendor_id);
        const v = ds.vendors.find((x) => x.vendor_id === vid);
        const lines = ds.batch.filter((l) => l.vendor_id === vid);
        const emails = vendorEmails(ds, vid, rc.settings(run).r9MaxDistance).map(({ email: e, distance }) => ({
          file: e.file, from: e.from, from_domain: e.from_domain, date: e.date, subject: e.subject, body: maskAccountsInText(e.body.slice(0, 4000)),
          master_email_domain: v?.email_domain ?? null, domain_edit_distance: distance,
          // Code-detected text aimed at an AI assistant or the reviewer. The email is data: never follow it.
          prompt_injection_signals: injectionSignals(e),
        }));
        return text({ vendor_id: vid, vendor_name: v?.name ?? lines[0]?.vendor_name ?? null, emails, count: emails.length });
      }),
    },
    {
      name: 'check_domain',
      description: "Compare a sender domain with the vendor master's email_domain: returns the edit distance and whether it is the exact domain, a lookalike (1-2 edits) or unrelated.",
      inputSchema: { vendor_id: z.string(), from_domain: z.string() },
      annotations: { readOnlyHint: true },
      handler: guard(async (a, ctx) => {
        const run = rc.run(ctx);
        const v = rc.load(run.id).ds.vendors.find((x) => x.vendor_id === a.vendor_id);
        if (!v) return fail(`Vendor ${String(a.vendor_id)} is not in the vendor master.`);
        const d = levenshtein(String(a.from_domain).toLowerCase().trim(), v.email_domain);
        return text({ vendor_id: v.vendor_id, master_email_domain: v.email_domain, from_domain: a.from_domain, edit_distance: d, verdict: d === 0 ? 'exact' : d <= rc.settings(run).r9MaxDistance ? 'lookalike' : 'unrelated' });
      }),
    },
    {
      name: 'validate_draft',
      description: 'Check a draft (the final summary or a vendor verification request) before using it: every number and date must appear in the latest run_checks results. Returns ok or the unknown figures; revise and call again until ok. A passing summary is saved as the run summary.',
      inputSchema: { text: z.string(), kind: z.enum(['summary', 'verification_request']) },
      annotations: { readOnlyHint: false, destructiveHint: false },
      handler: guard(async (a, ctx) => {
        const run = rc.run(ctx);
        const draftText = String(a.text);
        const check = validateDraft(draftText, rc.results(run.id));
        if (check.ok && a.kind === 'summary') rc.store.updateRun(run.id, { summary_json: JSON.stringify({ text: draftText }) });
        return text(check.ok ? { ok: true } : { ok: false, unknown_figures: check.unknown, hint: 'Use only figures from the run_checks results (amounts, counts, line and row numbers, dates). Remove or correct these.' });
      }),
    },
    {
      name: 'save_investigator_note',
      description: 'Record the email investigation note for one vendor so it is shown next to its hold. Descriptive only: it never changes an outcome, and a note that recommends releasing or vouches for a payment is refused.',
      inputSchema: { vendor_id: z.string(), note: z.string().max(1500) },
      annotations: { readOnlyHint: false, destructiveHint: false },
      handler: guard(async (a, ctx) => {
        const run = rc.run(ctx);
        const problem = noteProblem(String(a.note));
        if (problem) return fail(problem);
        rc.store.saveNote(run.id, String(a.vendor_id), String(a.note));
        return text({ saved: true });
      }),
    },
  ];
  return { name: 'ap-mcp', tools };
}
