import type { Evidence as EvidenceData } from '@prg/engine';
import { cn } from '@/lib/utils';

const SAME: Record<string, string> = { same: 'same', 'same-normalised': 'same, ignoring case and punctuation' };

/**
 * The proof behind a hit, side by side: this line next to what it was matched with (an earlier
 * payment, another line, the vendor master), or the facts the rule used. Values that differ are
 * marked; equal ones say so, so nothing depends on colour alone.
 */
export function Evidence({ e, tone }: { e: EvidenceData; tone: 'HOLD' | 'REVIEW' }) {
  const two = e.columns.length === 2;
  const mark = tone === 'HOLD' ? 'bg-hold-bg text-hold ring-hold/40' : 'bg-review-bg text-review ring-review/40';
  return (
    <figure className="mt-1.5 overflow-x-auto rounded-md border bg-card text-xs">
      <table className="w-full">
        <thead className="text-left text-muted-foreground">
          <tr className="border-b">
            <th className="px-2.5 py-1 font-normal"><span className="sr-only">Field</span></th>
            {e.columns.map((c) => <th key={c} className="px-2.5 py-1 font-medium">{c}</th>)}
            {two && <th className="px-2.5 py-1 font-normal"><span className="sr-only">Comparison</span></th>}
          </tr>
        </thead>
        <tbody>
          {e.rows.map((r) => (
            <tr key={r.label} className="border-b align-top last:border-0">
              <th scope="row" className="px-2.5 py-1 text-left font-normal whitespace-nowrap text-muted-foreground">{r.label}</th>
              {r.values.map((v, i) => (
                <td key={i} className="num px-2.5 py-1 whitespace-nowrap">
                  <span className={cn(r.match === 'differs' && `rounded-[3px] px-1 font-semibold ring-1 ${mark}`)}>{v}</span>
                </td>
              ))}
              {two && <td className="px-2.5 py-1 text-muted-foreground">{r.match === 'differs' ? 'differs' : r.match ? SAME[r.match] : ''}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
