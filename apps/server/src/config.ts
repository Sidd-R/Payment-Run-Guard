/**
 * All runtime configuration in one place. Switching from
 * one model provider to another only changes values here (via .env):
 * the model id, the fallbacks, and their per-million-token prices.
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
if (existsSync(join(ROOT, '.env'))) process.loadEnvFile(join(ROOT, '.env'));

const num = (v: string | undefined, d: number): number => (v !== undefined && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : d);

export const config = {
  trueforgeUrl: (process.env.TRUEFORGE_BASE_URL ?? 'http://localhost:8790').replace(/\/$/, ''),
  /** Public URL for "Open in TrueForge" links (defaults to the API URL). */
  trueforgeUiUrl: (process.env.TRUEFORGE_UI_URL ?? process.env.TRUEFORGE_BASE_URL ?? 'http://localhost:8790').replace(/\/$/, ''),
  model: process.env.PRG_MODEL ?? 'truefoundry/claude-haiku-5-5',
  fallbackModels: (process.env.PRG_FALLBACK_MODELS ?? 'truefoundry/claude-sonnet-5-5').split(',').map((s) => s.trim()).filter(Boolean),
  /** USD per million tokens, for the cost column. TrueForge reports tokens, not dollars. */
  price: {
    input: num(process.env.PRG_PRICE_INPUT_PER_MTOK, 0),
    cachedInput: num(process.env.PRG_PRICE_CACHED_INPUT_PER_MTOK, 0),
    output: num(process.env.PRG_PRICE_OUTPUT_PER_MTOK, 0),
  },
  /** Prices for each fallback model, in PRG_FALLBACK_MODELS order: "input:cached:output" per model, comma-separated. */
  fallbackPrices: (process.env.PRG_FALLBACK_PRICES ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const [input, cachedInput, output] = s.split(':').map((v) => num(v, 0));
    return { input: input ?? 0, cachedInput: cachedInput ?? 0, output: output ?? 0 };
  }),
  /** Payout rail behind release_payment_batch: "mock" (default) or "cashfree" (Cashfree Payouts sandbox only). */
  bank: (process.env.PRG_BANK === 'cashfree' ? 'cashfree' : 'mock') as 'mock' | 'cashfree',
  cashfree: {
    clientId: process.env.CASHFREE_CLIENT_ID ?? '',
    clientSecret: process.env.CASHFREE_CLIENT_SECRET ?? '',
    /** Optional: PEM public key file from the Cashfree test dashboard, for 2FA by signature. */
    publicKeyPath: process.env.CASHFREE_PUBLIC_KEY_PATH ?? '',
  },
  /** Slack / Teams alerts: incoming webhook URL (keep it in .env), optional format override, and the app URL used in links. */
  alerts: {
    webhookUrl: process.env.PRG_ALERT_WEBHOOK_URL ?? '',
    format: (['slack', 'teams', 'json'].includes(process.env.PRG_ALERT_FORMAT ?? '') ? process.env.PRG_ALERT_FORMAT : '') as 'slack' | 'teams' | 'json' | '',
    publicUrl: (process.env.PRG_PUBLIC_URL ?? `http://localhost:${num(process.env.PRG_API_PORT, 8795)}`).replace(/\/$/, ''),
  },
  apiPort: num(process.env.PRG_API_PORT, 8795),
  mcpPort: num(process.env.PRG_MCP_PORT, 8788),
  dataDir: resolve(ROOT, process.env.PRG_DATA_DIR ?? 'data'),
  agentName: 'payment-run-guard',
};

export type Config = typeof config;

export const STANDARD_INSTRUCTION =
  'Review this payment batch before release. Hold anything unsafe, explain every hold with its source rows, and release only the clean payments after my approval.';

export function costUsd(t: { input: number; cached: number; output: number }, price = config.price): number {
  const fresh = Math.max(0, t.input - t.cached);
  return (fresh * price.input + t.cached * price.cachedInput + t.output * price.output) / 1_000_000;
}

/** Per-million-token prices for a model: the primary's, a fallback's by position, or zero if unknown. */
export function priceFor(model: string, cfg: Config = config): Config['price'] {
  if (model === cfg.model) return cfg.price;
  return cfg.fallbackPrices[cfg.fallbackModels.indexOf(model)] ?? { input: 0, cachedInput: 0, output: 0 };
}
