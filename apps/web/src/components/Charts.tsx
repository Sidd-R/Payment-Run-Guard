import { diffChars, type AmountProfile, type Outcome } from '@prg/engine';
import { formatInr } from '@/lib/format';
import { cn } from '@/lib/utils';

const whole = (paise: number): string => formatInr(Math.round(paise / 100) * 100);
const MARK: Record<string, string> = { HOLD: 'bg-hold', REVIEW: 'bg-review', STOP: 'bg-stop', RELEASE: 'bg-foreground' };

/**
 * One amount axis from ₹0: the vendor's past payments as dots, the usual range as a
 * band, the R8 limit as a dashed line, and this line's amount as a larger marker.
 * Values are listed under the chart, so nothing depends on colour or hover alone.
 */
export function AmountChart({ p, outcome }: { p: AmountProfile; outcome: Outcome }) {
  const max = Math.max(p.amount, p.r8_limit ?? 0, p.usual?.high ?? 0, ...p.history.map((h) => h.amount)) * 1.08 || 1;
  const x = (v: number): string => `${Math.min(100, Math.max(0, (v / max) * 100))}%`;
  const count = p.history_count ?? p.history.length;
  const label = `${count} past payment${count === 1 ? '' : 's'}${count > p.history.length ? ` (latest ${p.history.length} shown)` : ''}, median ${whole(p.median)}`;
  return (
    <figure className="mt-2 rounded-md border bg-card px-2.5 pt-2 pb-1.5 text-xs" aria-label={`Amount ${formatInr(p.amount)} against ${label}`}>
      <div className="relative mx-1.5 h-9" aria-hidden>
        <div className="absolute inset-x-0 top-1/2 h-px bg-border" />
        {p.usual && <div className="absolute top-[calc(50%-6px)] h-3 rounded-sm bg-accent ring-1 ring-primary/20" style={{ left: x(p.usual.low), width: `calc(${x(p.usual.high)} - ${x(p.usual.low)})` }} />}
        {p.r8_limit !== undefined && <div className="absolute top-0 bottom-0 border-l-2 border-dashed border-foreground/50" style={{ left: x(p.r8_limit) }} />}
        {p.history.map((h) => (
          <span key={h.row} className="group absolute top-1/2 grid size-4 -translate-x-1/2 -translate-y-1/2 place-items-center" style={{ left: x(h.amount) }}>
            <span className="size-2 rounded-full bg-muted-foreground ring-2 ring-card" />
            <span className="pointer-events-none absolute bottom-full z-10 mb-1 hidden rounded bg-foreground px-1.5 py-0.5 whitespace-nowrap text-background group-hover:block">{whole(h.amount)} · paid {h.paid_on} · row {h.row}</span>
          </span>
        ))}
        <span className="group absolute top-1/2 grid size-5 -translate-x-1/2 -translate-y-1/2 place-items-center" style={{ left: x(p.amount) }}>
          <span className={cn('size-3 rotate-45 rounded-[2px] ring-2 ring-card', MARK[outcome] ?? 'bg-foreground')} />
          <span className="pointer-events-none absolute bottom-full z-10 mb-1 hidden rounded bg-foreground px-1.5 py-0.5 whitespace-nowrap text-background group-hover:block">This line {formatInr(p.amount)}</span>
        </span>
      </div>
      <div className="num mx-1.5 flex justify-between text-[11px] text-muted-foreground" aria-hidden><span>₹0</span><span>{whole(max)}</span></div>
      <figcaption className="num mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-muted-foreground">
        <span className="flex items-center gap-1"><span className={cn('size-2 rotate-45 rounded-[1px]', MARK[outcome] ?? 'bg-foreground')} aria-hidden />This line {formatInr(p.amount)}</span>
        <span className="flex items-center gap-1"><span className="size-2 rounded-full bg-muted-foreground" aria-hidden />{label}</span>
        {p.usual && <span className="flex items-center gap-1"><span className="h-2 w-3 rounded-sm bg-accent ring-1 ring-primary/20" aria-hidden />Usual {whole(p.usual.low)} to {whole(p.usual.high)}</span>}
        {p.r8_limit !== undefined
          ? <span className="flex items-center gap-1"><span className="h-2.5 border-l-2 border-dashed border-foreground/50" aria-hidden />R8 limit {whole(p.r8_limit)}</span>
          : <span>No R8 limit: fewer than 3 past payments</span>}
      </figcaption>
      <table className="sr-only">
        <caption>Past payments for this vendor</caption>
        <thead><tr><th>Paid on</th><th>Amount</th><th>Row</th></tr></thead>
        <tbody>{p.history.map((h) => <tr key={h.row}><td>{h.paid_on}</td><td>{formatInr(h.amount)}</td><td>{h.row}</td></tr>)}</tbody>
      </table>
    </figure>
  );
}

/** The vendor's real domain and the email's sender domain, character by character, with the differences marked. */
export function DomainDiff({ d }: { d: { master: string; sender: string; distance: number } }) {
  const parts = diffChars(d.master, d.sender);
  const cell = (ch: string, kind: string) => (
    <span className={cn('inline-block min-w-[1ch] text-center', kind !== 'same' && 'rounded-[2px] bg-hold-bg font-semibold text-hold ring-1 ring-hold/40')}>{ch || '·'}</span>
  );
  const what = parts.filter((p) => p.kind !== 'same').map((p) => (p.kind === 'added' ? `"${p.b}" added` : p.kind === 'removed' ? `"${p.a}" removed` : `"${p.a}" changed to "${p.b}"`));
  return (
    <figure className="mt-1.5 rounded-md border bg-card px-2.5 py-1.5 text-xs">
      <div className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-0.5">
        <span className="text-muted-foreground">Vendor master</span><span className="font-mono">{parts.map((p, i) => <span key={i}>{cell(p.a, p.kind)}</span>)}</span>
        <span className="text-muted-foreground">Email sender</span><span className="font-mono">{parts.map((p, i) => <span key={i}>{cell(p.b, p.kind)}</span>)}</span>
      </div>
      <figcaption className="mt-1 text-muted-foreground">{d.distance} character{d.distance === 1 ? '' : 's'} different: {what.join(', ')}.</figcaption>
    </figure>
  );
}
