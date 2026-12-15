import type { ReactNode } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Anomaly, Results, SourceRef } from '@prg/engine';
import type { FixAction, FixRequest, OverrideRow, Payment, VendorRisk } from '@/lib/api';
import { alertsByVendor, InjectionNote } from './InjectionNote';
import { Evidence } from './Evidence';
import { LineFix, type FixState } from './Fixes';
import { OverrideNote } from './Override';
import { AmountChart, DomainDiff } from './Charts';
import { RiskReason, RiskTag } from './RiskTag';
import { SummaryText } from './SummaryText';
import { formatInr } from '@/lib/format';
import { Figure } from './Figure';
import { CodeChip, OutcomePill } from './Pills';
import { RefLink } from './SourceSheet';
import { ReviewQueue, type ReleaseAnywayState } from './ReviewQueue';

const ORDER = { STOP: 0, HOLD: 1, REVIEW: 2, RELEASE: 3 } as const;

/** Advisory pattern score: the reasons when unusual. Never part of the outcome. */
function PatternNote({ a, onOpen }: { a: Anomaly; onOpen: (r: SourceRef) => void }) {
  return (
    <div className="mt-2 space-y-1 rounded-md bg-review-bg px-2.5 py-1.5 text-xs">
      <p><span className="font-medium">Unusual pattern, score {a.score} of 100.</span> Advisory only; the outcome is unchanged.</p>
      {a.signals.map((s) => (
        <div key={s.kind}>
          <p>{s.reason}</p>
          <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5">{s.refs.map((r, i) => <RefLink key={i} r={r} onOpen={onOpen} />)}</p>
        </div>
      ))}
    </div>
  );
}

/** Override actions are only available once the follow-up turn has finished. */
export interface OverrideActions {
  undo: (lineNo: number) => Promise<void>;
}

/** Fixes staged on held lines, sent together by the re-run bar. */
export interface FixControls {
  state: FixState;
  staged: FixRequest[];
  stage: (f: FixRequest) => void;
  unstage: (lineNo: number, action: FixAction) => void;
}

