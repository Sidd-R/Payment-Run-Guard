import { useEffect, useState } from 'react';
import { Loader2, Lock } from 'lucide-react';
import { settingsChanges, type RuleCode, type RuleSettings } from '@prg/engine';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { api, type PayingAccount, type Settings } from '@/lib/api';
import { useName } from '@/lib/name';
import { formatTime } from '@/lib/format';
import { cn } from '@/lib/utils';

const RULES: RuleCode[] = ['C1', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9', 'R10'];
const C1_LABEL = 'Batch total must match the control total';
const inputClass = 'h-8 rounded-md border border-input bg-card px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50';

/** A reason and a name, then Save: every settings change is logged with both. */
function SaveRow({ id, changes, onSave }: { id: string; changes: string[]; onSave: (reason: string, by: string) => Promise<void> }) {
  const [reason, setReason] = useState('');
  const [by, setBy] = useName();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (): Promise<void> => {
    setBusy(true);
    setError('');
    try { await onSave(reason.trim(), by.trim()); setReason(''); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  if (!changes.length) return null;
  return (
    <div className="mt-4 space-y-2 rounded-lg border border-review/40 bg-review-bg/40 p-3">
      <p className="text-sm font-medium">Changes to save</p>
      <ul className="num list-disc pl-5 text-sm">{changes.map((c) => <li key={c}>{c}</li>)}</ul>
      <label htmlFor={`${id}-why`} className="block text-xs font-medium">Why? Kept in the change log and shown to auditors.</label>
      <Textarea id={`${id}-why`} rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Vendors bill weekly, so a 7-day window misses repeats" />
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${id}-by`} className="sr-only">Your name</label>
        <input id={`${id}-by`} value={by} maxLength={80} onChange={(e) => setBy(e.target.value)} placeholder="Your name" className={cn(inputClass, 'w-44')} />
        <Button size="sm" disabled={busy || reason.trim().length < 10 || !by.trim()} onClick={() => void save()}>{busy ? 'Saving…' : 'Save changes'}</Button>
      </div>
      {error && <p role="alert" className="text-xs text-hold">{error}</p>}
    </div>
  );
}

function RulesCard({ s, onSaved }: { s: Settings; onSaved: (s: Settings) => void }) {
  const [draft, setDraft] = useState<RuleSettings>(s.rules);
  useEffect(() => setDraft(s.rules), [s.rules]);
  const changes = settingsChanges(s.rules, draft);
  const on = (code: RuleCode): boolean => !draft.off.includes(code);
  const toggle = (code: RuleCode): void => setDraft({ ...draft, off: on(code) ? [...draft.off, code] : draft.off.filter((c) => c !== code) });
  const score = s.fields.find((f) => f.rule === 'score');

  return (
    <section aria-labelledby="rules-title" className="rounded-xl border bg-card p-5">
      <h2 id="rules-title" className="font-semibold">Rules</h2>
      <p className="mt-1 max-w-[80ch] text-sm text-muted-foreground">Changes apply to runs started after you save; each run's report shows the settings it used. Duplicate, bank-detail and vendor-status controls are always on.</p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b text-left text-muted-foreground">
            <tr><th className="px-2 py-2 font-medium">Rule</th><th className="px-2 py-2 font-medium">Setting</th><th className="px-2 py-2 text-right font-medium">On</th></tr>
          </thead>
          <tbody>
            {RULES.map((code) => {
              const fields = s.fields.filter((f) => f.rule === code);
              const optional = s.optional.includes(code);
              return (
                <tr key={code} className={cn('border-b align-top last:border-0', !on(code) && 'text-muted-foreground')}>
                  <td className="px-2 py-2.5"><span className="font-medium">{code}</span> {code === 'C1' ? C1_LABEL : s.labels[code]}</td>
                  <td className="px-2 py-2.5">
                    {fields.length === 0 && <span className="text-muted-foreground">—</span>}
                    <div className="flex flex-col gap-1.5">
                      {fields.map((f) => (
                        <label key={f.key} className="flex flex-wrap items-center gap-2">
                          <span>{f.label}</span>
                          <input type="number" min={f.min} max={f.max} step={f.step} value={draft[f.key]} disabled={!on(code)}
                            onChange={(e) => setDraft({ ...draft, [f.key]: Number(e.target.value) })} className={cn(inputClass, 'num w-20')} />
                          <span className="text-muted-foreground">{f.unit}{draft[f.key] !== s.defaults[f.key] && ` · default ${s.defaults[f.key]}`}</span>
                        </label>
                      ))}
                    </div>
                  </td>
                  <td className="px-2 py-2.5 text-right">
                    {optional ? (
                      <label className="inline-flex items-center gap-2">
                        <span className="sr-only">{code} on</span>
                        <input type="checkbox" className="size-4 accent-primary" checked={on(code)} onChange={() => toggle(code)} />
                      </label>
                    ) : <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Lock className="size-3" aria-hidden />Always on</span>}
                  </td>
                </tr>
              );
            })}
            {score && (
              <tr className="align-top">
                <td className="px-2 py-2.5"><span className="font-medium">Pattern score</span> <span className="text-muted-foreground">(advisory, never holds a line)</span></td>
                <td className="px-2 py-2.5">
                  <label className="flex flex-wrap items-center gap-2">
                    <span>{score.label}</span>
                    <input type="number" min={score.min} max={score.max} step={score.step} value={draft[score.key]} onChange={(e) => setDraft({ ...draft, [score.key]: Number(e.target.value) })} className={cn(inputClass, 'num w-20')} />
                    <span className="text-muted-foreground">{score.unit}{draft[score.key] !== s.defaults[score.key] && ` · default ${s.defaults[score.key]}`}</span>
                  </label>
                </td>
                <td />
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <SaveRow id="rules" changes={changes} onSave={async (reason, by) => onSaved(await api.saveRules(draft, reason, by))} />
    </section>
  );
}

function AccountCard({ s, onSaved }: { s: Settings; onSaved: (s: Settings) => void }) {
  const [draft, setDraft] = useState<PayingAccount>(s.paying_account);
  useEffect(() => setDraft(s.paying_account), [s.paying_account]);
  const was = s.paying_account;
  const changes = [
    ...(draft.name.trim() !== was.name ? [`Account name: ${was.name} → ${draft.name.trim()}`] : []),
    ...(draft.account.trim() !== was.account ? [`Account number: ••••${was.account.slice(-4)} → ••••${draft.account.trim().slice(-4)}`] : []),
    ...(draft.ifsc.trim().toUpperCase() !== was.ifsc ? [`IFSC: ${was.ifsc} → ${draft.ifsc.trim().toUpperCase()}`] : []),
  ];
  const field = (key: keyof PayingAccount, label: string, cls: string) => (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-xs font-medium">{label}</span>
      <input value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} className={cn(inputClass, cls)} />
    </label>
  );
  return (
    <section aria-labelledby="account-title" className="rounded-xl border bg-card p-5">
      <h2 id="account-title" className="font-semibold">Paying account</h2>
      <p className="mt-1 max-w-[80ch] text-sm text-muted-foreground">The account the bank file debits. It goes in the header of every bank file generated after you save.</p>
      <div className="mt-3 flex flex-wrap gap-3">
        {field('name', 'Account name', 'w-64')}
        {field('account', 'Account number', 'num w-48')}
        {field('ifsc', 'IFSC', 'num w-36 uppercase')}
      </div>
      <SaveRow id="account" changes={changes} onSave={async (reason, by) => onSaved(await api.savePayingAccount({ name: draft.name.trim(), account: draft.account.trim(), ifsc: draft.ifsc.trim().toUpperCase() }, reason, by))} />
    </section>
  );
}

export function SettingsPage() {
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api.settings().then(setS).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e))); }, []);

  if (error) return <main className="mx-auto max-w-3xl px-6 py-16 text-hold">{error}</main>;
  if (!s) return <main className="mx-auto flex max-w-3xl items-center gap-2 px-6 py-16 text-muted-foreground"><Loader2 className="animate-spin" />Loading settings</main>;

  return (
    <main className="mx-auto max-w-[1100px] space-y-6 px-6 py-6">
      <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
      <RulesCard s={s} onSaved={setS} />
      <AccountCard s={s} onSaved={setS} />
      <section aria-labelledby="log-title" className="rounded-xl border bg-card p-5">
        <h2 id="log-title" className="font-semibold">Change log</h2>
        {s.log.length === 0 ? <p className="mt-1 text-sm text-muted-foreground">No changes yet: every run so far used the defaults.</p> : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b text-left text-muted-foreground"><tr>{['When', 'Who', 'What changed', 'Why'].map((h) => <th key={h} className="px-2 py-2 font-medium">{h}</th>)}</tr></thead>
              <tbody>
                {s.log.map((l) => (
                  <tr key={l.seq} className="border-b align-top last:border-0">
                    <td className="num px-2 py-2 whitespace-nowrap">{formatTime(l.created_at)}</td>
                    <td className="px-2 py-2">{l.by_name}</td>
                    <td className="num px-2 py-2">{l.changes.map((c) => <span key={c} className="block">{c}</span>)}</td>
                    <td className="px-2 py-2 whitespace-pre-wrap">{l.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
