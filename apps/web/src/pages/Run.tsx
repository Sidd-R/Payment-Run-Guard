import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Download, ExternalLink, FileText, Loader2 } from 'lucide-react';
import type { SourceRef } from '@prg/engine';
import { Button } from '@/components/ui/button';
import { ApprovalCard } from '@/components/ApprovalCard';
import { ResultPanel, type FixControls, type OverrideActions } from '@/components/ResultPanel';
import { BankFilePanel } from '@/components/BankFile';
import { FixBar, RerunLink, RerunSummary } from '@/components/Fixes';
import { VerificationPanel } from '@/components/EmailPlan';
import { emailPlan } from '@/lib/emailPlan';
import { SourceSheet } from '@/components/SourceSheet';
import { PracticeTag, StatusPill } from '@/components/Pills';
import { TimelineRow } from '@/components/Timeline';
import { api, type FixRequest } from '@/lib/api';
import { STANDARD_INSTRUCTION, formatCost, formatDuration, formatTokens } from '@/lib/format';
import { buildTimeline } from '@/lib/timeline';
import { useRun } from '@/lib/useRun';

function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

/** Fixes staged on this run's held lines, kept for this browser tab until re-run or cleared. */
function useStagedFixes(runId: string): [FixRequest[], (next: FixRequest[]) => void] {
  const key = `prg:fixes:${runId}`;
  const [fixes, setFixes] = useState<FixRequest[]>([]);
  useEffect(() => {
    try { setFixes(JSON.parse(sessionStorage.getItem(key) ?? '[]') as FixRequest[]); } catch { setFixes([]); }
  }, [key]);
  const set = (next: FixRequest[]): void => {
    setFixes(next);
    try { if (next.length) sessionStorage.setItem(key, JSON.stringify(next)); else sessionStorage.removeItem(key); } catch { /* storage unavailable */ }
  };
  return [fixes, set];
}

