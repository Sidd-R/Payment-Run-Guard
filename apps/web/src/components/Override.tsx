import { useState } from 'react';
import { UserCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { OverrideRow } from '@/lib/api';
import { formatInr, formatTime } from '@/lib/format';

const NAME_KEY = 'prg.override.by';
export const MIN_REASON = 10;

/** "Override review…" on a REVIEW line: a person clears it with a written reason and their name. */
export function OverrideForm({ lineNo, onSubmit }: { lineNo: number; onSubmit: (reason: string, by: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [by, setBy] = useState(() => localStorage.getItem(NAME_KEY) ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!open) {
    return <Button size="sm" variant="outline" className="mt-2" onClick={() => setOpen(true)}><UserCheck />Override review…</Button>;
  }
  const short = reason.trim().length < MIN_REASON;
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      localStorage.setItem(NAME_KEY, by.trim());
      await onSubmit(reason.trim(), by.trim());
      setOpen(false);
      setReason('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-2 space-y-2 rounded-md border bg-muted/40 p-2.5 text-xs">
      <label className="block">
        <span className="font-medium">Why is line {lineNo} safe to pay?</span>
        <Textarea className="mt-1 bg-card text-sm" rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)}
          placeholder="What you checked, for example: called the vendor on the number in the vendor master; the new invoice series is genuine." />
      </label>
      <label className="block">
        <span className="font-medium">Your name</span>
        <input className="mt-1 block h-8 w-full max-w-xs rounded-md border border-input bg-card px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          maxLength={80} value={by} onChange={(e) => setBy(e.target.value)} />
      </label>
      <p className="text-muted-foreground">The line stays Review in the checks. It is paid only when you press Pay, through the same bank checks.</p>
      {error && <p role="alert" className="text-hold">{error}</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || short || !by.trim()} onClick={() => void submit()}>{busy ? 'Saving…' : 'Confirm override'}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setOpen(false); setError(''); }}>Cancel</Button>
      </div>
    </div>
  );
}

/** The override in force on a line: who cleared it, why, when; Undo while unpaid. */
export function OverrideNote({ o, paid, onUndo }: { o: OverrideRow; paid: boolean; onUndo?: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="mt-2 rounded-md bg-release-bg px-2.5 py-1.5 text-xs">
      <p className="flex flex-wrap items-center gap-x-2">
        <span className="font-medium text-release">Cleared by override</span>
        <span className="text-muted-foreground">{o.by_name} · {formatTime(o.created_at)}</span>
        {!paid && onUndo && (
          <button type="button" disabled={busy} className="rounded text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
            onClick={() => { setBusy(true); void onUndo().finally(() => setBusy(false)); }}>Undo</button>
        )}
      </p>
      <p className="mt-0.5 whitespace-pre-wrap">{o.reason}</p>
    </div>
  );
}

/** Pay the overridden lines: a separate step with its own confirmation. */
export function OverrideBar({ count, amount, onPay }: { count: number; amount: number; onPay: () => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pay = async (): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      await onPay();
      setConfirming(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const lines = `${count} overridden line${count === 1 ? '' : 's'}`;
  return (
    <div role="region" aria-label="Overridden lines" className="mt-2 rounded-xl border border-release/40 bg-card px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p><span className="font-medium">{lines} ready to pay</span> · <span className="num">{formatInr(amount)}</span></p>
        {!confirming && <Button size="sm" onClick={() => setConfirming(true)}>Pay overridden lines</Button>}
      </div>
      {confirming && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p className="text-muted-foreground">Pay {lines} for <span className="num font-medium text-foreground">{formatInr(amount)}</span>? Every bank check still applies.</p>
          <Button size="sm" disabled={busy} onClick={() => void pay()}>{busy ? 'Paying…' : 'Confirm payment'}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setConfirming(false); setError(''); }}>Cancel</Button>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-hold">{error}</p>}
    </div>
  );
}
