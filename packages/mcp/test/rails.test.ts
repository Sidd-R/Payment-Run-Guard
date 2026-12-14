import { generateKeyPairSync, privateDecrypt, constants } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { cashfreeRail, cashfreeTransferId, type PayoutLine } from '../src/rails.ts';

const line: PayoutLine = { line_no: 3, vendor_id: 'V103', vendor_name: 'Nilgiri Freight Lines', invoice_no: 'NF/25-26/0201', amount_paise: 79186250 };

/** Fake Cashfree: answers each request with the next scripted response and records what was sent. */
function fakeCashfree(responses: Array<{ status: number; body: unknown } | Error>) {
  const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: any }> = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: String(init.method), headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const next = responses.shift();
    if (!next) throw new Error('no scripted response');
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next.body), { status: next.status });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe('cashfree sandbox rail', () => {
  it('refuses any host other than the sandbox', () => {
    expect(() => cashfreeRail({ clientId: 'id', clientSecret: 's', baseUrl: 'https://api.cashfree.com/payout' })).toThrow(/only the sandbox/);
  });

  it('pays the test account in rupees under the vendor name, with a stable transfer id', async () => {
    const cf = fakeCashfree([{ status: 200, body: { transfer_id: 'x', cf_transfer_id: '987', status: 'RECEIVED', status_code: 'RECEIVED' } }]);
    const [r] = await cashfreeRail({ clientId: 'id', clientSecret: 's', fetch: cf.impl }).pay('8d95cf2a-4c09-4b14-82da', 'PRB-2026-W51-83', [line]);
    expect(r).toMatchObject({ line_no: 3, paid: true, status: 'RECEIVED', rail_ref: '987' });
    const sent = cf.calls[0]!;
    expect(sent.url).toBe('https://sandbox.cashfree.com/payout/transfers');
    expect(sent.headers).toMatchObject({ 'x-client-id': 'id', 'x-client-secret': 's', 'x-api-version': '2024-01-01' });
    expect(sent.body).toMatchObject({
      transfer_id: cashfreeTransferId('8d95cf2a-4c09-4b14-82da', 3),
      transfer_amount: 791862.5,
      transfer_currency: 'INR',
      beneficiary_details: { beneficiary_name: 'Nilgiri Freight Lines', beneficiary_instrument_details: { bank_account_number: '026291800001191', bank_ifsc: 'YESB0000262' } },
    });
    expect(sent.body.transfer_id).toMatch(/^[a-zA-Z0-9_]{1,40}$/);
  });

  it('reports a failed or refused payout as not paid', async () => {
    const cf = fakeCashfree([
      { status: 200, body: { status: 'FAILED', status_code: 'INVALID_ACCOUNT_FAIL' } },
      { status: 400, body: { code: 'transfer_amount_invalid', message: 'bad amount' } },
    ]);
    const rail = cashfreeRail({ clientId: 'id', clientSecret: 's', fetch: cf.impl });
    const [failed, refused] = await rail.pay('run1', 'B1', [line, { ...line, line_no: 4 }]);
    expect(failed).toMatchObject({ paid: false, status: 'FAILED' });
    expect(refused).toMatchObject({ paid: false, status: 'REFUSED' });
    expect(refused!.detail).toContain('transfer_amount_invalid');
  });

  it('on an outage asks Cashfree for the transfer before deciding', async () => {
    const cf = fakeCashfree([new Error('timeout'), { status: 200, body: { status: 'SUCCESS', cf_transfer_id: '55', transfer_utr: 'UTR1' } }]);
    const [r] = await cashfreeRail({ clientId: 'id', clientSecret: 's', fetch: cf.impl }).pay('run1', 'B1', [line]);
    expect(cf.calls[1]!.url).toContain(`/transfers?transfer_id=${cashfreeTransferId('run1', 3)}`);
    expect(r).toMatchObject({ paid: true, status: 'SUCCESS', utr: 'UTR1' });
  });

  it('counts an outcome it cannot confirm as paid, so it is never paid twice', async () => {
    const cf = fakeCashfree([{ status: 503, body: {} }, new Error('still down')]);
    const [r] = await cashfreeRail({ clientId: 'id', clientSecret: 's', fetch: cf.impl }).pay('run1', 'B1', [line]);
    expect(r).toMatchObject({ paid: true, status: 'UNKNOWN' });
  });

  it('treats the sandbox 409 transfer_id_already_exists as a lookup of the original', async () => {
    const cf = fakeCashfree([{ status: 409, body: { type: 'invalid_request_error', code: 'transfer_id_already_exists', message: 'Transfer Id already exists' } }, { status: 200, body: { status: 'SUCCESS', status_code: 'COMPLETED', cf_transfer_id: '668083441' } }]);
    const [r] = await cashfreeRail({ clientId: 'id', clientSecret: 's', fetch: cf.impl }).pay('run1', 'B1', [line]);
    expect(cf.calls[1]!.method).toBe('GET');
    expect(r).toMatchObject({ paid: true, status: 'SUCCESS', rail_ref: '668083441' });
  });

  it('treats a documented 200 DUPLICATE_TRANSFER as a lookup of the original', async () => {
    const cf = fakeCashfree([{ status: 200, body: { status: 'REJECTED', status_code: 'DUPLICATE_TRANSFER' } }, { status: 200, body: { status: 'SUCCESS', cf_transfer_id: '77' } }]);
    const [r] = await cashfreeRail({ clientId: 'id', clientSecret: 's', fetch: cf.impl }).pay('run1', 'B1', [line]);
    expect(r).toMatchObject({ paid: true, status: 'SUCCESS', rail_ref: '77' });
  });

  it('signs clientId.timestamp with the public key when one is configured', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
    const cf = fakeCashfree([{ status: 200, body: { status: 'RECEIVED' } }]);
    await cashfreeRail({ clientId: 'CF123', clientSecret: 's', publicKeyPem: publicKey, fetch: cf.impl }).pay('run1', 'B1', [line]);
    const sig = cf.calls[0]!.headers['x-cf-signature']!;
    const plain = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' }, Buffer.from(sig, 'base64')).toString();
    expect(plain).toMatch(/^CF123\.\d{10}$/);
  });
});
