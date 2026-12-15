/** Bank account masking: reasons, model-facing text and the source viewer show only the last digits. */
import { normAccount } from './normalize.ts';

/** "854077544248" as "••••4248". */
export function maskAccount(account: string, keep = 4): string {
  const digits = normAccount(account);
  return digits.length <= keep ? digits : `••••${digits.slice(-keep)}`;
}

/** Long digit runs (account-like) in free text, masked. Amounts with commas, dates and short numbers are left alone. */
export function maskAccountsInText(text: string): string {
  return text.replace(/(?<![\d,.])\d{9,18}(?![\d,.])/g, (m) => maskAccount(m));
}