export function RunPage() {
  const { id = '' } = useParams();
  const { detail, events, error, refresh } = useRun(id);
  const timeline = useMemo(() => buildTimeline(events), [events]);
  const [source, setSource] = useState<SourceRef | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [staged, setStaged] = useStagedFixes(id);
  const live = detail?.live ?? false;
  const now = useNow(live);

  if (error) return <main className="mx-auto max-w-3xl px-6 py-16 text-hold">{error}</main>;
  if (!detail) return <main className="mx-auto flex max-w-3xl items-center gap-2 px-6 py-16 text-muted-foreground"><Loader2 className="animate-spin" />Loading run</main>;

  const { run, results } = detail;
  const pending = live ? detail.approvals.filter((a) => a.status === 'pending') : [];
  const elapsed = (run.finished_at ? Date.parse(run.finished_at) : now) - Date.parse(run.created_at);
  const sessionUrl = run.trueforge_url ?? timeline.sessionUrl;
  const openQuestions = live ? timeline.rows.filter((r) => r.kind === 'question' && !r.answer) : [];
  // Overrides only once the run has completed, never on a stopped (C1) batch.
  const actions: OverrideActions | undefined = !live && run.status === 'completed' && results && !results.stop ? {
    undo: async (lineNo) => { await api.undoOverride(id, lineNo); refresh(); },
  } : undefined;
  const answer = live ? async (callId: string, text: string, thread: string) => { await api.answer(id, callId, text, thread); refresh(); } : undefined;
  const finished = !live && ['completed', 'failed', 'cancelled'].includes(run.status);
  const fix: FixControls | undefined = results && !results.stop ? {
    state: detail.child_run_id ? 'done' : finished ? 'ready' : 'wait',
    staged: detail.child_run_id ? [] : staged,
    // Removing a line replaces its other fixes, and the other way round.
    stage: (f) => setStaged([...staged.filter((s) => s.line_no !== f.line_no || (s.action !== f.action && s.action !== 'remove' && f.action !== 'remove')), f]),
    unstage: (lineNo, action) => setStaged(staged.filter((s) => s.line_no !== lineNo || s.action !== action)),
  } : undefined;
  const fixedBefore = new Map<number, string[]>();
  detail.rerun?.fixes.forEach((f) => fixedBefore.set(f.line_no, [...(fixedBefore.get(f.line_no) ?? []), f.text]));
  const paidLines = new Set(detail.payments.map((p) => p.line_no));
  const overridden = new Set(detail.overrides.filter((o) => !o.revoked_at).map((o) => o.line_no));
  const openReview = results ? results.lines.filter((l) => l.outcome === 'REVIEW' && !paidLines.has(l.line_no) && !overridden.has(l.line_no)).length : 0;

  return (
    <main className={`mx-auto max-w-[1400px] px-6 py-6 ${fix?.staged.length ? 'pb-32' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b pb-4">
        <div className="min-w-0">
          <Link to="/" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-3.5" />All runs</Link>
          <h1 className="mt-1 flex flex-wrap items-center gap-3 text-xl font-semibold tracking-tight">
            {results?.batch_id ?? 'Payment run'}
            <StatusPill status={run.status} />
            {run.practice ? <PracticeTag /> : null}
            {!live && <span className="text-sm font-normal text-muted-foreground">{run.status === 'running' ? '' : 'Replay'}</span>}
          </h1>
          <p className="num mt-1 text-sm text-muted-foreground">
            {run.input_name} · {run.model ?? 'model pending'} · {formatDuration(elapsed)} · {formatTokens(run.input_tokens + run.output_tokens)} tokens · {formatCost(run.cost_usd)}
          </p>
          <p className="mt-1 max-w-[110ch] text-sm">
            <span className="text-muted-foreground">Your instruction:</span> “{run.instruction}”
            {run.instruction.trim() !== STANDARD_INSTRUCTION && <span className="ml-2 rounded bg-review-bg px-1.5 py-0.5 text-xs text-review">edited</span>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {results && (
            <>
              <Button asChild variant="outline"><a href={api.auditCsvUrl(id)} download><Download />Download CSV</a></Button>
              <Button asChild variant="outline"><Link to={`/runs/${id}/report`}><FileText />Audit report</Link></Button>
            </>
          )}
          {sessionUrl && (
            <Button asChild variant="outline">
              <a href={sessionUrl} target="_blank" rel="noreferrer">Open in TrueForge <ExternalLink /></a>
            </Button>
          )}
          {live && (
            <Button variant="outline" className="text-hold" disabled={cancelling} onClick={() => { setCancelling(true); void api.cancel(id).finally(() => { setCancelling(false); refresh(); }); }}>
              {cancelling ? 'Cancelling…' : 'Cancel run'}
            </Button>
          )}
        </div>
      </div>
      {run.error && <p role="alert" className="mt-4 rounded-lg border border-hold/30 bg-hold-bg p-3 text-sm text-hold">{run.error}</p>}

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(340px,2fr)_3fr]">
        {(pending.length > 0 || openQuestions.length > 0) && (
          <div className="space-y-4 xl:col-start-1 xl:row-start-1">
            {openQuestions.map((q) => <TimelineRow key={q.key} row={q} onAnswer={answer} />)}
            {pending.map((a) => (
              <div key={a.id} className="xl:sticky xl:top-4 xl:z-10">
                <ApprovalCard approval={a} results={results} overrides={detail.overrides} approvals={detail.approvals} verifications={detail.verification_requests} onDecide={async (d) => { await api.decide(id, a.id, d); refresh(); }} />
              </div>
            ))}
          </div>
        )}
        <aside aria-label="Activity" className="order-last min-w-0 xl:order-none xl:col-start-1">
          <div className="rounded-xl border bg-card p-4">
            <h2 className="mb-2 font-semibold">Activity</h2>
            {timeline.rows.length === 0 && <p className="text-sm text-muted-foreground">{live ? 'Starting the TrueForge session…' : 'No activity recorded.'}</p>}
            <div className="divide-y divide-border/60">
              {timeline.rows.filter((r) => !openQuestions.includes(r)).map((r) => <TimelineRow key={r.key} row={r} onAnswer={answer} />)}
            </div>
            {live && run.status === 'running' && <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3 animate-spin" />Agent working</p>}
          </div>
          {results && !results.stop && (
            <div className="mt-4">
              <VerificationPanel plan={emailPlan(results, detail.approvals, detail.verification_requests, live)} verifications={detail.verification_requests} />
            </div>
          )}
        </aside>

        <section aria-label="Result" className="min-w-0 xl:col-start-2 xl:row-span-2 xl:row-start-1">
          {results ? (
            <ResultPanel runId={id} results={results} summary={run.summary} notes={detail.notes} risk={detail.vendor_risk} payments={detail.payments} overrides={detail.overrides} actions={actions}
              releaseAnyway={live || run.status === 'running' || run.status === 'waiting_approval' || run.status === 'waiting_input' ? 'wait' : detail.bank_file ? 'locked' : run.status === 'completed' && run.trueforge_session_id ? 'ready' : 'unavailable'}
              fix={fix} fixedBefore={fixedBefore}
              top={detail.rerun ? <RerunSummary rerun={detail.rerun} /> : detail.child_run_id ? <RerunLink childId={detail.child_run_id} /> : null}
              afterVerdict={<BankFilePanel runId={id} ready={!live && run.status === 'completed'} payments={detail.payments} file={detail.bank_file} openReview={openReview} practice={Boolean(run.practice)} onDone={refresh} />}
              onReleaseAnyway={async (lineNo, reason, by) => { await api.releaseReviewed(id, [lineNo], reason, by); refresh(); }}
              onOpen={setSource} />
          ) : (
            <div className="rounded-xl border border-dashed bg-card p-10 text-center text-sm text-muted-foreground">
              {live ? 'Results appear here once the payment controls have run.' : 'This run ended before the payment controls ran.'}
            </div>
          )}
        </section>
      </div>
      <SourceSheet runId={id} target={source} onClose={() => setSource(null)} />
      {fix && <FixBar runId={id} fixes={fix.staged} paidCount={paidLines.size} onClear={() => setStaged([])} />}
    </main>
  );
}
