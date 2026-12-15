import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type BusEvent, type RunDetail } from './api';

const REFETCH_ON = new Set(['prg.results', 'prg.notes', 'prg.receipts', 'prg.status', 'prg.approval', 'prg.approval_decided', 'prg.session', 'prg.usage', 'prg.override', 'prg.rerun', 'prg.bank_file']);

/** Run detail + its event stream. SSE events are batched and flushed every 50 ms so fast streams don't jank. */
export function useRun(id: string): { detail: RunDetail | null; events: BusEvent[]; error: string; refresh: () => void } {
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [events, setEvents] = useState<BusEvent[]>([]);
  const [error, setError] = useState('');
  const pending = useRef<BusEvent[]>([]);
  const refetch = useRef(false);

  const refresh = useCallback(() => {
    api.run(id).then(setDetail).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [id]);

  useEffect(() => {
    setEvents([]);
    setDetail(null);
    refresh();
    const es = new EventSource(`/api/runs/${id}/events`);
    es.onmessage = (m) => {
      const e = JSON.parse(m.data as string) as BusEvent;
      pending.current.push(e);
      if (REFETCH_ON.has(e.type)) refetch.current = true;
    };
    const flush = setInterval(() => {
      if (pending.current.length) {
        const batch = pending.current;
        pending.current = [];
        setEvents((prev) => [...prev, ...batch]);
      }
      if (refetch.current) { refetch.current = false; refresh(); }
    }, 50);
    return () => { es.close(); clearInterval(flush); };
  }, [id, refresh]);

  return { detail, events, error, refresh };
}
