/** Shared start-up for the API server and the agent eval. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '@prg/mcp';
import { ensureTrueForge, TrueForgeClient } from '@prg/trueforge';
import { alerter } from './alerts.ts';
import { config } from './config.ts';
import { RunManager, type RunnerOptions } from './runner.ts';
import { startMcp, syncTrueForge, type Wiring } from './setup.ts';

export interface Booted {
  store: Store;
  tf: TrueForgeClient;
  wiring: Wiring;
  runner: RunManager;
}

export async function boot(dbFile: string, opts: RunnerOptions = {}, log: (m: string) => void = console.log): Promise<Booted> {
  mkdirSync(config.dataDir, { recursive: true });
  const store = new Store(join(config.dataDir, dbFile));
  const state = await ensureTrueForge(config.trueforgeUrl, { logFile: join(config.dataDir, 'trueforge.log'), log });
  log(`TrueForge ${state} at ${config.trueforgeUrl}`);
  const tf = new TrueForgeClient(config.trueforgeUrl);
  let wiring: Wiring;
  try {
    wiring = await startMcp(store, config);
  } catch (err) {
    throw new Error(`Could not start the MCP server on 127.0.0.1:${config.mcpPort} (${err instanceof Error ? err.message : String(err)}). Is another Payment Run Guard server running?`);
  }
  const agent = await syncTrueForge(tf, wiring, config);
  log(`MCP servers on 127.0.0.1:${wiring.mcp.port} registered; agent ${config.agentName} ${agent} (model ${config.model})`);
  // Alerts are off in test mode (autoApprove), so evals never post to a real channel.
  const onStatus = opts.autoApprove ? null : alerter(store, config.alerts, { log });
  if (onStatus) log(`Alerts on (${config.alerts.format || 'auto-detected format'})`);
  return { store, tf, wiring, runner: new RunManager(store, tf, config, { ...opts, ...(onStatus ? { onStatus } : {}) }) };
}
