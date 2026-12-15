import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, FileUp, Loader2, X } from 'lucide-react';
import { HEADERS, parseCsv } from '@prg/engine';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api, ApiError, type Issue, type RunListItem } from '@/lib/api';
import { STANDARD_INSTRUCTION, formatCost, formatDuration, formatInr, formatTime } from '@/lib/format';
import { PracticeTag, StatusPill } from '@/components/Pills';
import { cn } from '@/lib/utils';

const STANDARD = STANDARD_INSTRUCTION;

type SlotKey = 'payment_batch' | 'batch_control' | 'vendor_master' | 'payment_history';
interface SlotDef { key: SlotKey; file: string; description: string; accept: string }
const SLOTS: SlotDef[] = [
  { key: 'payment_batch', file: 'payment_batch.csv', description: 'The lines to pay this run (up to 200).', accept: '.csv' },
  { key: 'batch_control', file: 'batch_control.json', description: 'Batch id, payment date and control total in INR.', accept: '.json' },
  { key: 'vendor_master', file: 'vendor_master.csv', description: 'GSTIN, email domain, bank details and status per vendor.', accept: '.csv' },
  { key: 'payment_history', file: 'payment_history.csv', description: 'Past payments with UTRs (up to 2,000 rows).', accept: '.csv' },
];
const HEADER_OF: Record<string, readonly string[]> = { payment_batch: HEADERS.batch, vendor_master: HEADERS.vendors, payment_history: HEADERS.history };

interface Loaded { name: string; text: string; error?: string }

/** Client-side check: CSV headers and the control JSON keys. The server re-validates every row. */
function checkSlot(key: SlotKey, text: string): string | undefined {
  if (key === 'batch_control') {
    try {
      const o = JSON.parse(text) as Record<string, unknown>;
      const missing = ['batch_id', 'payment_date', 'control_total', 'currency'].filter((k) => !(k in o));
      return missing.length ? `Missing ${missing.join(', ')}` : o.currency !== 'INR' ? 'currency must be "INR"' : undefined;
    } catch { return 'Not valid JSON'; }
  }
  const head = parseCsv(text)[0]?.cells.map((c) => c.trim()) ?? [];
  const want = HEADER_OF[key] ?? [];
  const missing = want.filter((h) => !head.includes(h));
  const extra = head.filter((h) => !want.includes(h));
  if (missing.length || extra.length) return [missing.length && `Missing column ${missing.join(', ')}`, extra.length && `unexpected ${extra.join(', ')}`].filter(Boolean).join('; ');
  return parseCsv(text).length < 2 ? 'Has a header but no rows' : undefined;
}

function DropSlot({ def, value, onFile }: { def: SlotDef; value?: Loaded; onFile: (f: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const state = !value ? 'empty' : value.error ? 'error' : 'ok';
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) onFile(f); }}
      className={cn('rounded-lg border border-dashed bg-card p-4 transition-colors', over && 'border-primary bg-accent', state === 'ok' && 'border-solid border-release/40', state === 'error' && 'border-solid border-hold/50 bg-hold-bg')}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">{def.file}</p>
          <p className="mt-0.5 text-sm text-muted-foreground">{def.description}</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => input.current?.click()}>
          <FileUp /> {value ? 'Replace' : 'Choose'}
        </Button>
      </div>
      {value && (
        <p className={cn('mt-3 flex items-center gap-1.5 text-sm', value.error ? 'text-hold' : 'text-release')}>
          {value.error ? <X className="size-4" /> : <Check className="size-4" />}
          <span className="truncate">{value.error ? `${value.name}: ${value.error}` : value.name}</span>
        </p>
      )}
      <input ref={input} type="file" accept={def.accept} className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ''; }} />
    </div>
  );
}

