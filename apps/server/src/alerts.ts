/**
 * Slack / Teams alerts when a run needs approval, finishes or fails. Messages carry the
 * batch, totals and a link to the run; never bank details, emails or vendor contacts.
 * Sending is fire-and-forget: an alert failure is logged and never affects the run.
 */
import { formatInr, type Results } from '@prg/engine';
import type { RunStatus, Store } from '@prg/mcp';

export type AlertFormat = 'slack' | 'teams' | 'json';
export interface AlertConfig { webhookUrl: string; format: AlertFormat | ''; publicUrl: string }

/** Slack incoming webhooks, Teams (Power Automate workflows or legacy connectors), or plain JSON for anything else. */
export function alertFormat(url: string, override: AlertFormat | '' = ''): AlertFormat {
  if (override) return override;
  const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
  if (host === 'hooks.slack.com') return 'slack';
  if (/(^|\.)webhook\.office\.com$|(^|\.)logic\.azure\.com$|(^|\.)powerplatform\.com$|(^|\.)environment\.api\.powerplatform\.com$/.test(host)) return 'teams';
  return 'json';
}

export interface Alert { title: string; lines: string[]; url: string; event: 'approval' | 'completed' | 'failed' }

const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;

/** The alert for a status change, or null when the status is not worth a message. */
export function buildAlert(store: Store, runId: string, status: RunStatus, publicUrl: string): Alert | null {
  const run = store.getRun(runId);
  if (!run) return null;
  const r = store.latestResults<Results>(runId);
  // Practice runs (samples) say so, so nobody treats a demo alert as real money.
  const batch = `${run.practice ? '[Practice] ' : ''}${r?.batch_id ?? run.input_name}`;
  const url = `${publicUrl.replace(/\/$/, '')}/runs/${runId}`;
  const totals = r && !r.stop
    ? [`Release ${plural(r.headline.release.count, 'line')} · ${formatInr(r.headline.release.amount)}`, `Held ${plural(r.headline.hold.count, 'line')} · ${formatInr(r.headline.hold.amount)}`, `Review ${plural(r.headline.review.count, 'line')} · ${formatInr(r.headline.review.amount)}`].join(' | ')
    : r?.stop ? `Stopped: the batch total does not match the control total (difference ${formatInr(Math.abs(r.stop.difference))}).` : null;
  if (status === 'waiting_approval') {
    const a = store.approvals(runId).filter((x) => x.status === 'pending').at(-1);
    if (!a) return null;
    const args = JSON.parse(a.args_json) as { line_nos?: number[]; vendor_id?: string };
    const what = a.tool === 'release_payment_batch'
      ? (() => { const nos = args.line_nos ?? []; const amt = (r?.lines ?? []).filter((l) => nos.includes(l.line_no)).reduce((s, l) => s + l.amount, 0); return `Release ${plural(nos.length, 'payment')}, ${formatInr(amt)}`; })()
      : `Send a bank-detail verification request to vendor ${args.vendor_id ?? '?'}`;
    return { event: 'approval', title: `Approval needed: ${batch}`, lines: [what, ...(totals ? [totals] : [])], url };
  }
  if (status === 'completed') {
    const paid = store.payments(runId);
    return { event: 'completed', title: `Run finished: ${batch}`, lines: [...(totals ? [totals] : []), `Paid ${plural(paid.length, 'line')} · ${formatInr(paid.reduce((s, p) => s + p.amount_paise, 0))}`], url };
  }
  if (status === 'failed') {
    return { event: 'failed', title: `Run failed: ${batch}`, lines: [(run.error ?? 'Unknown error').slice(0, 300)], url };
  }
  return null;
}

/** Request body for each webhook type. */
export function alertBody(a: Alert, format: AlertFormat): unknown {
  if (format === 'slack') {
    return {
      text: `${a.title}\n${a.lines.join('\n')}\n${a.url}`,
      blocks: [
        { type: 'section', text: { type: 'mrkdwn', text: `*${a.title}*\n${a.lines.join('\n')}` } },
        { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: a.event === 'approval' ? 'Review and approve' : 'Open run' }, url: a.url }] },
      ],
    };
  }
  if (format === 'teams') {
    return {
      type: 'message',
      attachments: [{
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
          body: [{ type: 'TextBlock', text: a.title, weight: 'Bolder', wrap: true }, ...a.lines.map((t) => ({ type: 'TextBlock', text: t, wrap: true }))],
          actions: [{ type: 'Action.OpenUrl', title: a.event === 'approval' ? 'Review and approve' : 'Open run', url: a.url }],
        },
      }],
    };
  }
  return { event: a.event, title: a.title, lines: a.lines, url: a.url };
}

/** A status listener that posts alerts. Returns null when no webhook is configured. */
export function alerter(store: Store, cfg: AlertConfig, opts: { fetch?: typeof fetch; log?: (m: string) => void; onSent?: (ok: boolean) => void } = {}): ((runId: string, status: RunStatus) => void) | null {
  if (!cfg.webhookUrl) return null;
  const format = alertFormat(cfg.webhookUrl, cfg.format);
  const doFetch = opts.fetch ?? fetch;
  const log = opts.log ?? ((m: string) => console.warn(m));
  return (runId, status) => {
    let alert: Alert | null;
    try { alert = buildAlert(store, runId, status, cfg.publicUrl); } catch (err) { log(`Alert not built for run ${runId}: ${String(err)}`); return; }
    if (!alert) return;
    doFetch(cfg.webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(alertBody(alert, format)), signal: AbortSignal.timeout(10_000) })
      .then((res) => { if (!res.ok) log(`Alert for run ${runId} was refused by the webhook (HTTP ${res.status}).`); opts.onSent?.(res.ok); })
      .catch((err: unknown) => { log(`Alert for run ${runId} could not be sent: ${err instanceof Error ? err.message : String(err)}`); opts.onSent?.(false); });
  };
}
