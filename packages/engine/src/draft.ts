import { DEFAULT_SETTINGS, SETTING_FIELDS } from './settings.ts';
import type { Results } from './types.ts';

const DATE = /\b\d{4}-\d{2}-\d{2}\b/g;
// Optional ₹ / Rs, digits with any comma grouping, optional decimals, optional lakh/crore suffix.
const NUMBER = /(₹|Rs\.?|INR)?\s*(\d[\d,]*(?:\.\d+)?)(\s*(?:lakhs?|L|crores?|Cr)\b)?/gi;

export interface NumberToken {
  text: string;
  value: string;
}

function key(n: number): string {
  return n.toFixed(2);
}

/** Numbers in free text, normalised to rupee values. Identifiers (INV-0042, R9, GSTINs) are skipped. */
export function extractNumbers(text: string): { numbers: NumberToken[]; dates: string[] } {
  const dates = text.match(DATE) ?? [];
  const rest = text.replace(DATE, ' ');
  const numbers: NumberToken[] = [];
  for (const m of rest.matchAll(NUMBER)) {
    const start = (m.index ?? 0) + m[0].indexOf(m[2] ?? '');
    const before = rest.slice(Math.max(0, start - 2), start);
    const after = rest[start + (m[2]?.length ?? 0)] ?? '';
    // Part of an identifier: letter right before, letter-dash before, or a letter glued after.
    if (/[A-Za-z_]$/.test(before) || /[A-Za-z0-9][-/]$/.test(before) || (/[A-Za-z_]/.test(after) && !m[3])) continue;
    const suffix = (m[3] ?? '').trim().toLowerCase();
    const mult = suffix.startsWith('l') ? 1e5 : suffix.startsWith('c') ? 1e7 : 1;
    const digits = (m[2] ?? '').replace(/,/g, '').replace(/\.$/, '');
    numbers.push({ text: m[0].trim(), value: key(Number(digits) * mult) });
  }
  return { numbers, dates: [...dates] };
}

/** Every number and date a draft may cite: values in the results table plus the rule thresholds. */
export function allowedFigures(r: Results): { numbers: Set<string>; dates: Set<string> } {
  const numbers = new Set<string>();
  const dates = new Set<string>([r.payment_date]);
  const addText = (t: string): void => {
    const x = extractNumbers(t);
    x.numbers.forEach((n) => numbers.add(n.value));
    x.dates.forEach((d) => dates.add(d));
  };
  const addPaise = (p: number): void => { numbers.add(key(p / 100)); numbers.add(key(Math.abs(p) / 100)); };
  const s = r.settings ?? DEFAULT_SETTINGS;
  SETTING_FIELDS.forEach((f) => numbers.add(key(s[f.key])));
  for (const b of Object.values(r.headline)) { numbers.add(key(b.count)); addPaise(b.amount); }
  if (r.stop) { addPaise(r.stop.batch_total); addPaise(r.stop.control_total); addPaise(r.stop.difference); addText(r.stop.reason); }
  numbers.add(key(r.lines.length));
  (r.run_notes ?? []).forEach(addText);
  for (const l of r.lines) {
    numbers.add(key(l.line_no));
    numbers.add(key(l.row));
    addPaise(l.amount);
    l.hits.forEach((h) => { addText(h.reason); h.refs.forEach((ref) => ref.row !== undefined && numbers.add(key(ref.row))); });
    l.notes.forEach(addText);
    if (l.anomaly?.unusual) {
      numbers.add(key(l.anomaly.score ?? 0));
      l.anomaly.signals.forEach((s) => { addText(s.reason); s.refs.forEach((ref) => ref.row !== undefined && numbers.add(key(ref.row))); });
    }
  }
  return { numbers, dates };
}

export interface DraftCheck {
  ok: boolean;
  unknown: string[];
}

/** Reject a draft that contains any number or date not present in the results. */
export function validateDraft(text: string, r: Results, extra: number[] = []): DraftCheck {
  const allowed = allowedFigures(r);
  extra.forEach((n) => allowed.numbers.add(key(n)));
  const found = extractNumbers(text);
  const unknown = [
    ...found.numbers.filter((n) => !allowed.numbers.has(n.value)).map((n) => n.text),
    ...found.dates.filter((d) => !allowed.dates.has(d)),
  ];
  return { ok: unknown.length === 0, unknown: [...new Set(unknown)] };
}
