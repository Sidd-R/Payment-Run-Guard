import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Download, Loader2, Printer } from 'lucide-react';
import { DEFAULT_SETTINGS, settingsChanges, type SourceRef } from '@prg/engine';
import { Button } from '@/components/ui/button';
import { riskEventText } from '@/components/RiskTag';
import { api, type RunDetail } from '@/lib/api';
import { formatInr, formatTime, STATUS_LABEL } from '@/lib/format';

const ref = (r: SourceRef): string => `${r.file}${r.row === undefined ? '' : `:${r.row}`}${r.column ? `#${r.column}` : ''}`;
const when = (iso: string | null): string => (iso ? formatTime(iso) : '—');
const TOOL: Record<string, string> = { release_payment_batch: 'Release payments', send_vendor_verification_request: 'Send verification request' };

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="mt-6 break-inside-avoid-page"><h2 className="border-b pb-1 text-sm font-semibold">{title}</h2><div className="mt-2">{children}</div></section>;
}

/** Printable audit report for one run (browser print → Save as PDF). */
export function ReportPage() {
  const { id = '' } = useParams();
  const [d, setD] = useState<RunDetail | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api.run(id).then(setD).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e))); }, [id]);

  if (error) return <main className="mx-auto max-w-3xl px-6 py-16 text-hold">{error}</main>;
  if (!d) return <main className="mx-auto flex max-w-3xl items-center gap-2 px-6 py-16 text-muted-foreground"><Loader2 className="animate-spin" />Loading report</main>;
  const { run, results: r } = d;
  const paid = new Map(d.payments.map((p) => [p.line_no, p]));
  const overrides = d.overrides ?? [];
  const active = new Map(overrides.filter((o) => !o.revoked_at).map((o) => [o.line_no, o]));
  /** Approvals the app created when a person pressed Pay on overridden lines. */
  const manual = (id: string): boolean => id.startsWith('manual-');
  const settingsUsed = r ? settingsChanges(DEFAULT_SETTINGS, r.settings ?? DEFAULT_SETTINGS) : [];
  const fixes = d.rerun?.fixes ?? [];

  return (
    <main className="mx-auto max-w-[960px] px-6 py-8 print:max-w-none print:p-0">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link to={`/runs/${id}`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-3.5" />Back to the run</Link>
        <div className="flex gap-2">
          {r && <Button asChild variant="outline"><a href={api.auditCsvUrl(id)} download><Download />Download CSV</a></Button>}
          <Button onClick={() => window.print()}><Printer />Print or save as PDF</Button>
        </div>
      </div>

      <article className="rounded-xl border bg-card p-8 text-sm shadow-sm print:rounded-none print:border-0 print:p-0 print:shadow-none">
        <header className="flex items-start justify-between gap-4 border-b pb-4">
          <div>
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Payment Run Guard · audit report</p>
            <h1 className="mt-1 text-xl font-semibold tracking-tight">{r?.batch_id ?? 'Payment run'}</h1>
          </div>
          <p className="text-right text-xs text-muted-foreground">Generated {formatTime(new Date().toISOString())}</p>
        </header>

        <dl className="num mt-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 sm:grid-cols-[auto_1fr_auto_1fr]">
          <dt className="text-muted-foreground">Payment date</dt><dd>{r?.payment_date ?? '—'}</dd>
          <dt className="text-muted-foreground">Status</dt><dd>{STATUS_LABEL[run.status] ?? run.status}{run.practice ? ' · practice run (pretend payments)' : ''}</dd>
          <dt className="text-muted-foreground">Run id</dt><dd className="break-all">{run.id}</dd>
          <dt className="text-muted-foreground">Model</dt><dd>{run.model ?? '—'}</dd>
          <dt className="text-muted-foreground">Started</dt><dd>{when(run.created_at)}</dd>
          <dt className="text-muted-foreground">Finished</dt><dd>{when(run.finished_at)}</dd>
          <dt className="text-muted-foreground">Input</dt><dd>{run.input_name}</dd>
          <dt className="text-muted-foreground">Instruction</dt><dd>{run.instruction}</dd>
          {r && <><dt className="text-muted-foreground">Rule settings</dt><dd>{settingsUsed.length ? settingsUsed.join('; ') : 'Default (the published rubric)'}</dd></>}
          {d.rerun && <><dt className="text-muted-foreground">Re-run of</dt><dd className="break-all">{d.rerun.from_batch_id ?? 'batch'} · run {d.rerun.from_run_id}</dd></>}
        </dl>

        {!r && <p className="mt-6 text-muted-foreground">This run ended before the payment controls ran, so there are no results to report.</p>}
        {r && (
          <>
            <Section title="Result">
              {r.stop
                ? <p><span className="font-semibold">Stopped (C1).</span> {r.stop.reason} Sources: {r.stop.refs.map(ref).join(', ')}.</p>
                : <p className="num">Release {r.headline.release.count} lines · {formatInr(r.headline.release.amount)} &nbsp;|&nbsp; Held {r.headline.hold.count} lines · {formatInr(r.headline.hold.amount)} &nbsp;|&nbsp; Review {r.headline.review.count} lines · {formatInr(r.headline.review.amount)}</p>}
              {d.payments.length > 0 && <p className="num mt-1">Paid {d.payments.length} line{d.payments.length === 1 ? '' : 's'} · {formatInr(d.payments.reduce((s, p) => s + p.amount_paise, 0))}</p>}
              {(r.run_notes ?? []).map((n, i) => <p key={i} className="mt-1 text-muted-foreground">{n}</p>)}
            </Section>

            {run.summary && (
              <Section title={`Agent summary${run.summary.validated === false ? ' (not checked by validate_draft)' : ' (every figure traced to the results)'}`}>
                <p className="leading-relaxed whitespace-pre-wrap">{run.summary.text}</p>
              </Section>
            )}

            {d.rerun && (
              <Section title="Fixed before this run">
                <table className="num w-full border-collapse text-xs">
                  <thead className="text-left text-muted-foreground"><tr>{['Line', 'Fix'].map((h) => <th key={h} className="border-b px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
                  <tbody>{fixes.map((f, i) => <tr key={i} className="border-b align-top"><td className="px-2 py-1.5">{f.line_no}</td><td className="px-2 py-1.5">{f.text}</td></tr>)}</tbody>
                </table>
                <p className="mt-2 text-xs text-muted-foreground">
                  Fixed by {d.rerun.by_name}, {when(d.rerun.created_at)}. Control total {formatInr(d.rerun.control_total.from)} → {formatInr(d.rerun.control_total.to)}.
                  {d.rerun.left_out_paid.length > 0 && ` Lines ${d.rerun.left_out_paid.join(', ')} were left out: already paid in the original run.`}
                  {d.rerun.outcome && ` Result: ${d.rerun.outcome.cleared.length} hold(s) cleared, ${d.rerun.outcome.still_held.length} still held, ${d.rerun.outcome.removed.length} removed.`}
                </p>
              </Section>
            )}

            <Section title="Payment lines">
              <table className="num w-full border-collapse text-xs">
                <thead className="text-left text-muted-foreground">
                  <tr>{['Line', 'Vendor and invoice', 'Amount', 'Outcome', 'Reasons and sources', 'Payment'].map((h) => <th key={h} className={`border-b px-2 py-1.5 font-medium ${h === 'Amount' ? 'text-right' : ''}`}>{h}</th>)}</tr>
                </thead>
                <tbody>
                  {r.lines.map((l) => {
                    const p = paid.get(l.line_no);
                    const risk = d.vendor_risk[l.vendor_id];
                    return (
                      <tr key={l.line_no} className="break-inside-avoid border-b align-top">
                        <td className="px-2 py-1.5">{l.line_no}<span className="block text-muted-foreground">row {l.row}</span></td>
                        <td className="px-2 py-1.5">{l.vendor_name || l.vendor_id}<span className="block text-muted-foreground">{l.vendor_id} · {l.invoice_no}</span>{risk && <span className="block text-muted-foreground">Vendor risk {risk.level} ({risk.score})</span>}</td>
                        <td className="px-2 py-1.5 text-right whitespace-nowrap">{formatInr(l.amount)}</td>
                        <td className="px-2 py-1.5">{l.outcome}{l.codes.length > 0 && <span className="block">{l.codes.join(' ')}</span>}{l.anomaly?.score != null && <span className="block text-muted-foreground">Pattern {l.anomaly.score}</span>}</td>
                        <td className="px-2 py-1.5">
                          {l.hits.length === 0 && <p>{l.reason}</p>}
                          {l.hits.map((h, i) => <p key={i} className={i ? 'mt-1' : ''}><span className="font-medium">{h.code}</span> {h.reason} <span className="text-muted-foreground">[{h.refs.map(ref).join(', ')}]</span></p>)}
                          {l.notes.map((n, i) => <p key={i} className="mt-1 text-muted-foreground">{n}</p>)}
                          {l.anomaly?.unusual && l.anomaly.signals.map((s) => <p key={s.kind} className="mt-1 text-muted-foreground">Pattern (advisory): {s.reason}</p>)}
                          {risk && <p className="mt-1 text-muted-foreground">Vendor risk {risk.level} ({risk.score}), advisory: {risk.history.map(riskEventText).join('; ')}.</p>}
                          {d.notes[l.vendor_id] && l.hits.length > 0 && <p className="mt-1 text-muted-foreground">Investigator: {d.notes[l.vendor_id]}</p>}
                          {active.get(l.line_no) && <p className="mt-1"><span className="font-medium">Review overridden</span> by {active.get(l.line_no)!.by_name}, {when(active.get(l.line_no)!.created_at)}: {active.get(l.line_no)!.reason}</p>}
                        </td>
                        <td className="px-2 py-1.5">{p ? <>{p.receipt_id}<span className="block text-muted-foreground">{p.rail === 'cashfree-sandbox' ? `Cashfree sandbox · ${p.status.toLowerCase()}` : 'Mock bank'}</span></> : <span className="text-muted-foreground">Not paid</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Section>

            {overrides.length > 0 && (
              <Section title="Review overrides">
                <table className="num w-full border-collapse text-xs">
                  <thead className="text-left text-muted-foreground"><tr>{['Line', 'Reason', 'By', 'When', 'State'].map((h) => <th key={h} className="border-b px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
                  <tbody>
                    {overrides.map((o) => (
                      <tr key={o.id} className="border-b align-top">
                        <td className="px-2 py-1.5">{o.line_no}</td>
                        <td className="px-2 py-1.5 whitespace-pre-wrap">{o.reason}</td>
                        <td className="px-2 py-1.5">{o.by_name}</td>
                        <td className="px-2 py-1.5">{when(o.created_at)}</td>
                        <td className="px-2 py-1.5">{o.revoked_at ? `Undone ${when(o.revoked_at)}` : paid.has(o.line_no) ? 'Paid' : 'Not paid yet'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-2 text-xs text-muted-foreground">An override clears a Review line for payment; the check result stays Review. Names are typed in, not verified by sign-in.</p>
              </Section>
            )}
          </>
        )}

        <Section title="Approvals">
          {d.approvals.length === 0 ? <p className="text-muted-foreground">No approvals were requested.</p> : (
            <table className="num w-full border-collapse text-xs">
              <thead className="text-left text-muted-foreground"><tr>{['Action', 'Details', 'Decision', 'Requested', 'Decided'].map((h) => <th key={h} className="border-b px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
              <tbody>
                {d.approvals.map((a) => (
                  <tr key={a.id} className="border-b align-top">
                    <td className="px-2 py-1.5">{TOOL[a.tool] ?? a.tool}{manual(a.id) && <span className="block text-muted-foreground">Overridden lines, confirmed in the app</span>}</td>
                    <td className="px-2 py-1.5">{Array.isArray(a.args.line_nos) ? `Lines ${(a.args.line_nos as number[]).join(', ')}` : `Vendor ${String(a.args.vendor_id ?? '')}`}</td>
                    <td className="px-2 py-1.5">{a.status === 'used' ? 'Approved (carried out)' : manual(a.id) && a.status === 'rejected' ? 'Refused by the bank' : a.status.charAt(0).toUpperCase() + a.status.slice(1)}</td>
                    <td className="px-2 py-1.5">{when(a.created_at)}</td>
                    <td className="px-2 py-1.5">{when(a.decided_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="mt-2 text-xs text-muted-foreground">The app has no sign-in, so approvals record when, not who.</p>
        </Section>

        {d.bank_file && (
          <Section title="Bank file">
            <p className="num">{d.bank_file.file_name} · {d.bank_file.line_count} payment{d.bank_file.line_count === 1 ? '' : 's'} · {formatInr(d.bank_file.total_paise)} · generated by {d.bank_file.by_name}, {when(d.bank_file.created_at)}</p>
            <p className="num mt-1 break-all text-muted-foreground">SHA-256 of the header and payment records: {d.bank_file.sha256}</p>
            <p className="mt-1 text-xs text-muted-foreground">Once generated, the run is locked: nothing more can be paid in it.</p>
          </Section>
        )}

        {d.verification_requests.length > 0 && (
          <Section title="Verification requests sent">
            {d.verification_requests.map((v) => <p key={v.id} className="mt-1"><span className="num font-medium">{v.id}</span> to accounts@{v.to_domain} ({v.vendor_id}): {v.message}</p>)}
          </Section>
        )}

        <Section title="Input files">
          <table className="num w-full border-collapse text-xs">
            <tbody>{d.files.map((f) => <tr key={f.filename} className="border-b"><td className="px-2 py-1">{f.filename}</td><td className="px-2 py-1 break-all text-muted-foreground">SHA-256 {f.sha256}</td></tr>)}</tbody>
          </table>
        </Section>
      </article>
    </main>
  );
}
