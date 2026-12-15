import { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { maskAccount, maskAccountsInText, parseCsv, type SourceRef } from '@prg/engine';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';

export const refLabel = (r: SourceRef): string => `${r.file}${r.row === undefined ? '' : `:${r.row}`}${r.column ? `#${r.column}` : ''}`;

/** A clickable source reference. */
export function RefLink({ r, onOpen }: { r: SourceRef; onOpen: (r: SourceRef) => void }) {
  return (
    <button type="button" onClick={() => onOpen(r)} className="num rounded text-xs text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
      {refLabel(r)}
    </button>
  );
}

/** Columns holding bank account numbers: masked to the last 4 digits until revealed. */
const ACCOUNT_COLUMNS = new Set(['bank_account']);

/** Does this file show an account number that is masked by default? */
export function hasAccountNumbers(file: string, text: string): boolean {
  if (file.endsWith('.csv')) return (parseCsv(text)[0]?.cells ?? []).some((h) => ACCOUNT_COLUMNS.has(h));
  return maskAccountsInText(text) !== text;
}

function CsvView({ text, r, reveal }: { text: string; r: SourceRef; reveal: boolean }) {
  const records = useMemo(() => parseCsv(text), [text]);
  const header = records[0]?.cells ?? [];
  const masked = new Set(header.flatMap((h, i) => (ACCOUNT_COLUMNS.has(h) && !reveal ? [i] : [])));
  const col = r.column ? header.indexOf(r.column) : -1;
  // Show the cited row with context; a row-less ref (a whole column) shows every row.
  const body = records.slice(1).filter((x) => r.row === undefined || Math.abs(x.row - r.row) <= 4);
  const hit = useRef<HTMLTableRowElement>(null);
  useEffect(() => { hit.current?.scrollIntoView({ block: 'center' }); }, [r]);
  return (
    <div className="overflow-auto rounded-lg border">
      <table className="num w-full text-xs">
        <thead className="sticky top-0 bg-muted">
          <tr>
            <th className="px-2 py-1.5 text-left font-medium text-muted-foreground">Row</th>
            {header.map((h, i) => <th key={h} className={cn('px-2 py-1.5 text-left font-medium whitespace-nowrap', i === col ? 'text-primary' : 'text-muted-foreground')}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          <tr className="border-t bg-muted/40"><td className="px-2 py-1 text-muted-foreground">1</td><td colSpan={header.length} className="px-2 py-1 text-muted-foreground">header</td></tr>
          {body.map((x) => {
            const on = x.row === r.row;
            return (
              <tr key={x.row} ref={on ? hit : undefined} className={cn('border-t', on && 'bg-accent')}>
                <td className="px-2 py-1 text-muted-foreground">{x.row}</td>
                {x.cells.map((c, i) => (
                  <td key={i} className={cn('px-2 py-1 whitespace-nowrap', i === col && (on || r.row === undefined) && 'bg-review-bg font-semibold text-foreground ring-1 ring-review/40 ring-inset')}>{masked.has(i) ? maskAccount(c) : c}</td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TextView({ text, r, reveal }: { text: string; r: SourceRef; reveal: boolean }) {
  const lines = (reveal ? text : maskAccountsInText(text)).replace(/\r\n?/g, '\n').split('\n');
  const key = r.column && r.file.endsWith('.json') ? `"${r.column}"` : null;
  return (
    <pre className="num overflow-auto rounded-lg border bg-card p-3 text-xs leading-relaxed whitespace-pre-wrap">
      {lines.map((l, i) => {
        const on = (r.row !== undefined && i + 1 === r.row) || (key !== null && l.includes(key));
        return <div key={i} className={cn('flex gap-3 px-1', on && 'rounded bg-review-bg font-semibold ring-1 ring-review/40')}><span className="w-6 shrink-0 text-right text-muted-foreground select-none">{i + 1}</span><span>{l || ' '}</span></div>;
      })}
    </pre>
  );
}

export function SourceSheet({ runId, target, onClose }: { runId: string; target: SourceRef | null; onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [reveal, setReveal] = useState(false);
  useEffect(() => {
    if (!target) return;
    setText(null); setError(''); setReveal(false);
    api.file(runId, target.file).then(setText).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [runId, target]);
  return (
    <Sheet open={target !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-full gap-0 sm:max-w-3xl">
        <SheetHeader>
          <SheetTitle className="num">{target ? refLabel(target) : ''}</SheetTitle>
          <SheetDescription>
            {target?.row !== undefined ? `Row ${target.row} of ${target.file} as uploaded` : `${target?.file ?? ''} as uploaded`}{target?.column ? `, cell ${target.column} highlighted.` : '.'}
          </SheetDescription>
          {text !== null && target && hasAccountNumbers(target.file, text) && (
            <Button variant="outline" size="sm" className="mt-2 w-fit" onClick={() => setReveal((x) => !x)}>
              {reveal ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}{reveal ? 'Hide account numbers' : 'Show account numbers'}
            </Button>
          )}
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-auto px-4 pb-6">
          {error && <p className="text-sm text-hold">{error}</p>}
          {text !== null && target && (target.file.endsWith('.csv') ? <CsvView text={text} r={target} reveal={reveal} /> : <TextView text={text} r={target} reveal={reveal} />)}
        </div>
      </SheetContent>
    </Sheet>
  );
}
