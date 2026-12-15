/**
 * HTTP hardening for a local, sign-in-free app that can approve payments:
 * - Host allowlist: stops DNS rebinding, where a web page re-points its own domain at 127.0.0.1 and
 *   then reads the API or approves a payment as if it were this app.
 * - Origin check on state-changing requests: stops another site's page from posting to the API
 *   (a multipart form needs no CORS preflight, so it would otherwise reach POST /api/runs).
 * - Security headers: no framing (clickjacking the Approve button), strict CSP, no MIME sniffing.
 * - A limit on starting agent work, which spends model credits.
 */
import type { NextFunction, Request, Response } from 'express';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);

/** The hostname of a Host header or URL host, without port and brackets, lowercased. */
function hostnameOf(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(1, h.indexOf(']'));
  return h.replace(/:\d+$/, '');
}

function allowedName(name: string, extra: ReadonlySet<string>): boolean {
  return LOOPBACK.has(name) || name.endsWith('.localhost') || extra.has(name);
}

export function hostAllowed(host: string | undefined, extra: ReadonlySet<string> = new Set()): boolean {
  return Boolean(host) && allowedName(hostnameOf(host!), extra);
}

/** A browser Origin header from this app (any loopback port, so the Vite dev server works too). */
export function originAllowed(origin: string, extra: ReadonlySet<string> = new Set()): boolean {
  try {
    const u = new URL(origin);
    return (u.protocol === 'http:' || u.protocol === 'https:') && allowedName(hostnameOf(u.host), extra);
  } catch {
    return false; // includes the literal "null" origin of sandboxed frames and files
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

/** extraHosts: hostnames besides loopback that may serve the app (for example the host of PRG_PUBLIC_URL). */
export function guardRequests(extraHosts: string[] = []) {
  const extra = new Set(extraHosts.map((h) => h.toLowerCase()));
  return (req: Request, res: Response, next: NextFunction): void => {
    for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
    if (!hostAllowed(req.headers.host, extra)) {
      res.status(403).json({ error: 'This app only answers on localhost. Open it at http://localhost or http://127.0.0.1.' });
      return;
    }
    if (!SAFE_METHODS.has(req.method)) {
      const origin = req.headers.origin;
      const crossSite = req.headers['sec-fetch-site'] === 'cross-site';
      if ((origin !== undefined && !originAllowed(origin, extra)) || crossSite) {
        res.status(403).json({ error: 'Requests from other sites are refused.' });
        return;
      }
    }
    next();
  };
}

/**
 * At most `max` calls in any `windowMs` across the routes it guards (one local user, so one shared
 * budget): each call starts agent work that spends model credits.
 */
export function limitRate(max: number, windowMs: number, now: () => number = Date.now) {
  let stamps: number[] = [];
  // Generic over the route's params so adding it to a route keeps that route's req.params types.
  return <P>(_req: Request<P>, res: Response, next: NextFunction): void => {
    const t = now();
    stamps = stamps.filter((s) => t - s < windowMs);
    if (stamps.length >= max) {
      const wait = Math.ceil((windowMs - (t - stamps[0]!)) / 1000);
      res.setHeader('Retry-After', String(wait));
      res.status(429).json({ error: `Too many runs started in a short time. Try again in ${wait} seconds.` });
      return;
    }
    stamps.push(t);
    next();
  };
}

/**
 * Whether an error's message is ours to show. Our own checks throw a plain Error with a sentence for
 * the user; library and system errors (SQLite, file system, type errors) may carry paths, SQL or
 * internals, so the API answers those with a generic message and logs the detail.
 */
export function isUserFacing(err: unknown): err is Error {
  return err instanceof Error && err.constructor === Error && !('code' in err) && !('syscall' in err);
}
