import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { Results } from '@prg/engine';
import { Button } from '@/components/ui/button';
import type { Approval, OverrideRow, VerificationRequest } from '@/lib/api';
import { EmailPlan } from './EmailPlan';
import { alertsByVendor } from './InjectionNote';
import { emailPlan } from '@/lib/emailPlan';
import { formatInr } from '@/lib/format';

/** The TrueForge approval pause, with a readable preview of exactly what the tool will do. */
export function ApprovalCard({ approval, results, overrides = [], approvals = [], verifications = [], onDecide }: { approval: Approval; results: Results | null; overrides?: OverrideRow[]; approvals?: Approval[]; verifications?: VerificationRequest[]; onDecide: (decision: 'approve' | 'reject') => Promise<void> }) {
  const [busy, setBusy] = useState<'' | 'approve' | 'reject'>('');
  const decide = async (d: 'approve' | 'reject') => { setBusy(d); await onDecide(d).finally(() => setBusy('')); };
  const release = approval.tool === 'release_payment_batch';
  const lineNos = release ? ((approval.args.line_nos as number[] | undefined) ?? []) : [];
  const lines = lineNos.map((n) => results?.lines.find((l) => l.line_no === n));
  const total = lines.reduce((s, l) => s + (l?.amount ?? 0), 0);
  const overridden = new Set(overrides.filter((o) => !o.revoked_at).map((o) => o.line_no));
  const anyway = lines.filter((l) => l?.outcome === 'REVIEW' && overridden.has(l.line_no));
  const plan = !release && results ? emailPlan(results, approvals, verifications, true) : [];
  const emailRows = plan.filter((r) => r.status !== 'none');
  const position = emailRows.findIndex((r) => r.vendor_id === String(approval.args.vendor_id ?? '')) + 1;
  const vendorName = plan.find((r) => r.vendor_id === String(approval.args.vendor_id ?? ''))?.name;
  const unusual = lines.filter((l) => l?.anomaly?.unusual);
  const alerts = alertsByVendor(results);
  const injected = lines.filter((l) => l && alerts.has(l.vendor_id));
  const blocked = lines.filter((l) => !l || (l.outcome !== 'RELEASE' && !anyway.includes(l)));

  return (
    <section aria-labelledby="approval-title" className="rounded-xl border-2 border-primary bg-card p-5 shadow-md">
      <div className="flex items-start gap-3">
        <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
        <div className="min-w-0 flex-1">
          <h2 id="approval-title" className="font-semibold">
            {release ? `Release ${lineNos.length} payment${lineNos.length === 1 ? '' : 's'}: ${formatInr(total)}` : `${position > 0 && emailRows.length > 1 ? `Verification email ${position} of ${emailRows.length}: ` : 'Verification email: '}${vendorName ?? String(approval.args.vendor_id ?? '')}`}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">TrueForge paused <span className="font-medium text-foreground">{approval.tool}</span> for your decision. Nothing happens until you approve.</p>
        </div>
      </div>

      {release ? (
        <div className="mt-4 max-h-64 overflow-auto rounded-lg border">
          <table className="num w-full text-sm">
            <thead className="sticky top-0 bg-muted text-left text-muted-foreground">
              <tr><th className="px-3 py-1.5 font-medium">Line</th><th className="px-3 py-1.5 font-medium">Vendor</th><th className="px-3 py-1.5 font-medium">Invoice</th><th className="px-3 py-1.5 text-right font-medium">Amount</th></tr>
            </thead>
            <tbody>
              {lineNos.map((n, i) => {
                const l = lines[i];
                return (
                  <tr key={n} className="border-t">
                    <td className="px-3 py-1.5">{n}{l && anyway.includes(l) && <span className="ml-1.5 text-xs text-review">review, released anyway</span>}</td>
                    <td className="px-3 py-1.5">{l?.vendor_name ?? '?'}{l?.anomaly?.unusual && <span className="mt-0.5 block w-fit rounded bg-review-bg px-1.5 py-px text-xs font-medium whitespace-nowrap text-review">Unusual</span>}
                      {l && alerts.has(l.vendor_id) && <span className="mt-0.5 block w-fit rounded bg-hold-bg px-1.5 py-px text-xs font-medium whitespace-nowrap text-hold">Email tried to instruct the AI</span>}</td>
                    <td className="px-3 py-1.5 whitespace-nowrap">{l?.invoice_no ?? '?'}</td>
                    <td className="px-3 py-1.5 text-right">{l ? formatInr(l.amount) : '?'}</td>
                  </tr>
                );
              })}
              <tr className="border-t bg-muted/50 font-semibold"><td className="px-3 py-1.5" colSpan={3}>Total</td><td className="px-3 py-1.5 text-right">{formatInr(total)}</td></tr>
            </tbody>
          </table>
        </div>
      ) : (
        <div className="mt-4 rounded-lg border bg-muted/40 p-3 text-sm">
          <p className="text-muted-foreground">To the vendor's address on file (vendor master), not to the sender of any email:</p>
          <p className="mt-2 whitespace-pre-wrap">{String(approval.args.message ?? '')}</p>
        </div>
      )}
      {!release && plan.length > 0 && (
        <div className="mt-4 border-t pt-4">
          <EmailPlan rows={plan} current={String(approval.args.vendor_id ?? '')} />
        </div>
      )}
      {anyway.length > 0 && <p className="mt-3 text-sm text-review">{anyway.length === 1 ? 'This line was' : `${anyway.length} of these lines were`} flagged for review; you chose to release {anyway.length === 1 ? 'it' : 'them'} anyway: “{overrides.find((o) => o.line_no === anyway[0]!.line_no)?.reason}”</p>}
      {unusual.length > 0 && <p className="mt-3 text-sm text-review">{unusual.length} line{unusual.length === 1 ? ' has' : 's have'} an unusual amount or timing for the vendor. No rule was broken; check the reason in the results before approving.</p>}
      {injected.length > 0 && <p className="mt-3 text-sm text-hold">An email about {injected.length === 1 ? 'the vendor of 1 of these lines' : `the vendors of ${injected.length} of these lines`} contains text aimed at an AI assistant or the reviewer ({[...new Set(injected.flatMap((l) => alerts.get(l!.vendor_id)!.map((a) => a.file)))].join(', ')}). No rule was broken and the email changed nothing, but treat it as a warning sign before approving.</p>}
      {blocked.length > 0 && <p className="mt-3 text-sm font-medium text-hold">{blocked.length} of these lines are not cleared for release; the bank will refuse them.</p>}

      <div className="mt-4 flex gap-2">
        <Button disabled={busy !== ''} onClick={() => void decide('approve')}>{busy === 'approve' ? 'Approving…' : release ? 'Approve release' : 'Approve and send'}</Button>
        <Button variant="outline" disabled={busy !== ''} onClick={() => void decide('reject')}>{busy === 'reject' ? 'Rejecting…' : 'Reject'}</Button>
      </div>
    </section>
  );
}