export function ResultPanel({ runId, results, summary, notes, risk = {}, payments, overrides = [], actions, releaseAnyway, onReleaseAnyway, onOpen, fix, fixedBefore, top, afterVerdict }: {
  runId: string;
  results: Results;
  risk?: Record<string, VendorRisk>;
  summary: { text: string; validated?: boolean } | null;
  notes: Record<string, string>;
  payments: Payment[];
  overrides?: OverrideRow[];
  actions?: OverrideActions;
  /** Release anyway is enabled only once the run has finished its own releases and emails. */
  releaseAnyway: ReleaseAnywayState;
  onReleaseAnyway: (lineNo: number, reason: string, by: string) => Promise<void>;
  onOpen: (r: SourceRef) => void;
  fix?: FixControls;
  /** On a re-run: what was fixed on each line before it ran. */
  fixedBefore?: Map<number, string[]>;
  /** Shown above the verdict (the re-run summary). */
  top?: ReactNode;
  /** Shown under the verdict (the bank file). */
  afterVerdict?: ReactNode;
}) {
  const overrideByLine = new Map(overrides.filter((o) => !o.revoked_at).map((o) => [o.line_no, o]));
  const h = results.headline;
  const paid = new Map(payments.map((p) => [p.line_no, p]));
  const paidTotal = payments.reduce((s, p) => s + p.amount_paise, 0);
  const lines = [...results.lines].sort((a, b) => ORDER[a.outcome] - ORDER[b.outcome] || a.line_no - b.line_no);
  const emailAlerts = alertsByVendor(results);

  return (
    <div className="space-y-6">
      {top}
      {results.stop ? (
        <section className="rounded-xl border-2 border-stop bg-card p-5">
          <p className="flex items-center gap-2 text-sm font-medium"><ShieldAlert className="size-4" aria-hidden />Run stopped (C1). Nothing was released.</p>
          <p className="num mt-2 text-3xl font-semibold tracking-tight">Control total off by {formatInr(Math.abs(results.stop.difference))}</p>
          <p className="mt-2 max-w-[70ch] text-sm text-muted-foreground">{results.stop.reason}</p>
          <p className="mt-2 flex flex-wrap gap-3">{results.stop.refs.map((r, i) => <RefLink key={i} r={r} onOpen={onOpen} />)}</p>
        </section>
      ) : (
        <section aria-label="Verdict" className="grid grid-cols-1 gap-5 rounded-xl border bg-card p-5 sm:grid-cols-3">
          <Figure tone="hold" value={formatInr(h.hold.amount)} label={`Held ${h.hold.count} line${h.hold.count === 1 ? '' : 's'} · protected`} />
          <Figure tone="review" value={String(h.review.count)} label={`Review ${h.review.count === 1 ? 'line' : 'lines'} · ${formatInr(h.review.amount)}`} />
          <Figure tone="release" value={formatInr(payments.length ? paidTotal : h.release.amount)}
            label={payments.length ? `Released ${payments.length} line${payments.length === 1 ? '' : 's'}` : `Release ${h.release.count} line${h.release.count === 1 ? '' : 's'} after approval`} />
        </section>
      )}

      {afterVerdict}

      {(results.run_notes ?? []).map((n, i) => (
        <p key={i} role="note" className="flex items-start gap-2 rounded-xl border border-review/40 bg-card px-4 py-3 text-sm">
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-review" aria-hidden />{n}
        </p>
      ))}

      {summary && (
        <section aria-labelledby="summary-title" className="rounded-xl border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="summary-title" className="font-semibold">Agent summary</h2>
            {summary.validated === false
              ? <span className="text-xs text-review">Not checked by validate_draft</span>
              : <span className="flex items-center gap-1 text-xs text-release"><ShieldCheck className="size-3.5" aria-hidden />Every figure traced to the results</span>}
          </div>
          <SummaryText text={summary.text} onOpen={onOpen} />
        </section>
      )}

      <ReviewQueue runId={runId} results={results} payments={payments} overrides={overrides} state={releaseAnyway} onRelease={onReleaseAnyway} onUndo={actions?.undo} onOpen={onOpen} />

      <section aria-labelledby="lines-title">
        <h2 id="lines-title" className="font-semibold">Payment lines</h2>
        <div className="mt-2 overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-sm">
            <thead className="border-b text-left text-muted-foreground">
              <tr>{['Line', 'Vendor and invoice', 'Amount', 'Outcome', 'Reason and sources'].map((c) => <th key={c} className={`px-3 py-2 font-medium ${c === 'Amount' ? 'text-right' : ''}`}>{c}</th>)}</tr>
            </thead>
            <tbody>
              {lines.map((l) => {
                const note = notes[l.vendor_id];
                const injection = emailAlerts.get(l.vendor_id);
                const flagged = l.outcome === 'HOLD' || l.outcome === 'REVIEW';
                const receipt = paid.get(l.line_no);
                const override = overrideByLine.get(l.line_no);
                return (
                  <tr key={l.line_no} id={`line-${l.line_no}`} className="scroll-mt-20 border-b align-top last:border-0 target:bg-accent/40">
                    <td className="num px-3 py-3">
                      <span className="font-semibold">{l.line_no}</span>
                      <span className="block"><RefLink r={{ file: 'payment_batch.csv', row: l.row }} onOpen={onOpen} /></span>
                    </td>
                    <td className="px-3 py-3">
                      <span className="font-medium">{l.vendor_name || l.vendor_id}</span>
                      <span className="num block text-xs whitespace-nowrap text-muted-foreground">{l.vendor_id} · {l.invoice_no}</span>
                      {risk[l.vendor_id] && <div className="mt-1.5"><RiskTag r={risk[l.vendor_id]!} /><RiskReason r={risk[l.vendor_id]!} /></div>}
                    </td>
                    <td className="num px-3 py-3 text-right font-medium whitespace-nowrap">{formatInr(l.amount)}</td>
                    <td className="px-3 py-3">
                      <OutcomePill outcome={l.outcome} />
                      {l.codes.length > 0 && <span className="mt-1.5 flex flex-wrap gap-1">{l.codes.map((c) => <CodeChip key={c} code={c} />)}</span>}
                      {l.anomaly && <span className="num mt-1.5 block text-xs whitespace-nowrap text-muted-foreground" title={l.anomaly.score === null ? `No pattern score: ${l.anomaly.history_count} past payments, and it needs at least 4.` : 'Advisory pattern score, 0 to 100. 50 or more is unusual for this vendor.'}>Pattern {l.anomaly.score ?? 'n/a'}</span>}
                    </td>
                    <td className="min-w-[28ch] px-3 py-3">
                      {flagged ? (
                        <ul className="space-y-2">
                          {l.hits.map((hit, i) => (
                            <li key={i}>
                              <p><span className="font-medium">{hit.code}</span> {hit.reason}</p>
                              <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5">{hit.refs.map((r, j) => <RefLink key={j} r={r} onOpen={onOpen} />)}
                                {hit.earlier_run_id && <Link to={`/runs/${hit.earlier_run_id}`} className="rounded text-xs text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">Open the earlier run</Link>}
                              </p>
                              {hit.domains && <DomainDiff d={hit.domains} />}
                              {hit.evidence && <Evidence e={hit.evidence} tone={hit.outcome} />}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-muted-foreground">{l.reason}</p>
                      )}
                      {fixedBefore?.get(l.line_no)?.map((t, i) => <p key={i} className="mt-2 rounded-md bg-accent px-2.5 py-1.5 text-xs"><span className="font-medium">Fixed before this run:</span> {t}</p>)}
                      {l.notes.map((n, i) => <p key={i} className="mt-2 text-xs text-muted-foreground">{n}</p>)}
                      {l.amount_profile && <AmountChart p={l.amount_profile} outcome={l.outcome} />}
                      {l.anomaly?.unusual && <PatternNote a={l.anomaly} onOpen={onOpen} />}
                      {injection && <InjectionNote alerts={injection} />}
                      {note && flagged && <p className="mt-2 rounded-md bg-muted px-2.5 py-1.5 text-xs"><span className="font-medium">Investigator (AI, descriptive only):</span> {note}</p>}
                      {override && <OverrideNote o={override} paid={Boolean(receipt)} onUndo={actions ? () => actions.undo(l.line_no) : undefined} />}
                      {receipt && (
                        <p className="num mt-1 text-xs text-release">
                          {receipt.rail === 'cashfree-sandbox'
                            ? <>Paid via Cashfree sandbox · {receipt.status.toLowerCase()} · transfer {receipt.rail_ref ?? 'pending'}{receipt.utr ? ` · UTR ${receipt.utr}` : ''} · receipt {receipt.receipt_id}</>
                            : <>Paid · receipt {receipt.receipt_id}</>}
                        </p>
                      )}
                      {fix && !receipt && !override && (
                        <LineFix line={l} state={fix.state} staged={fix.staged.filter((f) => f.line_no === l.line_no)}
                          onStage={fix.stage} onUnstage={(a) => fix.unstage(l.line_no, a)} />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

    </div>
  );
}
