/** INV-001, inv 001 and INV001 all become INV001. */
export function normInvoice(invoice: string): string {
  return invoice.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function normAccount(account: string): string {
  return account.replace(/\D/g, '');
}

export function normIfsc(ifsc: string): string {
  return ifsc.trim().toUpperCase();
}

/** Whole days from `earlier` to `later` (both YYYY-MM-DD). */
export function daysBetween(earlier: string, later: string): number {
  return Math.round((Date.parse(`${later}T00:00:00Z`) - Date.parse(`${earlier}T00:00:00Z`)) / 86_400_000);
}

/** One aligned character of two strings: 'same', 'changed' (substituted), 'added' (only in b) or 'removed' (only in a). */
export interface DiffPart { a: string; b: string; kind: 'same' | 'changed' | 'added' | 'removed' }

/** Character alignment behind the Levenshtein distance, for highlighting what differs between two domains. */
export function diffChars(a: string, b: string): DiffPart[] {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  const out: DiffPart[] = [];
  let i = a.length;
  let j = b.length;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && d[i]![j] === d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)) {
      out.push({ a: a[i - 1]!, b: b[j - 1]!, kind: a[i - 1] === b[j - 1] ? 'same' : 'changed' });
      i--; j--;
    } else if (j > 0 && d[i]![j] === d[i]![j - 1]! + 1) {
      out.push({ a: '', b: b[j - 1]!, kind: 'added' });
      j--;
    } else {
      out.push({ a: a[i - 1]!, b: '', kind: 'removed' });
      i--;
    }
  }
  return out.reverse();
}

export function levenshtein(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    prev = cur;
  }
  return prev[b.length] ?? 0;
}
