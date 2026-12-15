/**
 * The bank's bulk-payment file (NEFT/RTGS) for a run's released lines, and the paying account.
 *
 * Header / detail / trailer records, the shape most Indian corporate banking portals take for bulk
 * uploads. The trailer carries the count, the control total and a SHA-256 of the header and detail
 * records, so a file that was edited after it left the app can be spotted. Practice runs are marked TEST.
 */
import { createHash } from 'node:crypto';
import { toRupeeString } from '@prg/engine';
import type { Store } from '@prg/mcp';
import { HttpError } from './errors.ts';

export interface PayingAccount { name: string; account: string; ifsc: string }

/** Synthetic, like the rest of the demo data. Changed on the Settings page. */
export const DEFAULT_PAYING_ACCOUNT: PayingAccount = { name: 'Payment Run Guard Demo Ltd', account: '000123456789', ifsc: 'PRGB0000001' };

/** NEFT up to ₹2,00,000; RTGS from ₹2,00,000 (its minimum). */
export const RTGS_FROM_PAISE = 20_000_000;

export function payingAccount(store: Store): PayingAccount {
  return { ...DEFAULT_PAYING_ACCOUNT, ...(store.getSetting<PayingAccount>('paying_account') ?? {}) };
}

/** Validated paying account from a request; throws HttpError 400 with every problem. */
export function parsePayingAccount(input: unknown): PayingAccount {
  const src = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const name = String(src.name ?? '').trim().replace(/\s+/g, ' ');
  const account = String(src.account ?? '').replace(/\s+/g, '');
  const ifsc = String(src.ifsc ?? '').trim().toUpperCase();
  const problems = [
    ...(name.length < 2 || name.length > 60 || /[",]/.test(name) ? ['Account name: 2 to 60 characters, no commas or quotes.'] : []),
    ...(/^\d{9,18}$/.test(account) ? [] : ['Account number: 9 to 18 digits.']),
    ...(/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc) ? [] : ['IFSC: 11 characters, like ABCD0123456.']),
  ];
  if (problems.length) throw new HttpError(400, problems.join(' '));
  return { name, account, ifsc };
}

/** Bank fields allow letters, digits and a few separators; anything else becomes a space. */
const clean = (s: string, max: number): string => s.replace(/[^A-Za-z0-9 ./&-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const ddmmyyyy = (iso: string): string => iso.split('-').reverse().join('/');

export interface BankFileLine { line_no: number; vendor_name: string; account: string; ifsc: string; amount_paise: number; receipt_id: string; invoice_no: string }

export function buildBankFile(a: { batch_id: string; payment_date: string; practice: boolean; account: PayingAccount; lines: BankFileLine[] }): { file_name: string; content: string; sha256: string; line_count: number; total_paise: number } {
  const total = a.lines.reduce((s, l) => s + l.amount_paise, 0);
  const date = ddmmyyyy(a.payment_date);
  const records = [
    ['H', clean(a.batch_id, 30), date, String(a.lines.length), toRupeeString(total), a.account.account, a.account.ifsc, clean(a.account.name, 60), a.practice ? 'TEST' : 'LIVE'],
    // Digits only for the account and a strict IFSC: the loader already refuses anything else, and this keeps the file safe regardless.
    ...a.lines.map((l) => ['D', l.amount_paise >= RTGS_FROM_PAISE ? 'RTGS' : 'NEFT', clean(l.vendor_name, 35) || 'Vendor', l.account.replace(/\D/g, ''), l.ifsc.toUpperCase().replace(/[^A-Z0-9]/g, ''),
      toRupeeString(l.amount_paise), date, l.receipt_id, clean(l.invoice_no, 30)]),
  ].map((r) => r.join(','));
  const sha256 = createHash('sha256').update(records.join('\r\n')).digest('hex');
  const content = [...records, ['T', String(a.lines.length), toRupeeString(total), sha256].join(',')].join('\r\n') + '\r\n';
  return { file_name: `${clean(a.batch_id, 30).replace(/[ /]/g, '-')}_bank-file${a.practice ? '_TEST' : ''}.csv`, content, sha256, line_count: a.lines.length, total_paise: total };
}
