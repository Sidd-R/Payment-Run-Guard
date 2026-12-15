import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readCaseDir } from '../../../scripts/caseio.ts';
import { loadInputs, maskAccount, maskAccountsInText, runChecks, validateDraft, vendorEmails } from '../src/index.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const load = (dir: string) => loadInputs(readCaseDir(join(ROOT, dir)));

describe('bank account masking', () => {
  it('keeps the last digits of an account number', () => {
    expect(maskAccount('854077544248')).toBe('••••4248');
    expect(maskAccount('8540 7754 4248', 6)).toBe('••••544248');
    expect(maskAccount('1234')).toBe('1234');
  });
  it('masks account-like numbers in text but not amounts, dates or short numbers', () => {
    expect(maskAccountsInText('Account: 876684999517\nIFSC: SYNB0692825\nAmount 4,20,000.00 on 2026-12-14, ref 12345'))
      .toBe('Account: ••••9517\nIFSC: SYNB0692825\nAmount 4,20,000.00 on 2026-12-14, ref 12345');
  });
  it('masks account numbers in R4 reasons, and a summary quoting them still passes the figure check', () => {
    const r = runChecks(load('tests/cases/r4-bank-mismatch'));
    const hit = r.lines.flatMap((l) => l.hits).find((h) => h.code === 'R4' && h.reason.includes('account'))!;
    expect(hit.reason).toMatch(/account ••••\d{4,6} vs master ••••\d{4,6}/);
    expect(hit.reason).not.toMatch(/\d{9,}/);
    expect(validateDraft(`Held: ${hit.reason}`, r).ok).toBe(true);
  });
});

describe('vendor emails', () => {
  it('finds the emails that concern a vendor, with the sender domain distance', () => {
    const found = vendorEmails(load('samples/hard-1'), 'V101');
    expect(found.find((f) => f.email.file === 'emails/02_bank_change.txt')).toMatchObject({ distance: 1 });
    expect(vendorEmails(load('samples/hard-1'), 'V109')).toEqual([]);
  });
});
