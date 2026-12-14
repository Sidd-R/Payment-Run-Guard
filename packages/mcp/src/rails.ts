/**
 * Payout rails behind release_payment_batch. The bank tool does every check (approval, RELEASE-only,
 * no repeats, C1) before a rail is called; a rail only moves the already-approved lines.
 *  - mock: records the payment locally (default).
 *  - cashfree: Cashfree Payouts V2 **sandbox only**. The production host is refused in code, so no
 *    real money can move. Cashfree's sandbox pays only its published test accounts, so each payout
 *    goes to the configured test account under the vendor's name; the vendor master account stays the
 *    record of where the money would go.
 */
import { constants, publicEncrypt, randomBytes } from 'node:crypto';

export interface PayoutLine {
  line_no: number;
  vendor_id: string;
  vendor_name: string;
  invoice_no: string;
  amount_paise: number;
}

export interface PayoutResult {
  line_no: number;
  receipt_id: string;
  /** Counts as paid: a later call must not pay it again. False only when the rail definitively did not pay. */
  paid: boolean;
  status: string;
  rail_ref?: string;
  utr?: string;
  detail?: string;
}

export interface PayoutRail {
  name: 'mock' | 'cashfree-sandbox';
  pay(runId: string, batchId: string, lines: PayoutLine[]): Promise<PayoutResult[]>;
}

const receiptId = (): string => `PAY-${randomBytes(4).toString('hex').toUpperCase()}`;

export const mockRail: PayoutRail = {
  name: 'mock',
  pay: (_runId, _batchId, lines) => Promise.resolve(lines.map((l) => ({ line_no: l.line_no, receipt_id: receiptId(), paid: true, status: 'PAID' }))),
};

export const CASHFREE_SANDBOX_URL = 'https://sandbox.cashfree.com/payout';

export interface CashfreeOptions {
  clientId: string;
  clientSecret: string;
  /** PEM public key from the Cashfree test dashboard (2FA by signature). Omit if the calling IP is whitelisted. */
  publicKeyPem?: string;
  /** Cashfree sandbox test account that payouts are sent to (default: a documented success account). */
  testAccount?: { account: string; ifsc: string };
  baseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** Terminal "did not pay" statuses; anything else (RECEIVED, PENDING, QUEUED, SUCCESS, ...) is treated as paid. */
const NOT_PAID = new Set(['FAILED', 'REJECTED', 'REVERSED', 'MANUALLY_REJECTED']);

/** Cashfree transfer ids: alphanumeric and underscore, at most 40 chars. Stable per run and line, so a retry is a duplicate, not a second payment. */
export function cashfreeTransferId(runId: string, lineNo: number): string {
  return `prg_${runId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 16)}_l${lineNo}`;
}

export function cashfreeRail(opts: CashfreeOptions): PayoutRail {
  const baseUrl = (opts.baseUrl ?? CASHFREE_SANDBOX_URL).replace(/\/$/, '');
  if (!/^https:\/\/sandbox\.cashfree\.com\//.test(`${baseUrl}/`) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(`${baseUrl}/`)) {
    throw new Error(`Refusing Cashfree base URL ${baseUrl}: only the sandbox is allowed (no real money moves).`);
  }
  const doFetch = opts.fetch ?? fetch;
  const account = opts.testAccount ?? { account: '026291800001191', ifsc: 'YESB0000262' };

  const headers = (): Record<string, string> => {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-api-version': '2024-01-01',
      'x-client-id': opts.clientId,
      'x-client-secret': opts.clientSecret,
    };
    if (opts.publicKeyPem) {
      const signed = publicEncrypt({ key: opts.publicKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' }, Buffer.from(`${opts.clientId}.${Math.floor(Date.now() / 1000)}`));
      h['x-cf-signature'] = signed.toString('base64');
    }
    return h;
  };

  const call = async (method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> => {
    const res = await doFetch(`${baseUrl}${path}`, { method, headers: headers(), body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000) });
    const textBody = await res.text();
    let json: Record<string, unknown> = {};
    try { json = JSON.parse(textBody) as Record<string, unknown>; } catch { json = { message: textBody.slice(0, 300) }; }
    return { status: res.status, json };
  };

  const toResult = (line: PayoutLine, receipt: string, json: Record<string, unknown>): PayoutResult => {
    const status = String(json.status ?? 'UNKNOWN');
    return {
      line_no: line.line_no, receipt_id: receipt, paid: !NOT_PAID.has(status), status,
      rail_ref: json.cf_transfer_id === undefined ? undefined : String(json.cf_transfer_id),
      utr: typeof json.transfer_utr === 'string' && json.transfer_utr ? json.transfer_utr : undefined,
      detail: [json.status_code, json.status_description].filter(Boolean).join(': ') || undefined,
    };
  };

  return {
    name: 'cashfree-sandbox',
    async pay(runId, batchId, lines) {
      const out: PayoutResult[] = [];
      for (const line of lines) {
        const receipt = receiptId();
        const transferId = cashfreeTransferId(runId, line.line_no);
        const body = {
          transfer_id: transferId,
          transfer_amount: line.amount_paise / 100,
          transfer_currency: 'INR',
          transfer_mode: 'banktransfer',
          transfer_remarks: `${batchId} line ${line.line_no} ${line.invoice_no}`.replace(/[^a-zA-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 70),
          beneficiary_details: {
            beneficiary_name: (line.vendor_name.replace(/[^a-zA-Z ]/g, ' ').replace(/\s+/g, ' ').trim() || 'Vendor').slice(0, 100),
            beneficiary_instrument_details: { bank_account_number: account.account, bank_ifsc: account.ifsc },
          },
        };
        try {
          const res = await call('POST', '/transfers', body);
          // A repeated transfer id means an earlier attempt reached Cashfree: report the original, never pay again.
          // The sandbox answers 409 transfer_id_already_exists; the docs describe 200 DUPLICATE_TRANSFER. Handle both.
          const duplicate = res.json.status_code === 'DUPLICATE_TRANSFER' || res.json.code === 'transfer_id_already_exists';
          if (duplicate) throw new Error('duplicate transfer id: looking up the original');
          if (res.status >= 200 && res.status < 300) { out.push(toResult(line, receipt, res.json)); continue; }
          if (res.status >= 400 && res.status < 500) {
            out.push({ line_no: line.line_no, receipt_id: receipt, paid: false, status: 'REFUSED', detail: `HTTP ${res.status} ${String(res.json.code ?? '')} ${String(res.json.message ?? '')}`.trim() });
            continue;
          }
          throw new Error(`HTTP ${res.status}`);
        } catch (err) {
          // 5xx or timeout: the payout may have gone through. Ask Cashfree before deciding; if still unknown, count it as paid so it is never paid twice.
          try {
            const st = await call('GET', `/transfers?transfer_id=${encodeURIComponent(transferId)}`);
            if (st.status === 200 && st.json.status) { out.push(toResult(line, receipt, st.json)); continue; }
          } catch { /* fall through */ }
          out.push({ line_no: line.line_no, receipt_id: receipt, paid: true, status: 'UNKNOWN', detail: `Outcome unknown (${err instanceof Error ? err.message : String(err)}); check transfer ${transferId} in Cashfree before any retry.` });
        }
      }
      return out;
    },
  };
}
