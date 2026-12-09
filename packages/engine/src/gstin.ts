const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const FORMAT = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** Check character for the first 14 characters (base 36, weights 1/2, mod 36). */
export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const value = CHARS.indexOf(first14[i] ?? '');
    const product = value * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36] ?? '0';
}

export type GstinProblem = 'format' | 'checksum' | null;

export function checkGstin(gstin: string): GstinProblem {
  const g = gstin.trim().toUpperCase();
  if (!FORMAT.test(g)) return 'format';
  return gstinCheckChar(g.slice(0, 14)) === g[14] ? null : 'checksum';
}
