import { EventEmitter } from 'node:events';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Store } from '@prg/mcp';
import { createApp } from '../src/app.ts';
import { buildBankFile } from '../src/bankfile.ts';
import { config } from '../src/config.ts';
import { hostAllowed, isUserFacing, limitRate, originAllowed } from '../src/security.ts';
import type { RunManager } from '../src/runner.ts';

let server: Server;
let port: number;
const runner = {
  bus: new EventEmitter(), start: async () => undefined, isLive: () => false, sessionUrl: (s: string) => s,
  decide: async () => { throw Object.assign(new Error("SQLITE_ERROR: no such table: approvals at /secret/path/prg.sqlite"), { code: 'SQLITE_ERROR' }); },
  answer: async () => undefined, cancel: async () => undefined,
} as unknown as RunManager;

beforeAll(async () => {
  const cfg = { ...config, dataDir: mkdtempSync(join(tmpdir(), 'prg-sec-')) };
  server = createApp({ store: new Store(':memory:'), runner, tf: { healthy: async () => false } as never, cfg, mcpUrl: 'http://127.0.0.1:1/ap-mcp/mcp' }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => { server.close(); });

/** A raw request, so the Host and Origin headers can be set to anything (fetch does not allow Host). */
function send(method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let data = '';
      res.on('data', (c: Buffer) => { data += c.toString(); });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

describe('host and origin checks', () => {
  it('accepts loopback hosts and refuses any other (DNS rebinding)', async () => {
    expect((await send('GET', '/api/settings')).status).toBe(200);
    expect((await send('GET', '/api/settings', { host: `localhost:${port}` })).status).toBe(200);
    const foreign = await send('GET', '/api/settings', { host: `attacker.example:${port}` });
    expect(foreign.status).toBe(403);
    expect(foreign.body).toMatch(/only answers on localhost/);
  });

  it('refuses state-changing requests from another site, and allows this app and non-browser clients', async () => {
    const json = { 'content-type': 'application/json' };
    const body = JSON.stringify({ decision: 'approve' });
    expect((await send('POST', '/api/runs/r/approvals/a', { ...json, origin: 'https://attacker.example' }, body)).status).toBe(403);
    expect((await send('POST', '/api/runs/r/approvals/a', { ...json, origin: 'null' }, body)).status).toBe(403);
    expect((await send('POST', '/api/runs/r/approvals/a', { ...json, 'sec-fetch-site': 'cross-site' }, body)).status).toBe(403);
    // A multipart form post from another site (no CORS preflight) is refused before the upload is read.
    expect((await send('POST', '/api/runs', { 'content-type': 'multipart/form-data; boundary=x', origin: 'https://attacker.example' }, '--x--\r\n')).status).toBe(403);
    // Same app (and the Vite dev server on another loopback port) and curl-like clients get through to the route.
    expect((await send('POST', '/api/runs/r/approvals/a', { ...json, origin: `http://localhost:${port}` }, body)).status).not.toBe(403);
    expect((await send('POST', '/api/runs/r/approvals/a', { ...json, origin: 'http://localhost:5173' }, body)).status).not.toBe(403);
    expect((await send('POST', '/api/runs/r/approvals/a', json, body)).status).not.toBe(403);
  });

  it('parses hosts and origins strictly', () => {
    expect(hostAllowed('127.0.0.1:8795')).toBe(true);
    expect(hostAllowed('[::1]:8795')).toBe(true);
    expect(hostAllowed('app.localhost:8795')).toBe(true);
    expect(hostAllowed('localhost.attacker.example')).toBe(false);
    expect(hostAllowed('127.0.0.1.nip.io')).toBe(false);
    expect(hostAllowed(undefined)).toBe(false);
    expect(hostAllowed('prg.internal:8795', new Set(['prg.internal']))).toBe(true);
    expect(originAllowed('http://127.0.0.1:8795')).toBe(true);
    expect(originAllowed('file://')).toBe(false);
    expect(originAllowed('https://localhost.attacker.example')).toBe(false);
  });
});

describe('responses', () => {
  it('sends security headers and no X-Powered-By', async () => {
    const r = await send('GET', '/api/settings');
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(String(r.headers['content-security-policy'])).toContain("frame-ancestors 'none'");
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.headers['x-powered-by']).toBeUndefined();
  });

  it('hides internal error details and keeps our own messages', async () => {
    const r = await send('POST', '/api/runs/r/approvals/a', { 'content-type': 'application/json' }, JSON.stringify({ decision: 'approve' }));
    expect(r.status).toBe(500);
    expect(r.body).not.toMatch(/SQLITE|secret|path/);
    expect(JSON.parse(r.body).error).toMatch(/server log/);
    const bad = await send('PUT', '/api/settings/rules', { 'content-type': 'application/json' }, '{not json');
    expect(bad.status).toBe(400);
    expect(JSON.parse(bad.body).error).toBe('The request body is not valid JSON.');
    expect(isUserFacing(new Error('Wait for the run to finish.'))).toBe(true);
    expect(isUserFacing(Object.assign(new Error("ENOENT: no such file, open '/x'"), { code: 'ENOENT', syscall: 'open' }))).toBe(false);
    expect(isUserFacing(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(false);
  });
});

describe('rate limit on starting agent work', () => {
  it('allows max calls per window, then answers 429 with Retry-After', () => {
    let t = 0;
    const mw = limitRate(2, 60_000, () => t);
    const res = () => { const r = { code: 200, headers: {} as Record<string, string>, body: undefined as unknown,
      status(c: number) { r.code = c; return r; }, json(b: unknown) { r.body = b; return r; }, setHeader(k: string, v: string) { r.headers[k] = v; } }; return r; };
    let passed = 0;
    for (let i = 0; i < 3; i++) { const r = res(); mw({} as never, r as never, () => { passed++; }); if (i === 2) { expect(r.code).toBe(429); expect(r.headers['Retry-After']).toBe('60'); } }
    expect(passed).toBe(2);
    t = 60_000;
    mw({} as never, res() as never, () => { passed++; });
    expect(passed).toBe(3);
  });
});

describe('bank file', () => {
  it('writes the account as digits and a clean IFSC, so a cell cannot add a record', () => {
    const f = buildBankFile({ batch_id: 'B', payment_date: '2026-12-16', practice: true, account: { name: 'Payer', account: '000123456789', ifsc: 'PRGB0000001' },
      lines: [{ line_no: 1, vendor_name: 'V', account: '8466 1123-3515\r\nD,NEFT,Mule,999', ifsc: 'zybk0648873,x', amount_paise: 100, receipt_id: 'R', invoice_no: 'I' }] });
    const records = f.content.trim().split('\r\n');
    expect(records).toHaveLength(3);
    expect(records[1]).toBe('D,NEFT,V,846611233515999,ZYBK0648873X,1.00,16/12/2026,R,I');
  });
});
