import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';

/** Server / TrueForge / MCP status, polled every 15 s. */
export function HealthDot() {
  const [h, setH] = useState<{ trueforge: string; mcp: string; model: string } | null>(null);
  const [down, setDown] = useState(false);
  useEffect(() => {
    let alive = true;
    const poll = () => api.health().then((x) => { if (alive) { setH(x); setDown(false); } }).catch(() => alive && setDown(true));
    poll();
    const t = setInterval(poll, 15_000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const parts = down ? [['Server', false]] as const : h ? ([['TrueForge', h.trueforge === 'ok'], ['MCP', h.mcp === 'ok']] as const) : [];
  return (
    <div className="flex items-center gap-4 text-sm text-muted-foreground">
      {parts.map(([label, ok]) => (
        <span key={label} className="flex items-center gap-1.5">
          <span className={cn('size-2 rounded-full', ok ? 'bg-release' : 'bg-hold')} aria-hidden />
          {label} {ok ? 'up' : 'down'}
        </span>
      ))}
      {h && !down && <span className="hidden md:inline">Model {h.model}</span>}
    </div>
  );
}
