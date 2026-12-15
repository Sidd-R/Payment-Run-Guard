import { useMemo } from 'react';
import type { SourceRef } from '@prg/engine';
import { parseSummary, type Claim, type SummaryItem, type Total } from '@/lib/summary';
import { cn } from '@/lib/utils';
import { CodeChip } from './Pills';
import { RefLink } from './SourceSheet';

const TONE: Record<Total['outcome'], string> = {
  RELEASE: 'bg-release-bg text-release ring-release/25',
  HOLD: 'bg-hold-bg text-hold ring-hold/25',
  REVIEW: 'bg-review-bg text-review ring-review/25',
};

function Claims({ claims, onOpen, className }: { claims: Claim[]; onOpen: (r: SourceRef) => void; className?: string }) {
  if (!claims.length) return null;
  return (
    <ul className={cn('space-y-1.5', className)}>
      {claims.map((c, i) => (
        <li key={i}>
          {c.text}{/[.!?)]$/.test(c.text) ? '' : '.'}
          {c.refs.length > 0 && <span className="ml-1.5 inline-flex flex-wrap gap-x-2.5 gap-y-0.5 align-baseline">{c.refs.map((r, j) => <RefLink key={j} r={r} onOpen={onOpen} />)}</span>}
        </li>
      ))}
    </ul>
  );
}

function Item({ item, onOpen }: { item: SummaryItem; onOpen: (r: SourceRef) => void }) {
  return (
    <li className="px-3.5 py-3">
      {(item.line !== null || item.head || item.codes.length > 0) && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {item.line !== null && (
            <a href={`#line-${item.line}`} className="num rounded bg-muted px-1.5 py-px text-xs font-semibold text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">Line {item.line}</a>
          )}
          {item.head && <span className="font-medium">{item.head}</span>}
          {item.codes.map((c) => <CodeChip key={c} code={c} />)}
          {item.advisory && <span className="rounded bg-review-bg px-1.5 py-px text-xs font-medium text-review">Advisory</span>}
        </div>
      )}
      <Claims claims={item.claims} onOpen={onOpen} className={cn('text-muted-foreground', item.line !== null && 'mt-1.5')} />
      {item.notes.map((n, i) => (
        <p key={i} className="mt-2 rounded-md bg-muted px-2.5 py-1.5 text-xs"><span className="font-medium">Investigator:</span> {n}</p>
      ))}
    </li>
  );
}

/** The agent's summary, laid out for reading. Every word of it is still shown. */
export function SummaryText({ text, onOpen }: { text: string; onOpen: (r: SourceRef) => void }) {
  const blocks = useMemo(() => parseSummary(text), [text]);
  return (
    <div className="num mt-3 max-w-[90ch] space-y-3 text-sm leading-relaxed">
      {blocks.map((b, i) => {
        switch (b.kind) {
          case 'title':
            return <p key={i} className="text-muted-foreground">{b.text}</p>;
          case 'totals':
            return (
              <p key={i} className="flex flex-wrap gap-2">
                {b.totals.map((t) => (
                  <span key={t.outcome} className={cn('rounded-lg px-3 py-1.5 ring-1 ring-inset', TONE[t.outcome], t.count === 0 && 'bg-muted text-muted-foreground ring-border')}>
                    <span className="font-semibold">{t.label} {t.count}</span> line{t.count === 1 ? '' : 's'}{t.amount && t.count > 0 ? <> · <span className="font-semibold">{t.amount}</span></> : null}
                  </span>
                ))}
              </p>
            );
          case 'heading':
            return <h3 key={i} className="pt-1 font-semibold">{b.text}</h3>;
          case 'items':
            return <ul key={i} className="divide-y rounded-lg border">{b.items.map((it, j) => <Item key={j} item={it} onOpen={onOpen} />)}</ul>;
          case 'para':
            return <Claims key={i} claims={b.claims} onOpen={onOpen} className="[&>li]:list-none" />;
        }
      })}
    </div>
  );
}
