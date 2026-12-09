/** Make sure a local TrueForge is up: health-check, else start it with npx and wait. */
import { spawn } from 'node:child_process';
import { openSync } from 'node:fs';
import { TrueForgeClient } from './client.ts';

export async function ensureTrueForge(baseUrl: string, opts: { logFile?: string; timeoutMs?: number; log?: (m: string) => void } = {}): Promise<'running' | 'started'> {
  const client = new TrueForgeClient(baseUrl, 3000);
  if (await client.healthy()) return 'running';
  const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(baseUrl);
  if (!local) throw new Error(`TrueForge at ${baseUrl} is not reachable and is not local, so it cannot be started here.`);
  const port = new URL(baseUrl).port || '8790';
  opts.log?.(`TrueForge is down; starting it on port ${port} with npx @truefoundry/trueforge@latest`);
  const out = opts.logFile ? openSync(opts.logFile, 'a') : 'ignore';
  const child = spawn('npx', ['-y', '@truefoundry/trueforge@latest'], {
    detached: true,
    stdio: ['ignore', out, out],
    // Without this allow-list TrueForge refuses to call MCP servers on localhost.
    env: { ...process.env, PORT: port, OUTBOUND_URL_ALLOWED_HOSTS: JSON.stringify(['127.0.0.1', 'localhost']) },
  });
  child.unref();
  const deadline = Date.now() + (opts.timeoutMs ?? 120_000);
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1500));
    if (await client.healthy()) return 'started';
  }
  throw new Error(`TrueForge did not become healthy at ${baseUrl} within ${Math.round((opts.timeoutMs ?? 120_000) / 1000)} s.`);
}
