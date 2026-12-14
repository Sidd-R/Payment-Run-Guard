/**
 * npm run gateway: register the TrueFoundry AI Gateway in TrueForge as its built-in "truefoundry"
 * model provider, exposing the models named in PRG_MODEL and PRG_FALLBACK_MODELS.
 * Reads TFY_GATEWAY_URL and TFY_API_KEY from the environment or the local .env (never committed).
 * The key goes only to TrueForge; model calls then flow app -> TrueForge -> gateway.
 */
import { TrueForgeClient } from '../packages/trueforge/src/index.ts';
import { config } from '../apps/server/src/config.ts';

const gateway = process.env.TFY_GATEWAY_URL?.replace(/\/$/, '');
const key = process.env.TFY_API_KEY;
if (!gateway || !key) {
  console.error('Set TFY_GATEWAY_URL (e.g. https://<tenant>.truefoundry.cloud/api/llm) and TFY_API_KEY in .env first.');
  process.exit(1);
}

// TrueForge model names allow only [a-z0-9-]; gateway ids may contain dots (gpt-6.2-sol).
const toName = (id: string): string => id.split('/').pop()!.toLowerCase().replace(/[^a-z0-9]+/g, '-');

const res = await fetch(`${gateway}/models`, { headers: { Authorization: `Bearer ${key}` } });
if (!res.ok) {
  console.error(`Gateway ${gateway}/models returned ${res.status}: check TFY_GATEWAY_URL and TFY_API_KEY.`);
  process.exit(1);
}
const available = ((await res.json()) as { data: Array<{ id: string }> }).data.map((m) => m.id);

const wanted = [config.model, ...config.fallbackModels].filter((m) => m.startsWith('truefoundry/')).map((m) => m.slice('truefoundry/'.length));
const models = wanted.map((name) => {
  const id = available.find((a) => toName(a) === name);
  if (!id) {
    console.error(`Model "${name}" is not on the gateway. Available: ${available.map(toName).join(', ')}`);
    process.exit(1);
  }
  return { name, model_id: id, properties: { context_length: 200_000, max_output_tokens: 32_000 } };
});

const tf = new TrueForgeClient(config.trueforgeUrl);
await tf.request('PUT', '/api/v1/settings/model-providers', { manifest: { type: 'truefoundry', base_url: gateway, auth: { api_key: key }, models } });
console.log(`TrueForge provider "truefoundry" -> ${gateway}: ${models.map((m) => `truefoundry/${m.name} (${m.model_id})`).join(', ')}`);
