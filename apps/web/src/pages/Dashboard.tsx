import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import type { Bucket } from '@prg/engine';
import { Figure } from '@/components/Figure';
import { ResetBankButton, useMockBank } from '@/components/MockBank';
import { CodeChip } from '@/components/Pills';
import { RiskReason, RiskTag } from '@/components/RiskTag';
import { api, type Dashboard } from '@/lib/api';
import { formatInr } from '@/lib/format';

const lines = (n: number): string => `${n} line${n === 1 ? '' : 's'}`;

function Amount({ b }: { b: Bucket }) {
  if (!b.count) return <span className="text-muted-foreground">—</span>;
  return <>{formatInr(b.amount)}<span className="block text-xs text-muted-foreground">{lines(b.count)}</span></>;
}

function Vendors({ rows }: { rows: Dashboard['vendors'] }) {
  return (
    <section aria-labelledby="vendors-title" className="min-w-0">
      <h2 id="vendors-title" className="font-semibold">Top flagged vendors</h2>
      <p className="mt-0.5 text-xs text-muted-foreground">Sorted by risk: points per flagged line (25 for bank or email fraud signs and blocked vendors, 10 for duplicate invoices and bad GSTINs, 5 for reviews; running a batch again adds nothing), halved every 90 days. 25 or more is medium, 50 or more is high. Advisory only.</p>
      <div className="mt-2 overflow-x-auto rounded-xl border bg-card">
        {rows.length === 0 ? <p className="p-5 text-sm text-muted-foreground">No vendor has been flagged.</p> : (
          <table className="w-full text-sm">
            <thead className="border-b text-left text-muted-foreground">
              <tr><th className="px-4 py-2.5 font-medium">Vendor</th><th className="px-4 py-2.5 font-medium">Risk</th><th className="px-4 py-2.5 text-right font-medium">Lines</th><th className="px-4 py-2.5 text-right font-medium">Amount</th></tr>
            </thead>
            <tbody>
              {rows.map((v) => (
                <tr key={v.vendor_id} className="border-b align-top last:border-0">
                  <td className="px-4 py-3">
                    <span className="font-medium">{v.name}</span> <span className="num text-xs text-muted-foreground">{v.vendor_id}</span>
                    <span className="mt-1.5 flex flex-wrap gap-1">{v.codes.map((c) => <CodeChip key={c} code={c} />)}</span>
                  </td>
                  <td className="px-4 py-3">{v.risk ? <><RiskTag r={v.risk} /><RiskReason r={v.risk} /></> : <span className="text-muted-foreground">—</span>}</td>
                  <td className="num px-4 py-3 text-right">{v.lines}</td>
                  <td className="num px-4 py-3 text-right font-medium whitespace-nowrap">{formatInr(v.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

function Rules({ rows }: { rows: Dashboard['rules'] }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <section aria-labelledby="rules-title" className="min-w-0">
      <h2 id="rules-title" className="font-semibold">Most common rules</h2>
      <div className="mt-2 rounded-xl border bg-card p-5">
        {rows.length === 0 ? <p className="text-sm text-muted-foreground">No rule has matched.</p> : (
          <ul className="space-y-3 text-sm">
            {rows.map((r) => (
              <li key={r.code} title={`${r.code} ${r.label}: ${r.code === 'C1' ? `${r.count} batch${r.count === 1 ? '' : 'es'}` : lines(r.count)}`}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0"><CodeChip code={r.code} /> <span className="ml-1">{r.label}</span></span>
                  <span className="num font-medium">{r.count}</span>
                </div>
                <div className="mt-1.5 h-2" aria-hidden><div className="h-full rounded-r bg-primary" style={{ width: `${(r.count / max) * 100}%` }} /></div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Payment lines matched per rule. C1 counts batches.</p>
    </section>
  );
}

function Batches({ rows }: { rows: Dashboard['batches'] }) {
  return (
    <section aria-labelledby="batches-title">
      <h2 id="batches-title" className="font-semibold">Batches</h2>
      <div className="mt-2 overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-sm">
          <thead className="border-b text-left text-muted-foreground">
            <tr>{['Batch', 'Runs', 'Released', 'Held', 'Review', 'Not released yet', 'Unusual'].map((h, i) => <th key={h} className={`px-4 py-2.5 font-medium whitespace-nowrap ${i ? 'text-right' : ''}`}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((b) => (
              <tr key={b.batch_id} className="border-b align-top last:border-0">
                <td className="px-4 py-3 whitespace-nowrap">
                  <Link to={`/runs/${b.latest_run_id}`} className="rounded font-medium text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">{b.batch_id}</Link>
                  <span className="num block text-xs text-muted-foreground">Pays on {b.payment_date}{b.stopped && ' · stopped (C1)'}</span>
                </td>
                <td className="num px-4 py-3 text-right">{b.runs}</td>
                <td className="num px-4 py-3 text-right"><Amount b={b.released} /></td>
                <td className="num px-4 py-3 text-right"><Amount b={b.held} /></td>
                <td className="num px-4 py-3 text-right"><Amount b={b.review} /></td>
                <td className="num px-4 py-3 text-right"><Amount b={b.awaiting} /></td>
                <td className="num px-4 py-3 text-right">{b.unusual || <span className="text-muted-foreground">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function DashboardPage() {
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState('');
  const bank = useMockBank();
  useEffect(() => {
    const load = () => api.dashboard().then((d) => { setData(d); setError(''); }).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    void load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);

  return (
    <main className="mx-auto max-w-[1100px] space-y-6 px-6 py-10">
      <div>
        <h1 className="text-lg font-semibold tracking-tight">Dashboard</h1>
        <p className="mt-1 max-w-[70ch] text-sm text-muted-foreground">Totals across all runs. Each batch is counted once, using its latest run, so running a batch again does not add to the totals.</p>
      </div>
      {error && <p role="alert" className="text-sm text-hold">{error}</p>}
      {!data && !error && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Loading dashboard</p>}
      {data && data.batches.length === 0 && <div className="rounded-xl border border-dashed bg-card p-10 text-center text-sm text-muted-foreground">No results yet. Start a run and its totals appear here.</div>}
      {data && data.batches.length > 0 && (
        <>
          <section aria-label="Totals" className="rounded-xl border bg-card p-5">
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
              <Figure tone="hold" value={formatInr(data.totals.held.amount)} label={`Held ${lines(data.totals.held.count)} · protected`} />
              <Figure tone="review" value={formatInr(data.totals.review.amount)} label={`Review ${lines(data.totals.review.count)}`} />
              <Figure tone="release" value={formatInr(data.totals.released.amount)} label={`Released ${lines(data.totals.released.count)}`} />
            </div>
            <p className="num mt-4 border-t pt-3 text-sm text-muted-foreground">
              {data.batches.length} batch{data.batches.length === 1 ? '' : 'es'} from {data.runs} run{data.runs === 1 ? '' : 's'}
              {data.stopped > 0 && ` · ${data.stopped} stopped by the control total`}
              {data.totals.awaiting.count > 0 && ` · ${formatInr(data.totals.awaiting.amount)} clean but not released yet`}
            </p>
          </section>
          <div className="grid gap-6 lg:grid-cols-2">
            <Vendors rows={data.vendors} />
            <Rules rows={data.rules} />
          </div>
          <Batches rows={data.batches} />
        </>
      )}
      <section aria-labelledby="bank-title" className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-card p-5">
        <div>
          <h2 id="bank-title" className="font-semibold">Mock bank</h2>
          <p className="mt-1 max-w-[70ch] text-sm text-muted-foreground">{bank.count === 0 ? 'No payments on record, so nothing is blocked as a repeat.' : `${bank.count} payment${bank.count === 1 ? '' : 's'} on record. The same vendor and invoice cannot be paid again (R10). Reset to run a demo batch again; the totals above stay.`}</p>
          {bank.error && <p role="alert" className="mt-1 text-sm text-hold">{bank.error}</p>}
        </div>
        {bank.count > 0 && <ResetBankButton onReset={bank.reset} />}
      </section>
    </main>
  );
}
