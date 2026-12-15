import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadInputs, runChecks, type Results } from '@prg/engine';
import { Store } from '@prg/mcp';
import { createApp } from '../src/app.ts';
import { config, ROOT } from '../src/config.ts';
import { createRun } from '../src/runs.ts';
import { readCaseDir } from '../../../scripts/caseio.ts';
import type { RunManager } from '../src/runner.ts';

const store = new Store(':memory:');
const live = new Set<string>();
const releaseReviewed = vi.fn();
const runner = { bus: new EventEmitter(), isLive: (id: string) => live.has(id), releaseReviewed, sessionUrl: () => null } as unknown as RunManager;
const cfg = { ...config, dataDir: mkdtempSync(join(tmpdir(), 'prg-ovr-')) };
const files = readCaseDir(join(ROOT, 'samples', 'hard-1'));
let server: Server;
let base: string;

beforeAll(async () => {
  const tf = { healthy: async () => false } as never;
  server = createApp({ store, runner, tf, cfg, mcpUrl: 'http://127.0.0.1:1/ap-mcp/mcp' }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });

/** A hard-1 run with results: line 8 is REVIEW (R3), line 1 is HOLD. */
function newRun(status: 'completed' | 'running' = 'completed', edit?: (r: Results) => Results): string {
  const id = createRun(store, cfg.dataDir, files, 'test', 'test', 'm');
  const results = runChecks(loadInputs(files));
  store.saveResults(id, edit ? edit(results) : results);
  store.updateRun(id, { status });
  return id;
}
const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('release anyway review overrides', () => {
  it('validates the reviewer reason and name before starting the follow-up', async () => {
    const id = newRun();
    expect((await post(`/api/runs/${id}/release-reviewed`, { line_nos: [8], reason: 'short', by: 'Asha' })).status).toBe(400);
    expect((await post(`/api/runs/${id}/release-reviewed`, { line_nos: [8], reason: 'Called vendor about invoice', by: '  ' })).status).toBe(400);
    expect((await post(`/api/runs/${id}/release-reviewed`, { line_nos: ['8'], reason: 'Called vendor about invoice', by: 'Asha' })).status).toBe(400);

    const response = await post(`/api/runs/${id}/release-reviewed`, { line_nos: [8], reason: 'Called vendor about invoice', by: 'Asha' });
    expect(response.status).toBe(202);
    expect(releaseReviewed).toHaveBeenLastCalledWith(id, [8], 'Called vendor about invoice', 'Asha');
  });

  it('allows an active override to be undone only after the run finishes and before payment', async () => {
    const id = newRun('running');
    store.addOverride({ id: 'OVR-1', run_id: id, line_no: 8, reason: 'Called vendor about invoice', by_name: 'Asha' });
    live.add(id);
    expect((await fetch(`${base}/api/runs/${id}/overrides/8`, { method: 'DELETE' })).status).toBe(409);
    live.delete(id);
    store.updateRun(id, { status: 'completed' });
    expect((await fetch(`${base}/api/runs/${id}/overrides/8`, { method: 'DELETE' })).status).toBe(200);
    expect(store.overrides(id)).toHaveLength(1);
    expect(store.activeOverrides(id).size).toBe(0);
    expect((await fetch(`${base}/api/runs/${id}/overrides/8`, { method: 'DELETE' })).status).toBe(404);
  });
});
