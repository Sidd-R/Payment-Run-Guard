/** Retry / fallback policy, adapted from ForgePilot Round 1 (src/trueforge/resilience.ts). */
import { HttpError } from './client.ts';

export type FailureKind = 'retry' | 'next-model';
export const RETRY_DELAYS_MS = [1000, 3000];

const NEXT_MODEL = [/invalid api key/i, /unauthori[sz]ed|unauthenticated/i, /\(401\)/, /\(403\)/, /unknown model/i, /model.*not found/i, /no such model/i, /econnrefused|connection refused/i];
const RETRY = [/timed? ?out/i, /\(429\)|\b429\b/, /\(5\d\d\)/, /rate limit/i, /overloaded/i, /temporarily unavailable/i, /stream ended/i];

export function classifyFailure(status: number | undefined, message: string): FailureKind {
  if (status === 429 || status === 408 || (status !== undefined && status >= 500)) return 'retry';
  if (status === 401 || status === 403) return 'next-model';
  if (NEXT_MODEL.some((p) => p.test(message))) return 'next-model';
  if (RETRY.some((p) => p.test(message))) return 'retry';
  return 'retry';
}

export class AttemptFailed extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'AttemptFailed';
  }
}

export interface AttemptLog {
  model: string;
  attempt: number;
  error: string;
  kind: FailureKind;
}

/**
 * Run `attempt(model)` over [primary, ...fallbacks]. Transient failures are
 * retried twice (1 s, 3 s); 401 / unknown model / connection refused move
 * to the next model immediately. Each attempt is expected to use a fresh
 * session. `shouldStop` aborts the loop (e.g. user cancel).
 */
export async function withFallback<T>(
  models: string[],
  attempt: (model: string) => Promise<T>,
  hooks: { onFailure?: (log: AttemptLog) => void; shouldStop?: () => boolean; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ model: string; value: T }> {
  const sleep = hooks.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let last = 'no model configured';
  for (const model of models) {
    for (let i = 0; i <= RETRY_DELAYS_MS.length; i++) {
      if (hooks.shouldStop?.()) throw new Error('cancelled');
      try {
        return { model, value: await attempt(model) };
      } catch (err) {
        const status = err instanceof HttpError || err instanceof AttemptFailed ? err.status : undefined;
        last = err instanceof Error ? err.message : String(err);
        const kind = classifyFailure(status, last);
        hooks.onFailure?.({ model, attempt: i + 1, error: last, kind });
        if (kind === 'next-model' || i === RETRY_DELAYS_MS.length) break;
        await sleep(RETRY_DELAYS_MS[i] ?? 1000);
      }
    }
  }
  throw new Error(`All models failed. Last error: ${last}`);
}
