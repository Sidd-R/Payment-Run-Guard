import { describe, expect, it } from 'vitest';
import { parseItem, parseRefs, parseSummary, splitClaims } from '../src/lib/summary.ts';

// Real summaries from agent runs, in the three shapes the agent has written so far.
const ADVISORY = `Payment batch PRB-2026-W51-97 payment date 2026-12-16

Release 12 lines · ₹14,45,759.09 / Held 0 lines · ₹0 protected / Review 0 lines

No lines were held or marked for review.

Advisory unusual lines - outcome unchanged:
- Line 2, Kestrel Packaging (V102), score 100: Amount ₹2,05,354 is above this vendor's usual range of ₹40,643 to ₹1,30,485 (median ₹85,564 over 5 past payments). Ref payment_batch.csv:3 - advisory, outcome unchanged.
- Line 11, Lotus Cloud Systems (V109), score 100: This payment comes 220 days after the vendor's last one on 2026-05-10; the usual gap is 4 to 52 days. Ref payment_batch.csv:12 - advisory, outcome unchanged.`;

const HOLDS = `Payment run PRB-2026-W51-83 review for payment date 2026-12-16:
Release 0 lines · ₹0 / Held 12 lines · ₹21,68,265.24 protected / Review 0 lines.

HOLD lines:
- Line 1, Acme Traders, AT/25-26/0201, ₹4,20,000, codes R5, R9, R10. Invoice AT/25-26/0201 was already released in an earlier run (batch PRB-2026-W51-11, receipt PAY-FDA1BA5E, on 2026-12-14). refs payment_batch.csv:2#invoice_no. The vendor's bank account was changed on 2026-12-13, 3 days before the payment date, and the change has not been verified by callback. refs vendor_master.csv:2#bank_changed_on, vendor_master.csv:2#callback_verified. Investigator note: lookalike sender, urgency, new bank details.
- Line 3, Nilgiri Freight Lines, NF/25-26/0201, ₹7,91,862, codes R10. Invoice NF/25-26/0201 was already released in an earlier run. refs payment_batch.csv:4#invoice_no. R8 not applied: amount ₹7,91,862 is more than 3 times the median ₹1,31,977, but the vendor has only 2 past payments (R8 needs at least 3).

No releasable lines. No unusual_lines advisory.`;

const DASHES = `- Line 1 Acme Traders invoice AT/25-26/0201 amount ₹3,21,431 codes R10 - Invoice AT/25-26/0201 was already released in an earlier run (batch PRB-2026-W51-11, receipt PAY-FDA1BA5E, on 2026-12-14). refs payment_batch.csv:2#invoice_no`;

/** Every word the agent wrote, ignoring spacing and punctuation, so formatting never drops content. */
const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}₹]+/gu) ?? [];

describe('agent summary layout', () => {
  it('reads refs with and without row and column', () => {
    expect(parseRefs('payment_batch.csv:2#invoice_no, emails/02_bank_change.txt:1#From and vendor_master.csv')).toEqual([
      { file: 'payment_batch.csv', row: 2, column: 'invoice_no' },
      { file: 'emails/02_bank_change.txt', row: 1, column: 'From' },
      { file: 'vendor_master.csv' },
    ]);
  });

  it('turns the totals line into release, held and review figures', () => {
    const b = parseSummary(ADVISORY);
    expect(b.map((x) => x.kind)).toEqual(['title', 'totals', 'para', 'heading', 'items']);
    expect(b[1]).toEqual({ kind: 'totals', totals: [
      { outcome: 'RELEASE', label: 'Release', count: 12, amount: '₹14,45,759.09' },
      { outcome: 'HOLD', label: 'Held', count: 0, amount: '₹0' },
      { outcome: 'REVIEW', label: 'Review', count: 0, amount: null },
    ] });
    expect(b[3]).toEqual({ kind: 'heading', text: 'Advisory unusual lines - outcome unchanged' });
  });

  it('splits an advisory line into its line number, vendor, claim and ref', () => {
    const items = parseSummary(ADVISORY).find((x) => x.kind === 'items');
    expect(items?.kind === 'items' && items.items[0]).toEqual({
      line: 2, head: 'Kestrel Packaging (V102), score 100', codes: [], advisory: true, notes: [],
      claims: [{ text: "Amount ₹2,05,354 is above this vendor's usual range of ₹40,643 to ₹1,30,485 (median ₹85,564 over 5 past payments).", refs: [{ file: 'payment_batch.csv', row: 3 }] }],
    });
  });

  it('gives each held line its codes, one claim per reason with its refs, and the investigator note', () => {
    const blocks = parseSummary(HOLDS);
    expect(blocks.map((x) => x.kind)).toEqual(['title', 'totals', 'heading', 'items', 'para']);
    const items = blocks[3]!.kind === 'items' ? blocks[3]!.items : [];
    expect(items[0]).toMatchObject({ line: 1, head: 'Acme Traders, AT/25-26/0201, ₹4,20,000', codes: ['R5', 'R9', 'R10'], notes: ['lookalike sender, urgency, new bank details.'] });
    expect(items[0]!.claims.map((c) => c.refs.length)).toEqual([1, 2]);
    expect(items[0]!.claims[1]!.text).toMatch(/^The vendor's bank account was changed/);
    // A note after the last ref stays its own claim, without refs.
    expect(items[1]!.claims.at(-1)).toEqual({ text: expect.stringMatching(/^R8 not applied/), refs: [] });
  });

  it('handles the dash-separated style', () => {
    expect(parseItem(DASHES.slice(2))).toMatchObject({ line: 1, head: 'Acme Traders invoice AT/25-26/0201 amount ₹3,21,431', codes: ['R10'], claims: [{ refs: [{ file: 'payment_batch.csv', row: 2, column: 'invoice_no' }] }] });
  });

  it('keeps every word of the summary apart from the advisory tag and the ref keywords', () => {
    for (const text of [ADVISORY, HOLDS, DASHES]) {
      const shown = parseSummary(text).flatMap((b) => {
        if (b.kind === 'title' || b.kind === 'heading') return [b.text];
        if (b.kind === 'totals') return b.totals.map((t) => `${t.label} ${t.count} lines ${t.amount ?? ''}`);
        if (b.kind === 'para') return b.claims.flatMap((c) => [c.text, ...c.refs.map((r) => `${r.file} ${r.row ?? ''} ${r.column ?? ''}`)]);
        return b.items.flatMap((it) => [`Line ${it.line ?? ''}`, it.head, `codes ${it.codes.join(' ')}`, ...it.claims.flatMap((c) => [c.text, ...c.refs.map((r) => `${r.file} ${r.row ?? ''} ${r.column ?? ''}`)]), ...it.notes.map((n) => `Investigator note ${n}`)]);
      }).join(' ');
      const dropped = new Set(['ref', 'refs', 'advisory', 'outcome', 'unchanged', 'protected']);
      const missing = words(text).filter((w) => !dropped.has(w) && !words(shown).includes(w));
      expect(missing).toEqual([]);
    }
  });

  it('leaves unknown text as plain paragraphs', () => {
    expect(splitClaims('Nothing to report')).toEqual([{ text: 'Nothing to report', refs: [] }]);
    expect(parseSummary('All 12 lines [1, 2, 3] are releasable.')).toEqual([{ kind: 'para', claims: [{ text: 'All 12 lines [1, 2, 3] are releasable.', refs: [] }] }]);
  });
});
