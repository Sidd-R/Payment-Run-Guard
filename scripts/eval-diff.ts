import { toRupeeString, type Results } from '../packages/engine/src/index.ts';
import type { Expected } from './caseio.ts';

/** Differences between a result and the expected answer; empty means correct. */
export function diff(r: Results, e: Expected): string[] {
  const out: string[] = [];
  const gotStop = r.stop ? { difference: toRupeeString(r.stop.difference) } : null;
  if (JSON.stringify(gotStop) !== JSON.stringify(e.stop)) out.push(`stop: expected ${JSON.stringify(e.stop)}, got ${JSON.stringify(gotStop)}`);
  for (const k of ['release', 'hold', 'review'] as const) {
    const got = { count: r.headline[k].count, amount: toRupeeString(r.headline[k].amount) };
    if (JSON.stringify(got) !== JSON.stringify(e.headline[k])) out.push(`headline.${k}: expected ${JSON.stringify(e.headline[k])}, got ${JSON.stringify(got)}`);
  }
  const byNo = new Map(r.lines.map((l) => [l.line_no, l]));
  for (const x of e.lines) {
    const l = byNo.get(x.line_no);
    if (!l) { out.push(`line ${x.line_no}: missing`); continue; }
    if (l.outcome !== x.outcome || l.codes.join(',') !== x.codes.join(',')) {
      out.push(`line ${x.line_no}: expected ${x.outcome} [${x.codes.join(',')}], got ${l.outcome} [${l.codes.join(',')}]`);
    }
  }
  if (r.lines.length !== e.lines.length) out.push(`line count: expected ${e.lines.length}, got ${r.lines.length}`);
  for (const [no, text] of Object.entries(e.notes)) {
    if (!byNo.get(Number(no))?.notes.some((n) => n.includes(text))) out.push(`line ${no}: expected a note containing "${text}"`);
  }
  if (e.unusual) {
    const got = r.lines.filter((l) => l.anomaly?.unusual).map((l) => l.line_no);
    if (got.join(',') !== e.unusual.join(',')) out.push(`unusual lines: expected [${e.unusual.join(',')}], got [${got.join(',')}]`);
  }
  if (e.email_alerts) {
    const got = (r.email_alerts ?? []).map((a) => a.file).sort();
    if (got.join(',') !== [...e.email_alerts].sort().join(',')) out.push(`email alerts: expected [${e.email_alerts.join(',')}], got [${got.join(',')}]`);
  }
  return out;
}
