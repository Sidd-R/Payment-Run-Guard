import { CircleCheck, CircleDashed, CircleSlash, Clock, MailX } from 'lucide-react';
import type { EmailPlanRow, EmailStatus } from '@/lib/emailPlan';
import type { VerificationRequest } from '@/lib/api';
import { CodeChip } from './Pills';

const ICON: Record<EmailStatus, { icon: typeof CircleCheck; color: string }> = {
  sent: { icon: CircleCheck, color: 'text-release' },
  approved: { icon: CircleCheck, color: 'text-release' },
  pending: { icon: Clock, color: 'text-primary' },
  next: { icon: CircleDashed, color: 'text-muted-foreground' },
  rejected: { icon: CircleSlash, color: 'text-hold' },
  not_sent: { icon: CircleSlash, color: 'text-muted-foreground' },
  none: { icon: MailX, color: 'text-muted-foreground' },
};

/** The list itself; `current` highlights the vendor whose email is waiting for approval. */
export function EmailPlan({ rows, current }: { rows: EmailPlanRow[]; current?: string }) {
  const emailed = rows.filter((r) => r.status !== 'none');
  const skipped = rows.filter((r) => r.status === 'none');
  const done = emailed.filter((r) => r.status === 'sent').length;
  const Item = ({ r }: { r: EmailPlanRow }) => {
    const { icon: Icon, color } = ICON[r.status];
    const here = r.vendor_id === current;
    return (
      <li className={`flex items-start gap-2.5 rounded-lg px-2.5 py-2 ${here ? 'border-2 border-primary bg-primary/5' : 'border border-transparent'}`}>
        <Icon className={`mt-0.5 size-4 shrink-0 ${color}`} aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span className="font-medium">{r.name}</span>
            <span className="num text-xs text-muted-foreground">{r.vendor_id} · line{r.lines.length === 1 ? '' : 's'} {r.lines.join(', ')}</span>
            {r.codes.map((c) => <CodeChip key={c} code={c} />)}
            {here && <span className="text-xs font-semibold text-primary">This email</span>}
          </p>
          <p className={`mt-0.5 text-xs ${r.status === 'none' ? 'text-muted-foreground' : color}`}>{r.detail}</p>
        </div>
      </li>
    );
  };
  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm font-medium">Gets a verification email ({done} of {emailed.length} sent)</p>
        <p className="text-xs text-muted-foreground">Only vendors held for a recent bank change (R5) or a lookalike email (R9). Each email asks for your approval, one at a time, and goes to the address in the vendor master.</p>
        {emailed.length ? <ul className="mt-1.5 space-y-1">{emailed.map((r) => <Item key={r.vendor_id} r={r} />)}</ul> : <p className="mt-1.5 text-sm text-muted-foreground">None: no vendor is held for a bank-detail risk.</p>}
      </div>
      {skipped.length > 0 && (
        <div>
          <p className="text-sm font-medium">No email ({skipped.length})</p>
          <ul className="mt-1.5 space-y-1">{skipped.map((r) => <Item key={r.vendor_id} r={r} />)}</ul>
        </div>
      )}
    </div>
  );
}

/** Left-column panel under Activity: who gets a verification email, then what the mock outbox sent. */
export function VerificationPanel({ plan, verifications }: { plan: EmailPlanRow[]; verifications: VerificationRequest[] }) {
  if (!plan.length && !verifications.length) return null;
  return (
    <div className="space-y-4">
      {plan.length > 0 && (
        <section aria-labelledby="plan-title" className="rounded-xl border bg-card p-4">
          <h2 id="plan-title" className="mb-3 font-semibold">Vendor verification emails</h2>
          <EmailPlan rows={plan} />
        </section>
      )}

      {verifications.length > 0 && (
        <section aria-labelledby="ver-title" className="rounded-xl border bg-card p-4">
          <h2 id="ver-title" className="font-semibold">Verification emails sent (mock outbox)</h2>
          <ul className="mt-3 space-y-3 text-sm">
            {verifications.map((v) => (
              <li key={v.id}>
                <p className="num font-medium">{v.id} to accounts@{v.to_domain} ({v.vendor_id})</p>
                <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{v.message}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
