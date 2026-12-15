import { createServer, type IncomingMessage, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadInputs, runChecks } from '@prg/engine';
import { Store } from '@prg/mcp';
import { readCaseDir } from '../../../scripts/caseio.ts';
import { alertBody, alertFormat, alerter, buildAlert } from '../src/alerts.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const URL_BASE = 'http://localhost:8795';

function seed(): { store: Store; runId: string } {
  const store = new Store(':memory:');
  const runId = randomUUID();
  store.createRun({ id: runId, instruction: 'test', input_name: 'hard-1', run_token: randomUUID(), model: null });
  store.saveResults(runId, runChecks(loadInputs(readCaseDir(join(ROOT, 'samples', 'hard-1')))));
  return { store, runId };
}

describe('alert format', () => {
  it('detects Slack and Teams webhooks, and falls back to plain JSON', () => {
    expect(alertFormat('https://hooks.slack.com/services/T0/B0/xyz')).toBe('slack');
    expect(alertFormat('https://acme.webhook.office.com/webhookb2/abc')).toBe('teams');
    expect(alertFormat('https://prod-12.westus.logic.azure.com/workflows/abc')).toBe('teams');
    expect(alertFormat('https://default123.environment.api.powerplatform.com/powerautomate/abc')).toBe('teams');
    expect(alertFormat('https://example.com/hook')).toBe('json');
    expect(alertFormat('https://example.com/hook', 'slack')).toBe('slack');
  });
});

describe('alert content', () => {
  it('asks for approval with the count and amount, and never includes bank details', () => {
    const { store, runId } = seed();
    store.addApproval({ id: 'a1', run_id: runId, turn_id: 't', thread_id: 'main', tool_call_id: 'c1', tool: 'release_payment_batch', args_json: JSON.stringify({ line_nos: [2, 4] }) });
    const a = buildAlert(store, runId, 'waiting_approval', URL_BASE)!;
    expect(a).toEqual({
      event: 'approval', title: 'Approval needed: PRB-2026-W51-83', url: `${URL_BASE}/runs/${runId}`,
      lines: ['Release 2 payments, ₹1,31,844.86', 'Release 8 lines · ₹14,86,637.09 | Held 3 lines · ₹6,40,116.66 | Review 1 line · ₹41,511.49'],
    });
    for (const f of ['slack', 'teams', 'json'] as const) expect(JSON.stringify(alertBody(a, f))).not.toMatch(/\d{9,}|IFSC|acme-traders/i);
  });
  it('describes a verification request, a finished run and a failed run', () => {
    const { store, runId } = seed();
    store.addApproval({ id: 'a2', run_id: runId, turn_id: 't', thread_id: 'main', tool_call_id: 'c2', tool: 'send_vendor_verification_request', args_json: JSON.stringify({ vendor_id: 'V101', message: 'Please confirm your bank account 854077544248.' }) });
    expect(buildAlert(store, runId, 'waiting_approval', URL_BASE)!.lines[0]).toBe('Send a bank-detail verification request to vendor V101');
    expect(buildAlert(store, runId, 'completed', URL_BASE)).toMatchObject({ event: 'completed', title: 'Run finished: PRB-2026-W51-83', lines: [expect.stringMatching(/^Release 8 lines/), 'Paid 0 lines · ₹0'] });
    store.updateRun(runId, { error: 'TrueForge is not reachable' });
    expect(buildAlert(store, runId, 'failed', URL_BASE)).toMatchObject({ event: 'failed', lines: ['TrueForge is not reachable'] });
    expect(buildAlert(store, runId, 'running', URL_BASE)).toBeNull();
    expect(buildAlert(store, runId, 'cancelled', URL_BASE)).toBeNull();
  });
  it('marks practice runs', () => {
    const { store, runId } = seed();
    const practice = randomUUID();
    store.createRun({ id: practice, instruction: 't', input_name: 'sample: hard-1', run_token: randomUUID(), model: null, practice: true });
    store.saveResults(practice, store.latestResults(runId));
    expect(buildAlert(store, practice, 'completed', URL_BASE)!.title).toBe('Run finished: [Practice] PRB-2026-W51-83');
  });
  it('builds a Slack message with a button and a Teams adaptive card', () => {
    const a = { event: 'approval' as const, title: 'Approval needed: B1', lines: ['Release 1 payment, ₹10'], url: `${URL_BASE}/runs/x` };
    expect(alertBody(a, 'slack')).toMatchObject({ text: expect.stringContaining('Approval needed: B1'), blocks: [{ type: 'section' }, { type: 'actions', elements: [{ url: a.url, text: { text: 'Review and approve' } }] }] });
    expect(alertBody(a, 'teams')).toMatchObject({ type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: { type: 'AdaptiveCard', actions: [{ type: 'Action.OpenUrl', url: a.url }] } }] });
  });
});

describe('sending alerts', () => {
  let server: Server; let url = ''; const received: any[] = []; let reply = 200;
  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res) => {
      let data = '';
      req.on('data', (c) => { data += String(c); });
      req.on('end', () => { received.push({ type: req.headers['content-type'], body: JSON.parse(data) }); res.writeHead(reply).end(); });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/hook`;
  });
  afterAll(() => { server.close(); });

  const sent = () => { let done!: (ok: boolean) => void; const p = new Promise<boolean>((r) => { done = r; }); return { p, done }; };

  it('posts JSON to the webhook, and is off without a URL', async () => {
    const { store, runId } = seed();
    expect(alerter(store, { webhookUrl: '', format: '', publicUrl: URL_BASE })).toBeNull();
    const s = sent();
    alerter(store, { webhookUrl: url, format: '', publicUrl: URL_BASE }, { onSent: s.done })!(runId, 'completed');
    expect(await s.p).toBe(true);
    expect(received.at(-1)).toMatchObject({ type: 'application/json', body: { event: 'completed', title: 'Run finished: PRB-2026-W51-83' } });
  });
  it('logs a refused or unreachable webhook and never throws', async () => {
    const { store, runId } = seed();
    const logs: string[] = [];
    reply = 500;
    const s1 = sent();
    alerter(store, { webhookUrl: url, format: 'slack', publicUrl: URL_BASE }, { log: (m) => logs.push(m), onSent: s1.done })!(runId, 'completed');
    expect(await s1.p).toBe(false);
    reply = 200;
    const s2 = sent();
    expect(() => alerter(store, { webhookUrl: 'http://127.0.0.1:1/none', format: '', publicUrl: URL_BASE }, { log: (m) => logs.push(m), onSent: s2.done })!(runId, 'completed')).not.toThrow();
    expect(await s2.p).toBe(false);
    expect(logs).toEqual([expect.stringMatching(/refused by the webhook \(HTTP 500\)/), expect.stringMatching(/could not be sent/)]);
    expect(logs.join(' ')).not.toContain('127.0.0.1:1');
  });
});
