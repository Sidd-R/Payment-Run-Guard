/** Boot-time wiring: MCP servers on 127.0.0.1, their registration in TrueForge, and the agent spec sync. */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { apEndpoint, bankEndpoint, RunContext, startMcpServer, type RunningMcpServer, type Store } from '@prg/mcp';
import { TrueForgeClient, type WireAgentSpec } from '@prg/trueforge';
import { ROOT, type Config } from './config.ts';

/** The agent manifest with model, playbook (SKILL.md body) and investigator instructions filled in. */
export function renderAgentSpec(model: string): { name: string; description: string; spec: WireAgentSpec } {
  const doc = parse(readFileSync(join(ROOT, 'agents', 'payment-run-guard.yaml'), 'utf8')) as { name: string; description: string; manifest: WireAgentSpec };
  const playbook = readFileSync(join(ROOT, 'skills', 'payment-controls', 'SKILL.md'), 'utf8').replace(/^---[\s\S]*?---\s*/, '');
  const investigator = readFileSync(join(ROOT, 'agents', 'vendor-investigator.md'), 'utf8').trim();
  const spec = structuredClone(doc.manifest);
  spec.model.name = model;
  spec.instructions = (spec.instructions ?? '').replace('{{PLAYBOOK}}', playbook.trim()).replace('{{INVESTIGATOR}}', investigator);
  return { name: doc.name, description: doc.description, spec };
}

export interface Wiring {
  mcp: RunningMcpServer;
  mcpToken: string;
}

export async function startMcp(store: Store, cfg: Config): Promise<Wiring> {
  const mcpToken = randomBytes(24).toString('hex');
  const rc = new RunContext(store);
  const mcp = await startMcpServer({ port: cfg.mcpPort, token: mcpToken, endpoints: [apEndpoint(rc), bankEndpoint(rc)] });
  return { mcp, mcpToken };
}

/** Idempotent: re-register MCP servers (fresh static token each boot) and sync the agent. */
export async function syncTrueForge(tf: TrueForgeClient, w: Wiring, cfg: Config): Promise<string> {
  await tf.registerMcpServer('ap-mcp', w.mcp.urlFor('ap-mcp'), 'Payment Run Guard: load inputs, run payment controls, read vendor emails, validate drafts.', w.mcpToken);
  await tf.registerMcpServer('bank-mock', w.mcp.urlFor('bank-mock'), 'Mock bank: release payments and send vendor verification requests (approval required).', w.mcpToken);
  const { name, description, spec } = renderAgentSpec(cfg.model);
  try {
    return await tf.syncAgent(name, description, spec);
  } catch (err) {
    if (/Unknown model/.test(String(err))) throw new Error(`PRG_MODEL "${cfg.model}" is not configured in TrueForge. Add it under TrueForge Settings → Models, or set PRG_MODEL in .env to a model listed at ${cfg.trueforgeUrl}/api/v1/models.`, { cause: err });
    throw err;
  }
}
