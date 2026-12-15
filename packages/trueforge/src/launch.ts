/** Make sure a local TrueForge is up: health-check, else start it with npx and wait. */
import { spawn } from 'node:child_process';
import { mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { TrueForgeClient } from './client.ts';

export async function ensureTrueForge(baseUrl: string, opts: { logFile?: string; timeoutMs?: number; log?: (m: string) => void } = {}): Promise<'running' | 'started'> {
  const client = new TrueForgeClient(baseUrl, 3000);
  if (await client.healthy()) return 'running';
  const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(baseUrl);
  if (!local) throw new Error(`TrueForge at ${baseUrl} is not reachable and is not local, so it cannot be started here.`);
  const port = new URL(baseUrl).port || '8790';
  opts.log?.(`TrueForge is down; starting it on port ${port} with npx @truefoundry/trueforge@latest`);
  if (opts.logFile) mkdirSync(dirname(opts.logFile), { recursive: true });
  const out = opts.logFile ? openSync(opts.logFile, 'a') : 'ignore';
  // On Windows npx is npx.cmd, which Node only runs through a shell (one fixed command string).
  const win = process.platform === 'win32';
  const child = spawn(win ? 'npx -y @truefoundry/trueforge@latest' : 'npx', win ? [] : ['-y', '@truefoundry/trueforge@latest'], {
    detached: true,
    stdio: ['ignore', out, out],
    shell: win,
    windowsHide: true,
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
