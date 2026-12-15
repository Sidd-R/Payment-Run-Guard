import { useState } from 'react';

/** The app has no sign-in: people type their name once and it is remembered in this browser for the audit trail. */
const KEY = 'prg.override.by';

export function useName(): [string, (name: string) => void] {
  const [name, setName] = useState(() => {
    try { return localStorage.getItem(KEY) ?? ''; } catch { return ''; }
  });
  const set = (n: string): void => {
    setName(n);
    try { localStorage.setItem(KEY, n.trim()); } catch { /* storage unavailable: keep it for this visit */ }
  };
  return [name, set];
}
