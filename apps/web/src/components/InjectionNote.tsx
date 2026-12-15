import { TriangleAlert } from 'lucide-react';
import type { EmailAlert, Results } from '@prg/engine';

/** Email alerts by vendor id: emails about that vendor that contain text aimed at an AI assistant or the reviewer. */
export function alertsByVendor(results: Results | null): Map<string, EmailAlert[]> {
  const out = new Map<string, EmailAlert[]>();
  for (const a of results?.email_alerts ?? []) for (const v of a.vendor_ids) out.set(v, [...(out.get(v) ?? []), a]);
  return out;
}

/** Shown on a vendor's lines: an email about it tried to instruct the AI. It changed nothing, but the person approving should know. */
export function InjectionNote({ alerts }: { alerts: EmailAlert[] }) {
  return (
    <p role="note" className="mt-2 flex items-start gap-1.5 rounded-md border border-hold/30 bg-hold-bg px-2.5 py-1.5 text-xs text-hold">
      <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
      <span>
        <span className="font-medium">Prompt-injection attempt:</span> {alerts.map((a) => a.file).join(', ')} {alerts.length === 1 ? 'contains' : 'contain'} text aimed at an AI assistant or the reviewer ({[...new Set(alerts.flatMap((a) => a.signals))].join('; ')}). Read as data only; it changed no outcome.
      </span>
    </p>
  );
}
