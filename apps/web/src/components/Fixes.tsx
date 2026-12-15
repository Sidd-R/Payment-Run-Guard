import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, CircleCheck, RotateCcw, Wrench } from 'lucide-react';
import { checkGstin, formatInr, type Results } from '@prg/engine';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { api, type FixAction, type FixRequest, type Rerun } from '@/lib/api';
import { useName } from '@/lib/name';
import { formatTime } from '@/lib/format';

type Line = Results['lines'][number];

/** When fixes can be staged: once the run has finished, and only until it has been re-run. */
export type FixState = 'ready' | 'wait' | 'done';

const LABEL: Record<FixAction, string> = {
  remove: 'Remove from batch',
  use_master_bank: 'Pay the account on file',
  correct_gstin: 'Correct GSTIN',
  record_callback: 'Record callback',
};

/** The fixes that answer this line's holds. Remove answers any flag. */
export function fixOptions(l: Line): FixAction[] {
  if (l.outcome !== 'HOLD' && l.outcome !== 'REVIEW') return [];
  return [
    ...(l.codes.includes('R4') ? ['use_master_bank' as const] : []),
    ...(l.codes.includes('R5') ? ['record_callback' as const] : []),
    ...(l.codes.includes('R6') ? ['correct_gstin' as const] : []),
    'remove',
  ];
}

function stagedText(f: FixRequest): string {
  if (f.action === 'remove') return 'Will be removed from the batch.';
  if (f.action === 'use_master_bank') return 'Will be paid to the account on file in the vendor master.';
  if (f.action === 'correct_gstin') return `GSTIN will be corrected to ${f.value ?? ''} in the vendor master.`;
  return `Callback recorded: “${f.note ?? ''}”`;
}

const inputClass = 'block h-8 w-full max-w-xs rounded-md border border-input bg-card px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50';

