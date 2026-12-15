import { cn } from '@/lib/utils';
import { STATUS_LABEL } from '@/lib/format';

const OUTCOME: Record<string, string> = {
  HOLD: 'bg-hold-bg text-hold ring-hold/25',
  REVIEW: 'bg-review-bg text-review ring-review/25',
  RELEASE: 'bg-release-bg text-release ring-release/25',
  STOP: 'bg-stop text-white ring-stop',
};

export function OutcomePill({ outcome }: { outcome: string }) {
  const label = { HOLD: 'Hold', REVIEW: 'Review', RELEASE: 'Release', STOP: 'Stopped' }[outcome] ?? outcome;
  return <span className={cn('inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', OUTCOME[outcome])}>{label}</span>;
}

const STATUS: Record<string, string> = {
  running: 'bg-accent text-accent-foreground',
  waiting_approval: 'bg-review-bg text-review',
  waiting_input: 'bg-review-bg text-review',
  completed: 'bg-release-bg text-release',
  failed: 'bg-hold-bg text-hold',
  cancelled: 'bg-muted text-muted-foreground',
};

export function StatusPill({ status }: { status: string }) {
  const live = status === 'running' || status.startsWith('waiting');
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium', STATUS[status])}>
      {live && <span className="size-1.5 animate-pulse rounded-full bg-current" aria-hidden />}
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

/** A practice run: pretend payments that never block, and are never blocked by, another run. */
export function PracticeTag({ className }: { className?: string }) {
  return (
    <span title="Practice run: payments here are pretend. They never block another run, and earlier payments never block this one."
      className={cn('inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground ring-1 ring-border ring-inset', className)}>Practice</span>
  );
}

export function CodeChip({ code }: { code: string }) {
  return <span className="rounded border bg-card px-1.5 py-px text-xs font-medium text-foreground">{code}</span>;
}
