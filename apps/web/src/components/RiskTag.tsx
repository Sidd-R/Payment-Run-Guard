import { Link } from 'react-router-dom';
import { RULE_LABELS } from '@prg/engine';
import type { RiskEvent, VendorRisk } from '@/lib/api';
import { cn } from '@/lib/utils';

const TONE = { high: 'bg-hold-bg text-hold ring-hold/25', medium: 'bg-review-bg text-review ring-review/25', low: 'bg-muted text-muted-foreground ring-border' } as const;
const LABEL = { high: 'High', medium: 'Medium', low: 'Low' } as const;

/** "2026-12-16" as "16 Dec 2026". */
export const formatDay = (iso: string): string =>
  new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

const ruleNames = (e: RiskEvent): string => e.codes.map((c) => RULE_LABELS[c]).join(', ');

/** Plain-text reason for one earlier batch, as printed in the audit report. */
export const riskEventText = (e: RiskEvent): string =>
  `${ruleNames(e)} in ${e.batch_id} (${formatDay(e.payment_date)}${e.lines > 1 ? `, ${e.lines} lines` : ''}), ${e.points} point${e.points === 1 ? '' : 's'}`;

/** Vendor risk from earlier batches. Advisory: it never changes an outcome. */
export function RiskTag({ r }: { r: VendorRisk }) {
  return (
    <span className={cn('num inline-flex w-fit items-center rounded-full px-2 py-px text-xs font-medium whitespace-nowrap ring-1 ring-inset', TONE[r.level])}>
      {LABEL[r.level]} risk · {r.score}
    </span>
  );
}

/**
 * Why the vendor has this risk: one line per earlier batch that flagged it, newest
 * first, each linking to the run that flagged it. Points fade, so they can add up
 * to slightly more or less than the rounded score.
 */
export function RiskReason({ r, max = 2, className }: { r: VendorRisk; max?: number; className?: string }) {
  const shown = r.history.slice(0, max);
  const more = r.history.length - shown.length;
  return (
    <ul className={cn('mt-1 space-y-1 text-xs text-muted-foreground', className)}>
      {shown.map((e) => (
        <li key={e.batch_id}>
          Flagged in{' '}
          <Link to={`/runs/${e.run_id}`} className="num rounded text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">{e.batch_id}</Link>
          {' '}({formatDay(e.payment_date)}{e.lines > 1 ? `, ${e.lines} lines` : ''}): {ruleNames(e)}. <span className="num whitespace-nowrap">+{e.points} pts</span>
        </li>
      ))}
      {more > 0 && <li>and {more} older batch{more === 1 ? '' : 'es'}</li>}
    </ul>
  );
}
