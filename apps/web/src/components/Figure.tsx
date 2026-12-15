/** One headline figure, coloured by outcome. Used by the run result and the dashboard. */
export function Figure({ value, label, tone }: { value: string; label: string; tone: 'release' | 'hold' | 'review' }) {
  const color = { release: 'text-release', hold: 'text-hold', review: 'text-review' }[tone];
  return (
    <div className="min-w-0">
      <p className={`num text-2xl font-semibold tracking-tight lg:text-3xl ${color}`}>{value}</p>
      <p className="mt-1 text-sm text-muted-foreground">{label}</p>
    </div>
  );
}
