/** Boot-time wiring: MCP servers on 127.0.0.1, their registration in TrueForge, and the agent spec sync. */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { apEndpoint, bankEndpoint, cashfreeRail, mockRail, RunContext, startMcpServer, type BankEndpoint, type PayoutRail, type RunningMcpServer, type Store } from '@prg/mcp';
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
  /** The bank's release with every check, for paying REVIEW lines a person overrode. */
  release: BankEndpoint['release'];
}

/** The payout rail chosen in .env. Cashfree is sandbox-only; missing keys stop startup with the fix. */
export function payoutRail(cfg: Config): PayoutRail {
  if (cfg.bank !== 'cashfree') return mockRail;
  const { clientId, clientSecret, publicKeyPath } = cfg.cashfree;
  if (!clientId || !clientSecret) throw new Error('PRG_BANK=cashfree needs CASHFREE_CLIENT_ID and CASHFREE_CLIENT_SECRET (Cashfree Payouts test keys) in .env.');
  return cashfreeRail({ clientId, clientSecret, publicKeyPem: publicKeyPath ? readFileSync(resolve(ROOT, publicKeyPath), 'utf8') : undefined });
}

export async function startMcp(store: Store, cfg: Config): Promise<Wiring> {
  const mcpToken = randomBytes(24).toString('hex');
  const rc = new RunContext(store);
  const bank = bankEndpoint(rc, payoutRail(cfg));
  const mcp = await startMcpServer({ port: cfg.mcpPort, token: mcpToken, endpoints: [apEndpoint(rc), bank] });
  return { mcp, mcpToken, release: bank.release };
}

/** Idempotent: re-register MCP servers (fresh static token each boot) and sync the agent. */
export async function syncTrueForge(tf: TrueForgeClient, w: Wiring, cfg: Config): Promise<string> {
  await tf.registerMcpServer('ap-mcp', w.mcp.urlFor('ap-mcp'), 'Payment Run Guard: load inputs, run payment controls, read vendor emails, validate drafts.', w.mcpToken);
  const rail = cfg.bank === 'cashfree' ? 'payouts through the Cashfree Payouts sandbox (test money only)' : 'payouts recorded by a mock bank';
  await tf.registerMcpServer('bank-mock', w.mcp.urlFor('bank-mock'), `Bank: release payments (${rail}) and send vendor verification requests; approval required.`, w.mcpToken);
  const { name, description, spec } = renderAgentSpec(cfg.model);
  try {
    return await tf.syncAgent(name, description, spec);
  } catch (err) {
    if (/Unknown model/.test(String(err))) throw new Error(`PRG_MODEL "${cfg.model}" is not configured in TrueForge. Add it under TrueForge Settings → Models, or set PRG_MODEL in .env to a model listed at ${cfg.trueforgeUrl}/api/v1/models.`, { cause: err });
    throw err;
  }
}
