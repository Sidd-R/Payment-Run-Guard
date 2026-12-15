import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { readCaseDir } from '../../../scripts/caseio.ts';
import { apEndpoint, bankEndpoint, RunContext, startMcpServer, Store, type RunningMcpServer } from '../src/index.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TOKEN = 'static-test-token';
let store: Store; let server: RunningMcpServer;
const tmp = mkdtempSync(join(tmpdir(), 'prg-tokens-'));

beforeAll(async () => {
  store = new Store(':memory:');
  const rc = new RunContext(store);
  server = await startMcpServer({ port: 0, token: TOKEN, endpoints: [apEndpoint(rc), bankEndpoint(rc)] });
});
afterAll(async () => { await server.close(); });

function makeRun(dir: string): { runId: string; token: string } {
  const runId = randomUUID();
  const token = randomUUID();
  store.createRun({ id: runId, instruction: 'test', input_name: 'test', run_token: token, model: null });
  for (const [name, content] of Object.entries(readCaseDir(join(ROOT, dir)))) {
    const path = join(tmp, runId, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    store.addFile(runId, name.startsWith('emails/') ? 'email' : name, name, createHash('sha256').update(content).digest('hex'), path);
  }
  return { runId, token };
}
async function connect(endpoint: string, runToken: string): Promise<Client> {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(server.urlFor(endpoint)), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}`, 'X-Run-Token': runToken } } }));
  return c;
}
async function call(c: Client, name: string, args: Record<string, unknown> = {}): Promise<{ error: boolean; body: any }> {
  const r = await c.callTool({ name, arguments: args });
  const t = (r.content as Array<{ text: string }>)[0]?.text ?? '';
  let body: unknown = t;
  try { body = JSON.parse(t); } catch { /* plain text */ }
  return { error: Boolean(r.isError), body };
}

describe('run tokens', () => {
  it('stop working once the run has finished, failed or been cancelled', async () => {
    for (const status of ['completed', 'failed', 'cancelled'] as const) {
      const { runId, token } = makeRun('samples/hard-1');
      const ap = await connect('ap-mcp', token);
      const bank = await connect('bank-mock', token);
      expect((await call(ap, 'load_inputs')).error).toBe(false);
      store.updateRun(runId, { status });
      expect(await call(ap, 'load_inputs')).toMatchObject({ error: true, body: expect.stringMatching(/token no longer works/) });
      expect((await call(bank, 'release_payment_batch', { line_nos: [2] })).body).toMatch(/token no longer works/);
    }
  });
  it('keep working while the run is running or waiting for approval or input', async () => {
    const { runId, token } = makeRun('samples/hard-1');
    const ap = await connect('ap-mcp', token);
    for (const status of ['waiting_approval', 'waiting_input', 'running'] as const) {
      store.updateRun(runId, { status });
      expect((await call(ap, 'load_inputs')).error).toBe(false);
    }
  });
});

describe('account numbers sent to the model', () => {
  it('are masked in email bodies and rule reasons', async () => {
    const { token } = makeRun('samples/hard-1');
    const ap = await connect('ap-mcp', token);
    const mail = (await call(ap, 'read_vendor_emails', { vendor_id: 'V101' })).body;
    const body = mail.emails.find((e: any) => e.file === 'emails/02_bank_change.txt').body;
    expect(body).toContain('Account: ••••9517');
    expect(body).not.toContain('876684999517');
    const { dataset_id } = (await call(ap, 'load_inputs')).body;
    expect(JSON.stringify((await call(ap, 'run_checks', { dataset_id })).body)).not.toMatch(/\d{12}/);
  });
});
