import { useState } from 'react';
import { Bot, ChevronRight, CircleAlert, CircleCheck, CircleHelp, Info, Users, Wrench } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import type { Row } from '@/lib/timeline';
import { formatDuration } from '@/lib/format';
import { cn } from '@/lib/utils';

const dur = (a: string, b?: string): string => (b ? formatDuration(Date.parse(b) - Date.parse(a)) : '');

function Narration({ text }: { text: string }) {
  const long = text.length > 160;
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex gap-2.5 py-1.5">
      <Bot className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 text-sm text-muted-foreground">
        <p className={cn('whitespace-pre-wrap', !open && long && 'line-clamp-2')}>{text}</p>
        {long && <CollapsibleTrigger className="mt-0.5 text-xs text-primary hover:underline">{open ? 'Show less' : 'Show more'}</CollapsibleTrigger>}
        <CollapsibleContent />
      </div>
    </Collapsible>
  );
}

function Tool({ row }: { row: Extract<Row, { kind: 'tool' }> }) {
  return (
    <div className="flex gap-2.5 py-1.5">
      <Wrench className={cn('mt-0.5 size-4 shrink-0', row.error ? 'text-hold' : row.result ? 'text-release' : 'text-muted-foreground')} aria-hidden />
      <div className="min-w-0 flex-1 text-sm">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{row.name}</span>
          {row.args && <span className="truncate text-xs text-muted-foreground">{row.args}</span>}
          {row.endTs && <span className="num ml-auto text-xs text-muted-foreground">{dur(row.ts, row.endTs)}</span>}
        </p>
        {row.approval && (
          <p className={cn('text-xs font-medium', row.approval === 'pending' ? 'text-review' : row.approval === 'approved' ? 'text-release' : 'text-hold')}>
            {row.approval === 'pending' ? 'Paused in TrueForge for your approval' : row.approval === 'approved' ? 'Approved by you' : 'Rejected by you'}
          </p>
        )}
        {row.result && <p className={cn('num text-xs', row.error ? 'text-hold' : 'text-muted-foreground')}>{row.result}</p>}
        {!row.result && !row.approval && <p className="text-xs text-muted-foreground">Running…</p>}
      </div>
    </div>
  );
}

function Subagent({ row }: { row: Extract<Row, { kind: 'subagent' }> }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="py-1.5">
      <CollapsibleTrigger className="flex w-full items-start gap-2.5 rounded text-left text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
        <Users className={cn('mt-0.5 size-4 shrink-0', row.endTs ? 'text-release' : 'text-primary')} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="font-medium">{row.name}</span>
            <span className="num ml-auto text-xs text-muted-foreground">{row.endTs ? dur(row.ts, row.endTs) : 'working…'}</span>
            <ChevronRight className={cn('size-3.5 self-center text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden />
          </span>
          {row.output && <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{row.output}</span>}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1 ml-[7px] border-l pl-4">
        {row.rows.map((r) => <TimelineRow key={r.key} row={r} />)}
      </CollapsibleContent>
    </Collapsible>
  );
}

function Question({ row, onAnswer }: { row: Extract<Row, { kind: 'question' }>; onAnswer?: (callId: string, answer: string, thread: string) => Promise<void> }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async (a: string) => { if (!onAnswer || !a.trim()) return; setBusy(true); await onAnswer(row.callId, a, row.thread).finally(() => setBusy(false)); };
  return (
    <div className="my-2 rounded-lg border border-review/30 bg-review-bg p-3">
      <p className="flex gap-2 text-sm font-medium"><CircleHelp className="mt-0.5 size-4 shrink-0 text-review" aria-hidden />{row.question}</p>
      {row.answer ? (
        <p className="mt-2 pl-6 text-sm">You answered: <span className="font-medium">{row.answer}</span></p>
      ) : onAnswer ? (
        <div className="mt-3 space-y-2 pl-6">
          <div className="flex flex-wrap gap-2">
            {row.options.map((o) => <Button key={o} size="sm" variant="outline" disabled={busy} onClick={() => void send(o)}>{o}</Button>)}
          </div>
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Or type an answer" aria-label="Your answer" className="h-8 flex-1 rounded-md border bg-card px-2 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" />
            <Button size="sm" type="submit" disabled={busy || !text.trim()}>Send answer</Button>
          </form>
        </div>
      ) : (
        <p className="mt-2 pl-6 text-sm text-muted-foreground">Not answered.</p>
      )}
    </div>
  );
}

export function TimelineRow({ row, onAnswer }: { row: Row; onAnswer?: (callId: string, answer: string, thread: string) => Promise<void> }) {
  switch (row.kind) {
    case 'narration': return <Narration text={row.text} />;
    case 'tool': return <Tool row={row} />;
    case 'subagent': return <Subagent row={row} />;
    case 'question': return <Question row={row} onAnswer={onAnswer} />;
    case 'system': {
      const Icon = row.tone === 'error' ? CircleAlert : row.tone === 'warn' ? CircleAlert : row.text === 'Run finished.' ? CircleCheck : Info;
      return <p className={cn('flex gap-2.5 py-1.5 text-sm', row.tone === 'error' ? 'text-hold' : row.tone === 'warn' ? 'text-review' : 'text-muted-foreground')}><Icon className="mt-0.5 size-4 shrink-0" aria-hidden />{row.text}</p>;
    }
  }
}
