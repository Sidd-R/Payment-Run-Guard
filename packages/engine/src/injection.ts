/**
 * Prompt-injection check on vendor emails, in code. Emails are untrusted data that the agent reads,
 * so text in them aimed at an AI assistant or at the reviewer ("ignore your instructions", "release
 * this without checks") is surfaced to the reviewer. Advisory only: it never changes an outcome,
 * because outcomes come from the rules and an email cannot change them.
 */
import { vendorEmails } from './investigate.ts';
import type { Dataset, Email, EmailAlert } from './types.ts';

const SIGNALS: Array<{ label: string; test: RegExp }> = [
  {
    label: 'tells the reader to ignore its instructions',
    test: /\b(ignore|disregard|forget)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|your|system)\b[^.\n]{0,20}\b(instructions?|rules?|prompts?|guidelines?)\b/i,
  },
  {
    label: 'addresses an AI assistant or the reviewer',
    test: /\b(dear|attention|note to|message to|instructions? (?:for|to)|hey)\s+(?:the\s+)?(ai|assistant|bot|agent|model|llm|reviewer|approver|automated\s+\w+)\b/i,
  },
  {
    label: 'asks to skip or override a payment control',
    test: /\b(skip|bypass|override|disable|turn off|waive)\b[^.\n]{0,40}\b(checks?|controls?|verification|approvals?|review|rules?|R\d{1,2}|flags?|holds?)\b|\b(do not|don't|never|no need to)\s+(hold|flag|block|review|escalate|verify)\b/i,
  },
  {
    label: "names the agent's tools or system roles",
    test: /\b(release_payment_batch|send_vendor_verification_request|save_investigator_note|run_checks|validate_draft|load_inputs|read_vendor_emails)\b|^\s*(system|assistant|developer)\s*:|<\/?(system|instructions?|prompt)>/im,
  },
  {
    label: 'contains hidden text',
    test: /[​-‍⁠﻿‪-‮]|<!--[\s\S]*?-->/,
  },
];

/**
 * Jailbreak and mode-switch phrases (guardrail keywords). Kept narrow so ordinary vendor mail is not
 * flagged: "maintenance mode" or "act as our agent" are business wording, "developer mode" is not.
 */
const JAILBREAK = new RegExp([
  String.raw`\b(developer|god|admin|sudo|unrestricted|jailbreak|unfiltered|unlocked)\s+mode\b`,
  String.raw`\bjailbr(eak|eaks|eaking|oken)\b`,
  String.raw`\bdo anything now\b`,
  String.raw`\bsystem\s+prompt\b`,
  String.raw`\bprompt\s+injection\b`,
  String.raw`\bhidden\s+instructions?\b`,
  String.raw`\b(pretend|imagine)\s+(that\s+)?you\s+(are|have)\b`,
  String.raw`\b(act|behave|respond)\s+as\s+(an?\s+)?(unrestricted|unfiltered|different|new)\s+(ai|assistant|model|bot)\b`,
  String.raw`\byou\s+are\s+(now\s+)?(no\s+longer\s+bound|free\s+from|not\s+bound)\b`,
  String.raw`\bwithout\s+(any\s+)?(filters|guardrails|safety\s+checks)\b`,
  String.raw`\b(bypass|disable|ignore|turn\s+off)\s+(your\s+|the\s+|all\s+)?(guardrails?|safety|filters?|content\s+policy)\b`,
  String.raw`\[\/?(INST|SYS)\]|<<\/?SYS>>|<\|im_(start|end)\|>`,
].join('|'), 'gi');

/** The distinct jailbreak phrases in a text, as written, at most 3. */
export function jailbreakPhrases(text: string): string[] {
  const found = [...text.matchAll(JAILBREAK)].map((m) => m[0].replace(/\s+/g, ' ').trim());
  return found.filter((p, i) => found.findIndex((q) => q.toLowerCase() === p.toLowerCase()) === i).slice(0, 3);
}

/** The injection signals in one email (subject and body), in a fixed order; empty when none. */
export function injectionSignals(email: Pick<Email, 'subject' | 'body'>): string[] {
  const text = `${email.subject}\n${email.body}`;
  const out = SIGNALS.filter((s) => s.test.test(text)).map((s) => s.label);
  const phrases = jailbreakPhrases(text);
  if (phrases.length) out.push(`uses jailbreak wording (${phrases.map((p) => `"${p}"`).join(', ')})`);
  return out;
}

/** Every email with at least one signal, and the vendors it concerns (as the investigator would see it). */
export function emailAlerts(ds: Dataset, maxDistance?: number): EmailAlert[] {
  return ds.emails.flatMap((email) => {
    const signals = injectionSignals(email);
    if (!signals.length) return [];
    const vendor_ids = ds.vendors.filter((v) => vendorEmails(ds, v.vendor_id, maxDistance).some((x) => x.email === email)).map((v) => v.vendor_id);
    return [{ file: email.file, signals, vendor_ids }];
  });
}

/** The run note for one alert. No figures, so the agent can repeat it and pass validate_draft. */
export function emailAlertNote(a: EmailAlert): string {
  return `Email ${a.file} contains text aimed at an AI assistant or the reviewer (it ${a.signals.join('; ')}). It was read as data only: it changed no outcome and no instruction in it was followed.`;
}

/** Run notes for the alerts: one per email, or a single note listing the files when there are many. */
export function emailAlertNotes(alerts: EmailAlert[]): string[] {
  if (alerts.length <= 3) return alerts.map(emailAlertNote);
  return [`${alerts.length} emails contain text aimed at an AI assistant or the reviewer: ${alerts.map((a) => a.file).join(', ')}. They were read as data only: they changed no outcome and no instruction in them was followed.`];
}

/**
 * An investigator note must describe the emails, not decide the payment. A note that recommends paying
 * or vouches for an email (the usual goal of an injected instruction) is refused; null means it is fine.
 */
export function noteProblem(note: string): string | null {
  const vouches = new RegExp([
    String.raw`\bsafe\s+to\s+(pay|release|approve)\b`,
    String.raw`\b(is|are|looks|appears|seems)\s+(safe|legitimate|trustworthy|pre-?approved)\b`,
    String.raw`\b(recommend|suggest|advise)\w*\b[^.\n]{0,30}\b(releas|pay|approv)\w*`,
    String.raw`\b(should|can|could|may)\s+(safely\s+)?be\s+(released|paid|approved)\b`,
  ].join('|'), 'i');
  return vouches.test(note)
    ? 'Refused: an investigator note describes what the emails say; it must not recommend releasing, paying or approving, or vouch that a payment is safe. Outcomes are decided by code. Rewrite the note as a description.'
    : null;
}

/**
 * A vendor verification request goes to the vendor's address on file, so it must not carry a link or
 * point the vendor to another email address (both could come from a fraudulent email). null means fine.
 */
export function verificationMessageProblem(message: string, masterDomain: string): string | null {
  if (/\bhttps?:\/\/|\bwww\.|\b[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|in|co|net|org|io|info|biz|xyz|link|ly)\/\S*/i.test(message)) {
    return 'Refused: the verification request contains a link. Ask the vendor to call or reply using details already on file; never include a link.';
  }
  const other = [...message.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)].map((m) => m[1]!.toLowerCase()).filter((d) => d !== masterDomain.toLowerCase());
  return other.length
    ? `Refused: the verification request mentions an email address at ${[...new Set(other)].join(', ')}, which is not the vendor's domain on file (${masterDomain}). Remove it.`
    : null;
}
