import { useState } from 'react';
import type { OverrideRow } from '@/lib/api';
import { formatTime } from '@/lib/format';

/** The recorded human decision, with undo available before payment. */
export function OverrideNote({ o, paid, onUndo }: { o: OverrideRow; paid: boolean; onUndo?: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const undo = async (): Promise<void> => {
    if (!onUndo) return;
    setBusy(true);
    setError('');
    try { await onUndo(); } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };
  return (
    <div className="mt-2 rounded-md bg-release-bg px-2.5 py-1.5 text-xs">
      <p className="flex flex-wrap items-center gap-x-2">
        <span className="font-medium text-release">Release anyway recorded</span>
        <span className="text-muted-foreground">{o.by_name} · {formatTime(o.created_at)}</span>
        {!paid && onUndo && (
          <button type="button" disabled={busy} className="rounded text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
            onClick={() => void undo()}>Undo</button>
        )}
      </p>
      <p className="mt-0.5 whitespace-pre-wrap">{o.reason}</p>
      {error && <p role="alert" className="mt-1 text-hold">{error}</p>}
    </div>
  );
}