/** Fix actions under a held line, and the fixes already staged for it. */
export function LineFix({ line, staged, state, onStage, onUnstage }: {
  line: Line;
  staged: FixRequest[];
  state: FixState;
  onStage: (f: FixRequest) => void;
  onUnstage: (action: FixAction) => void;
}) {
  const [asking, setAsking] = useState<FixAction | null>(null);
  const [value, setValue] = useState('');
  const options = fixOptions(line).filter((a) => !staged.some((s) => s.action === a) && !staged.some((s) => s.action === 'remove'));
  if (!fixOptions(line).length || state === 'done') return null;
  if (state === 'wait') return line.outcome === 'HOLD' ? <p className="mt-2 text-xs text-muted-foreground">Fixes are available once the run has finished.</p> : null;

  const gstinProblem = asking === 'correct_gstin' && value.trim() ? checkGstin(value.trim().toUpperCase()) : null;
  const ok = asking === 'correct_gstin' ? Boolean(value.trim()) && !gstinProblem : value.trim().length >= 10;
  const stage = (f: FixRequest): void => { onStage(f); setAsking(null); setValue(''); };

  return (
    <div className="mt-2 space-y-1.5">
      {staged.map((f) => (
        <p key={f.action} className="flex flex-wrap items-center gap-x-2 rounded-md bg-accent px-2.5 py-1.5 text-xs">
          <Wrench className="size-3.5 text-primary" aria-hidden />
          <span>{stagedText(f)}</span>
          <button type="button" className="rounded text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            onClick={() => onUnstage(f.action)}>Undo</button>
        </p>
      ))}
      {!asking && options.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">Fix:</span>
          {options.map((a) => (
            <Button key={a} size="xs" variant="outline" onClick={() => (a === 'remove' || a === 'use_master_bank' ? stage({ line_no: line.line_no, action: a }) : setAsking(a))}>{LABEL[a]}</Button>
          ))}
        </div>
      )}
      {asking && (
        <div className="space-y-2 rounded-lg border bg-muted/40 p-2.5">
          {asking === 'correct_gstin' ? (
            <>
              <label htmlFor={`gstin-${line.line_no}`} className="block text-xs font-medium">Correct GSTIN for {line.vendor_name || line.vendor_id} (from the vendor's invoice or the GST portal)</label>
              <input id={`gstin-${line.line_no}`} value={value} maxLength={15} autoComplete="off" spellCheck={false} onChange={(e) => setValue(e.target.value.toUpperCase())} className={`${inputClass} font-mono`} placeholder="27ABCDE1234F1Z5" />
              {gstinProblem && <p className="text-xs text-hold">{gstinProblem === 'format' ? 'Not a GSTIN: 15 characters, state code, PAN, entity number, Z, check character.' : 'The last character (check character) does not match; check for a typo.'}</p>}
            </>
          ) : (
            <>
              <label htmlFor={`cb-${line.line_no}`} className="block text-xs font-medium">Who did you call on the number in the vendor master (not one from an email), and what did they confirm?</label>
              <Textarea id={`cb-${line.line_no}`} rows={2} maxLength={500} value={value} onChange={(e) => setValue(e.target.value)} placeholder="e.g. Called R. Shah on the number on file; confirmed the new account ending 4248" />
            </>
          )}
          <div className="flex gap-2">
            <Button size="sm" disabled={!ok} onClick={() => stage(asking === 'correct_gstin' ? { line_no: line.line_no, action: asking, value: value.trim().toUpperCase() } : { line_no: line.line_no, action: asking, note: value.trim() })}>Add fix</Button>
            <Button size="sm" variant="outline" onClick={() => { setAsking(null); setValue(''); }}>Back</Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Bottom bar once fixes are staged: who is fixing, and the button that re-runs the corrected batch. */
export function FixBar({ runId, fixes, paidCount, onClear }: { runId: string; fixes: FixRequest[]; paidCount: number; onClear: () => void }) {
  const nav = useNavigate();
  const [by, setBy] = useName();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!fixes.length) return null;
  const lines = new Set(fixes.map((f) => f.line_no)).size;
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      const { id } = await api.rerun(runId, fixes, by.trim());
      onClear();
      nav(`/runs/${id}`);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <div role="region" aria-label="Fixes ready" className="fixed inset-x-0 bottom-0 z-30 border-t bg-card/95 shadow-[0_-4px_16px_rgba(0,0,0,0.06)] backdrop-blur print:hidden">
      <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-x-6 gap-y-3 px-6 py-3">
        <div className="min-w-[280px] flex-1 text-sm">
          <p className="font-medium">{fixes.length} fix{fixes.length === 1 ? '' : 'es'} on {lines} line{lines === 1 ? '' : 's'}, ready to re-run</p>
          <p className="text-xs text-muted-foreground">The corrected batch runs as a new run linked to this one. {paidCount > 0 ? `${paidCount} line${paidCount === 1 ? ' already paid is' : 's already paid are'} left out, as are removed lines; ` : 'Removed lines are left out; '}the control total is adjusted to match.</p>
          {error && <p role="alert" className="mt-1 text-xs text-hold">{error}</p>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <label htmlFor="fix-by" className="sr-only">Your name</label>
          <input id="fix-by" value={by} maxLength={80} onChange={(e) => setBy(e.target.value)} placeholder="Your name"
            className="h-9 w-44 rounded-md border border-input bg-card px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50" />
          <Button variant="outline" disabled={busy} onClick={onClear}>Clear</Button>
          <Button disabled={busy || !by.trim()} onClick={() => void submit()}><RotateCcw />{busy ? 'Starting…' : 'Re-run with fixes'}</Button>
        </div>
      </div>
    </div>
  );
}

const lineList = (ns: number[]): string => `${ns.length === 1 ? 'line' : 'lines'} ${ns.join(', ')}`;

/** On a re-run: what was fixed, and how it turned out against the run it fixed. */
export function RerunSummary({ rerun }: { rerun: Rerun }) {
  const o = rerun.outcome;
  return (
    <section aria-labelledby="rerun-title" className="rounded-xl border border-primary/30 bg-card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="rerun-title" className="font-semibold">Fixed and re-run</h2>
        <Link to={`/runs/${rerun.from_run_id}`} className="rounded text-sm text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">Open the original run</Link>
      </div>
      {o ? (
        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <span className="flex items-center gap-1.5 font-medium text-release"><CircleCheck className="size-4" aria-hidden />{o.cleared.length} hold{o.cleared.length === 1 ? '' : 's'} cleared</span>
          <span className={o.still_held.length ? 'font-medium text-hold' : 'text-muted-foreground'}>{o.still_held.length} still held{o.still_held.length ? ` (${lineList(o.still_held)})` : ''}</span>
          {o.removed.length > 0 && <span className="text-muted-foreground">{o.removed.length} removed ({lineList(o.removed)})</span>}
          {o.new_holds.length > 0 && <span className="font-medium text-hold">New hold on {lineList(o.new_holds)}</span>}
        </p>
      ) : <p className="mt-2 text-sm text-muted-foreground">The checks are running on the corrected batch.</p>}
      <ul className="mt-3 space-y-1 text-sm">
        {rerun.fixes.map((f, i) => <li key={i}><a href={`#line-${f.line_no}`} className="num font-medium hover:underline">Line {f.line_no}</a> <span className="text-muted-foreground">{f.text}</span></li>)}
      </ul>
      <p className="num mt-3 text-xs text-muted-foreground">
        Fixed by {rerun.by_name} · {formatTime(rerun.created_at)} · control total {formatInr(rerun.control_total.from)} → {formatInr(rerun.control_total.to)}
        {rerun.left_out_paid.length > 0 && ` · ${lineList(rerun.left_out_paid)} left out (already paid in the original run)`}
      </p>
    </section>
  );
}

/** On the original run, once it has been fixed and re-run. */
export function RerunLink({ childId }: { childId: string }) {
  return (
    <p className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-card px-4 py-3 text-sm">
      <span>This batch was fixed and re-run. Held lines are followed up in the new run.</span>
      <Link to={`/runs/${childId}`} className="inline-flex items-center gap-1 rounded font-medium text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">Open the new run<ArrowRight className="size-3.5" aria-hidden /></Link>
    </p>
  );
}
