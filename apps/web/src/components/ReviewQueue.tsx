import { useState } from 'react';
import { CircleCheck, Clock } from 'lucide-react';
import type { Results, SourceRef } from '@prg/engine';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { OverrideRow, Payment } from '@/lib/api';
import { formatInr } from '@/lib/format';
import { OverrideNote } from './Override';
import { CodeChip } from './Pills';
import { RefLink } from './SourceSheet';
import { Evidence } from './Evidence';
import { useName } from '@/lib/name';

/** When Release anyway can be used: only once the run has finished its own releases and emails. */
export type ReleaseAnywayState = 'ready' | 'wait' | 'unavailable' | 'locked';

type Line = Results['lines'][number];

/** Lines the reviewer chose not to release (Cancel), remembered per run in this browser. */
function useDismissed(runId: string): [Set<number>, (n: number) => void] {
  const key = `prg:dismissed-review:${runId}`;
  const [set, setSet] = useState<Set<number>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem(key) ?? '[]') as number[]); } catch { return new Set(); }
  });
  const add = (n: number): void => {
    const next = new Set(set).add(n);
    setSet(next);
    try { localStorage.setItem(key, JSON.stringify([...next])); } catch { /* storage unavailable: hide for this visit only */ }
  };
  return [set, add];
}

function ReviewItem({ line, state, paid, override, onRelease, onUndo, onCancel, onOpen }: {
  line: Line;
  state: ReleaseAnywayState;
  paid?: Payment;
  override?: OverrideRow;
  onRelease: (lineNo: number, reason: string, by: string) => Promise<void>;
  onUndo?: (lineNo: number) => Promise<void>;
  onCancel: () => void;
  onOpen: (r: SourceRef) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [by, setBy] = useName();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      await onRelease(line.line_no, reason.trim(), by.trim());
      setAsking(false);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span className="num font-semibold">Line {line.line_no}</span>
            <span className="font-medium">{line.vendor_name || line.vendor_id}</span>
            <span className="num text-xs text-muted-foreground">{line.vendor_id} · {line.invoice_no}</span>
            <span className="num font-medium">{formatInr(line.amount)}</span>
            {line.codes.map((c) => <CodeChip key={c} code={c} />)}
          </p>
          {line.hits.map((hit, i) => (
            <div key={i} className="mt-1 max-w-[80ch]">
              <p className="text-sm text-muted-foreground">
                <span className="font-medium text-foreground">{hit.code}</span> {hit.reason}{' '}
                <span className="inline-flex flex-wrap gap-x-3">{hit.refs.map((r, j) => <RefLink key={j} r={r} onOpen={onOpen} />)}</span>
              </p>
              {hit.evidence && <Evidence e={hit.evidence} tone={hit.outcome} />}
            </div>
          ))}
        </div>

        {paid ? (
          <p className="flex items-center gap-1.5 text-sm text-release"><CircleCheck className="size-4" aria-hidden /><span className="num">Released anyway · receipt {paid.receipt_id}</span></p>
        ) : override ? (
          <p className="flex items-center gap-1.5 text-sm text-review"><Clock className="size-4" aria-hidden />Override recorded</p>
        ) : !asking && (
          <div className="flex flex-col items-end gap-1">
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={state !== 'ready'} onClick={() => setAsking(true)}>Release anyway</Button>
              <Button size="sm" variant="ghost" aria-label={`Do not release line ${line.line_no}; hide it from this list`} onClick={onCancel}>Cancel</Button>
            </div>
            {state === 'wait' && <p className="text-xs text-muted-foreground">Available once the other releases and emails are done</p>}
            {state === 'unavailable' && <p className="text-xs text-muted-foreground">Not available: this run did not finish</p>}
            {state === 'locked' && <p className="text-xs text-muted-foreground">Not available: the bank file was generated and the run is locked</p>}
          </div>
        )}
      </div>

      {override && <OverrideNote o={override} paid={Boolean(paid)} onUndo={state === 'ready' && !paid && onUndo ? () => onUndo(line.line_no) : undefined} />}

      {asking && !override && !paid && (
        <div className="mt-2 space-y-2 rounded-lg border border-review/40 bg-review-bg/50 p-2.5">
          <label htmlFor={`why-${line.line_no}`} className="block text-xs font-medium">Why release line {line.line_no} anyway? This is kept in the audit trail.</label>
          <Textarea id={`why-${line.line_no}`} rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Checked with the vendor: a separate invoice for a second delivery" />
          <label htmlFor={`by-${line.line_no}`} className="block text-xs font-medium">Your name</label>
          <input id={`by-${line.line_no}`} maxLength={80} value={by} onChange={(e) => setBy(e.target.value)}
            className="block h-8 w-full max-w-xs rounded-md border border-input bg-card px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50" />
          {error && <p role="alert" className="text-xs text-hold">{error}</p>}
          <div className="flex gap-2">
            <Button size="sm" disabled={busy || reason.trim().length < 10 || !by.trim()} onClick={() => void submit()}>{busy ? 'Sending…' : 'Send for approval'}</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => { setAsking(false); setError(''); }}>Back</Button>
          </div>
        </div>
      )}
    </li>
  );
}

/** "Needs your review": the REVIEW lines, above the table, each with Release anyway and Cancel. */
export function ReviewQueue({ runId, results, payments, overrides, state, onRelease, onUndo, onOpen }: {
  runId: string;
  results: Results;
  payments: Payment[];
  overrides: OverrideRow[];
  state: ReleaseAnywayState;
  onRelease: (lineNo: number, reason: string, by: string) => Promise<void>;
  onUndo?: (lineNo: number) => Promise<void>;
  onOpen: (r: SourceRef) => void;
}) {
  const [dismissed, dismiss] = useDismissed(runId);
  const paid = new Map(payments.map((p) => [p.line_no, p]));
  const overrideByLine = new Map(overrides.filter((o) => !o.revoked_at).map((o) => [o.line_no, o]));
  // A cancelled line leaves this list (it stays in the table); one already released anyway always stays.
  const lines = results.lines
    .filter((l) => l.outcome === 'REVIEW' && (overrideByLine.has(l.line_no) || !dismissed.has(l.line_no)))
    .sort((a, b) => a.line_no - b.line_no);
  if (results.stop || !lines.length) return null;

  return (
    <section aria-labelledby="review-title" className="rounded-xl border border-review/40 bg-card p-5">
      <h2 id="review-title" className="font-semibold">Needs your review ({lines.length})</h2>
      <p className="mt-1 max-w-[80ch] text-sm text-muted-foreground">
        These lines were not released because they look unusual, not because they are wrong. Check the reason and the sources. If you still want to pay one, use <span className="font-medium text-foreground">Release anyway</span> once the other releases and emails are done: you give a reason and approve it again in TrueForge. <span className="font-medium text-foreground">Cancel</span> leaves the line unpaid and removes it from this list; it stays in the table below.
      </p>
      <ul className="mt-3 divide-y divide-border/60">
        {lines.map((l) => (
          <ReviewItem key={l.line_no} line={l} state={state} paid={paid.get(l.line_no)} override={overrideByLine.get(l.line_no)}
            onRelease={onRelease} onUndo={onUndo} onCancel={() => dismiss(l.line_no)} onOpen={onOpen} />
        ))}
      </ul>
    </section>
  );
}