function NewRun() {
  const nav = useNavigate();
  const [slots, setSlots] = useState<Partial<Record<SlotKey, Loaded>>>({});
  const [emails, setEmails] = useState<Array<{ name: string; blob: Blob }>>([]);
  const [instruction, setInstruction] = useState(STANDARD);
  const [inputName, setInputName] = useState('upload');
  const [samples, setSamples] = useState<Array<{ name: string; description: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [error, setError] = useState('');
  const emailInput = useRef<HTMLInputElement>(null);
  const [practice, setPractice] = useState(false);
  const sample = inputName.startsWith('sample:');

  useEffect(() => { api.samples().then((s) => setSamples(s.samples)).catch(() => undefined); }, []);

  const setSlot = async (def: SlotDef, f: File) => {
    const text = await f.text();
    setSlots((s) => ({ ...s, [def.key]: { name: f.name, text, error: checkSlot(def.key, text) } }));
    setInputName('upload');
  };

  const loadSample = async (name: string) => {
    const { files } = await api.sampleFiles(name);
    const next: Partial<Record<SlotKey, Loaded>> = {};
    for (const def of SLOTS) {
      const text = files[def.file];
      if (text !== undefined) next[def.key] = { name: def.file, text, error: checkSlot(def.key, text) };
    }
    setSlots(next);
    setEmails(Object.entries(files).filter(([k]) => k.startsWith('emails/')).map(([k, v]) => ({ name: k.slice(7), blob: new Blob([v], { type: 'text/plain' }) })));
    setInputName(`sample: ${name}`);
    setIssues([]);
    setError('');
  };

  const ready = SLOTS.every((d) => slots[d.key] && !slots[d.key]?.error);

  const start = async () => {
    setBusy(true); setIssues([]); setError('');
    const form = new FormData();
    for (const def of SLOTS) form.append(def.key, new Blob([slots[def.key]!.text]), def.file);
    for (const e of emails) form.append('emails', e.blob, e.name);
    form.append('instruction', instruction);
    form.append('input_name', inputName);
    form.append('practice', String(sample || practice));
    try {
      const { id } = await api.startRun(form);
      nav(`/runs/${id}`);
    } catch (err) {
      if (err instanceof ApiError && err.issues.length) setIssues(err.issues);
      else setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="new-run" className="rounded-xl border bg-card p-6 shadow-sm">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 id="new-run" className="text-lg font-semibold tracking-tight">New payment run review</h2>
          <p className="mt-1 max-w-[62ch] text-sm text-muted-foreground">Upload this week's batch and its reference files. The agent holds anything unsafe and asks before releasing the clean lines.</p>
        </div>
        <Select onValueChange={(v) => void loadSample(v)}>
          <SelectTrigger className="w-56" aria-label="Load sample"><SelectValue placeholder="Load sample" /></SelectTrigger>
          <SelectContent>
            {samples.map((s) => <SelectItem key={s.name} value={s.name}>{s.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      <div className="mt-6 grid gap-3 md:grid-cols-2">
        {SLOTS.map((def) => <DropSlot key={def.key} def={def} value={slots[def.key]} onFile={(f) => void setSlot(def, f)} />)}
      </div>

      <div className="mt-3 rounded-lg border border-dashed bg-card p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-medium">emails/*.txt or emails.zip <span className="font-normal text-muted-foreground">(optional)</span></p>
            <p className="mt-0.5 text-sm text-muted-foreground">Vendor emails: From, To, Date and Subject lines, a blank line, then the body. Up to 50.</p>
          </div>
          <div className="flex gap-2">
            {emails.length > 0 && <Button variant="ghost" size="sm" onClick={() => setEmails([])}>Clear</Button>}
            <Button variant="outline" size="sm" onClick={() => emailInput.current?.click()}><FileUp /> Choose</Button>
          </div>
        </div>
        {emails.length > 0 && <p className="mt-3 text-sm text-release">{emails.length} file{emails.length > 1 ? 's' : ''}: {emails.map((e) => e.name).join(', ')}</p>}
        <input ref={emailInput} type="file" multiple accept=".txt,.zip" className="sr-only" onChange={(e) => { setEmails([...(e.target.files ?? [])].map((f) => ({ name: f.name, blob: f }))); e.target.value = ''; }} />
      </div>

      <label htmlFor="instruction" className="mt-6 block text-sm font-medium">Instruction</label>
      <Textarea id="instruction" value={instruction} onChange={(e) => setInstruction(e.target.value)} rows={2} className="mt-1.5 bg-card" />
      {instruction !== STANDARD && <p className="mt-1 text-xs text-review">Edited from the standard instruction. <button className="underline" onClick={() => setInstruction(STANDARD)}>Restore it</button></p>}

      <label className="mt-4 flex items-start gap-2.5 text-sm">
        <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={sample || practice} disabled={sample} onChange={(e) => setPractice(e.target.checked)} />
        <span>
          <span className="font-medium">Practice run</span>
          <span className="block text-muted-foreground">{sample
            ? 'Samples always run as practice: payments are pretend, so you can run a sample as often as you like.'
            : 'Payments are pretend: they never block a later run, and earlier payments never block this one. Leave it off for a real batch, so the same invoice can never be paid twice (R10).'}</span>
        </span>
      </label>

      {issues.length > 0 && (
        <div role="alert" className="mt-4 rounded-lg border border-hold/30 bg-hold-bg p-4 text-sm">
          <p className="font-medium text-hold">The files were rejected before any checks ran. Fix these rows and try again:</p>
          <ul className="mt-2 space-y-1">
            {issues.slice(0, 20).map((i, n) => <li key={n}><span className="font-medium">{i.file}{i.row !== undefined && ` row ${i.row}`}{i.column && ` ${i.column}`}</span>: {i.message}</li>)}
          </ul>
        </div>
      )}
      {error && <p role="alert" className="mt-4 text-sm text-hold">{error}</p>}

      <div className="mt-6 flex items-center gap-3">
        <Button size="lg" disabled={!ready || busy} onClick={() => void start()}>
          {busy && <Loader2 className="animate-spin" />} Start run
        </Button>
        {!ready && <p className="text-sm text-muted-foreground">Add the four required files to start.</p>}
      </div>
    </section>
  );
}

function headline(r: RunListItem): string {
  const h = r.headline;
  if (!h) return r.status === 'failed' ? (r.error ?? 'Failed').slice(0, 60) : '—';
  if (h.stop) return `Stopped: control total off by ${formatInr(Math.abs(h.stop.difference))}`;
  return `Release ${h.release.count} · Held ${h.hold.count} (${formatInr(h.hold.amount)}) · Review ${h.review.count}`;
}

function PastRuns() {
  const nav = useNavigate();
  const [runs, setRuns] = useState<RunListItem[] | null>(null);
  useEffect(() => {
    const load = () => api.runs().then((r) => setRuns(r.runs)).catch(() => setRuns([]));
    void load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);
  return (
    <section aria-labelledby="past-runs" className="mt-10">
      <h2 id="past-runs" className="text-lg font-semibold tracking-tight">Past runs</h2>
      {runs && runs.length === 0 && <p className="mt-3 text-sm text-muted-foreground">No runs yet. Load a sample above and start one.</p>}
      {runs && runs.length > 0 && (
        <div className="mt-3 overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-sm">
            <thead className="border-b text-left text-muted-foreground">
              <tr>{['Started', 'Input', 'Status', 'Result', 'Cost', 'Duration'].map((h) => <th key={h} className="px-4 py-2.5 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id} tabIndex={0} onClick={() => nav(`/runs/${r.id}`)} onKeyDown={(e) => e.key === 'Enter' && nav(`/runs/${r.id}`)}
                  className="cursor-pointer border-b last:border-0 hover:bg-muted/60 focus-visible:bg-muted focus-visible:outline-none">
                  <td className="num px-4 py-3 whitespace-nowrap">{formatTime(r.created_at)}</td>
                  <td className="px-4 py-3">{r.input_name}{r.practice ? <PracticeTag className="ml-2" /> : null}</td>
                  <td className="px-4 py-3"><StatusPill status={r.status} /></td>
                  <td className="num px-4 py-3">{headline(r)}</td>
                  <td className="num px-4 py-3">{formatCost(r.cost_usd)}</td>
                  <td className="num px-4 py-3">{r.finished_at ? formatDuration(Date.parse(r.finished_at) - Date.parse(r.created_at)) : '…'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function Home() {
  return (
    <main className="mx-auto max-w-[1100px] px-6 py-10">
      <NewRun />
      <PastRuns />
    </main>
  );
}
