/**
 * Turns the agent's plain-text summary into blocks the page can lay out: the
 * title, the release / held / review totals, section headings, and one item per
 * payment line with its rule codes, each claim with its source refs, and any
 * investigator note. Display only: every word of the summary is still shown,
 * and anything that does not match a known shape stays a plain paragraph.
 */
import type { SourceRef } from '@prg/engine';

export interface Claim { text: string; refs: SourceRef[] }
export interface Total { outcome: 'RELEASE' | 'HOLD' | 'REVIEW'; label: string; count: number; amount: string | null }
export interface SummaryItem {
  /** Payment line number, when the item starts with "Line N". */
  line: number | null;
  /** Vendor, invoice and amount, as the agent wrote them. */
  head: string;
  codes: string[];
  claims: Claim[];
  notes: string[];
  /** The item said "advisory, outcome unchanged". */
  advisory: boolean;
}
export type Block =
  | { kind: 'title'; text: string }
  | { kind: 'totals'; totals: Total[] }
  | { kind: 'heading'; text: string }
  | { kind: 'items'; items: SummaryItem[] }
  | { kind: 'para'; claims: Claim[] };

const REF = /([\w./-]+\.(?:csv|txt|eml|json))(?::(\d+))?(?:#([\w-]+))?/g;
const REF_LIST = /\s*\b[Rr]efs?:?\s+((?:[\w./-]+\.(?:csv|txt|eml|json)(?::\d+)?(?:#[\w-]+)?(?:\s*,\s*|\s+and\s+)?)+)/g;
const CODES = /\b(?:codes?|rules?)\s+((?:R\d{1,2}|C1)(?:\s*,\s*(?:R\d{1,2}|C1))*)/i;
const ADVISORY = /\s*[-–,;]?\s*advisory,?\s+outcome unchanged\.?\s*$/i;
const NOTE = /\s*Investigator note:\s*/i;

export function parseRefs(s: string): SourceRef[] {
  return [...s.matchAll(REF)].map((m) => ({ file: m[1]!, ...(m[2] ? { row: Number(m[2]) } : {}), ...(m[3] ? { column: m[3] } : {}) }));
}

const tidy = (s: string): string => s.replace(/^[\s.,;:–-]+/, '').replace(/[\s,;:–-]+$/, '').trim();

/** Split text into claims, each followed by the refs the agent cited for it. */
export function splitClaims(text: string): Claim[] {
  const out: Claim[] = [];
  let last = 0;
  for (const m of text.matchAll(REF_LIST)) {
    const t = tidy(text.slice(last, m.index));
    const refs = parseRefs(m[1]!);
    if (t) out.push({ text: t, refs });
    else if (out.length) out.at(-1)!.refs.push(...refs);
    last = m.index + m[0].length;
  }
  const rest = tidy(text.slice(last));
  if (rest) out.push({ text: rest, refs: [] });
  return out;
}

function parseTotals(line: string): Total[] | null {
  const parts = line.replace(/\.\s*$/, '').split(/\s+\/\s+|\s*\|\s*/);
  const totals = parts.map((p): Total | null => {
    const m = /^(Release|Released|Held|Hold|Review)\s+(\d+)\s+lines?(?:\s*·\s*(₹[\d,]+(?:\.\d+)?))?(?:\s+protected)?$/i.exec(p.trim());
    if (!m) return null;
    const word = m[1]!.toLowerCase();
    const outcome = word.startsWith('rel') ? 'RELEASE' : word.startsWith('h') ? 'HOLD' : 'REVIEW';
    return { outcome, label: { RELEASE: 'Release', HOLD: 'Held', REVIEW: 'Review' }[outcome], count: Number(m[2]), amount: m[3] ?? null };
  });
  return totals.length >= 2 && totals.every(Boolean) ? (totals as Total[]) : null;
}

export function parseItem(raw: string): SummaryItem {
  let text = raw.trim();
  const advisory = ADVISORY.test(text) || /\s-\s*advisory,?\s+outcome unchanged/i.test(text);
  text = text.replace(/\s*[-–]\s*advisory,?\s+outcome unchanged\.?/gi, '.').replace(ADVISORY, '');

  let line: number | null = null;
  let head = '';
  const lm = /^Line\s+(\d+)\b[,:]?\s*/i.exec(text);
  if (lm) {
    line = Number(lm[1]);
    text = text.slice(lm[0].length);
    // The head runs to the first sentence break: ". ", " - " or ": ".
    const sep = /\.\s+(?=\S)|\s+[-–]\s+|:\s+/.exec(text);
    head = sep ? text.slice(0, sep.index) : text;
    text = sep ? text.slice(sep.index + sep[0].length) : '';
  }
  let codes: string[] = [];
  const cm = CODES.exec(head);
  if (cm) {
    codes = cm[1]!.split(/\s*,\s*/);
    head = head.replace(cm[0], '');
  }
  head = tidy(head.replace(/,\s*,/g, ','));

  const [body = '', ...noteParts] = text.split(NOTE);
  return { line, head, codes, claims: splitClaims(body), notes: noteParts.map(tidy).filter(Boolean), advisory };
}

export function parseSummary(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
  lines.forEach((l, i) => {
    const bullet = /^[-*•]\s+(.*)$/.exec(l);
    if (bullet) {
      const prev = blocks.at(-1);
      const item = parseItem(bullet[1]!);
      if (prev?.kind === 'items') prev.items.push(item);
      else blocks.push({ kind: 'items', items: [item] });
      return;
    }
    const totals = parseTotals(l);
    if (totals) { blocks.push({ kind: 'totals', totals }); return; }
    if (i === 0 && /^Payment (batch|run)\b/i.test(l)) { blocks.push({ kind: 'title', text: l.replace(/:\s*$/, '') }); return; }
    if (l.endsWith(':') && l.length <= 100) { blocks.push({ kind: 'heading', text: l.slice(0, -1) }); return; }
    blocks.push({ kind: 'para', claims: splitClaims(l) });
  });
  return blocks;
}
