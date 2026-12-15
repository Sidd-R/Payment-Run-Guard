import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';

/** Payments the mock bank will refuse to repeat, plus the reset. */
export function useMockBank() {
  const [count, setCount] = useState(0);
  const [error, setError] = useState('');
  const refresh = useCallback(() => { api.bank().then((b) => setCount(b.live_payments)).catch(() => undefined); }, []);
  useEffect(refresh, [refresh]);
  const reset = async () => {
    setError('');
    try { await api.resetBank(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    refresh();
  };
  return { count, error, reset };
}

/** Two-step reset button: the second click confirms. */
export function ResetBankButton({ onReset }: { onReset: () => Promise<void> }) {
  const [step, setStep] = useState<'idle' | 'confirm' | 'busy'>('idle');
  if (step === 'idle') return <Button type="button" variant="outline" size="sm" onClick={() => setStep('confirm')}>Reset mock bank</Button>;
  return (
    <span className="flex gap-2">
      <Button type="button" size="sm" disabled={step === 'busy'} onClick={() => { setStep('busy'); void onReset().finally(() => setStep('idle')); }}>{step === 'busy' ? 'Resetting…' : 'Confirm reset'}</Button>
      <Button type="button" variant="ghost" size="sm" disabled={step === 'busy'} onClick={() => setStep('idle')}>Keep</Button>
    </span>
  );
}
