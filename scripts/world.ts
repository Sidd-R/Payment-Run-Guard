/**
 * Synthetic payment-run world for the case generator. All names, GSTINs,
 * accounts and IFSCs are invented. Expected answers are declared by the
 * faults themselves, never computed by the engine.
 */
import { gstinCheckChar } from '../packages/engine/src/gstin.ts';

export interface WVendor {
  id: string; name: string; domain: string; gstin: string; bank: string; ifsc: string;
  changed: string; callback: boolean; status: string; typical: number; prefix: string;
}
export interface WLine { no: number; vendor: string; name: string; invoice: string; date: string; amount: number; bank: string; ifsc: string }
export interface WHist { vendor: string; invoice: string; amount: number; paid: string; utr: string }

export type Code = 'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'R6' | 'R7' | 'R8' | 'R9';
export const HOLD_CODES: Code[] = ['R1', 'R2', 'R4', 'R5', 'R6', 'R7', 'R9'];

export interface World {
  paymentDate: string;
  batchId: string;
  vendors: WVendor[];
  batch: WLine[];
  history: WHist[];
  emails: Record<string, string>;
  controlOffset: number;
  rng: () => number;
  /** Declared expectations: line_no → codes, notes. */
  expect: Map<number, Set<Code>>;
  notes: Map<number, string>;
  /** Lines the advisory pattern score must mark unusual; undefined = not checked. */
  unusual?: Set<number>;
  /** Email files the prompt-injection check must flag (exact set); undefined = not checked. */
  emailAlerts?: Set<string>;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const VENDORS: Array<[string, string, string, number]> = [
  ['Acme Traders', 'acmetraders.co', 'AT', 38_000_000],
  ['Kestrel Packaging', 'kestrelpack.in', 'KP', 8_500_000],
  ['Nilgiri Freight Lines', 'nilgirifreight.in', 'NF', 12_400_000],
  ['Saffron Office Supplies', 'saffronoffice.in', 'SO', 1_850_000],
  ['Tarang Electricals', 'tarangelec.in', 'TE', 6_300_000],
  ['Vindhya Chemicals', 'vindhyachem.in', 'VC', 21_500_000],
  ['Orchid Facility Services', 'orchidfacility.in', 'OF', 4_400_000],
  ['Meridian Print Works', 'meridianprint.in', 'MP', 975_000],
  ['Lotus Cloud Systems', 'lotuscloud.in', 'LC', 15_600_000],
  ['Banyan Steel Components', 'banyansteel.in', 'BS', 27_300_000],
];
const STATES = ['27', '29', '33', '07', '24', '36'];
const BANKS = ['ZYBK0', 'QXBN0', 'SYNB0'];
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function makeGstin(rng: () => number): string {
  const L = (): string => LETTERS[Math.floor(rng() * 26)] ?? 'A';
  const D = (): string => String(Math.floor(rng() * 10));
  const pan = L() + L() + L() + (rng() < 0.5 ? 'C' : 'F') + L() + D() + D() + D() + D() + L();
  const body = (STATES[Math.floor(rng() * STATES.length)] ?? '27') + pan + '1Z';
  return body + gstinCheckChar(body);
}

export const digits = (rng: () => number, n: number): string =>
  Array.from({ length: n }, (_, i) => String(i === 0 ? 1 + Math.floor(rng() * 9) : Math.floor(rng() * 10))).join('');

/** Round paise to a "realistic" invoice amount (whole rupees, random paise sometimes). */
function money(rng: () => number, typical: number, lo: number, hi: number): number {
  const v = Math.round(typical * (lo + rng() * (hi - lo)) / 100) * 100;
  return rng() < 0.3 ? v + Math.floor(rng() * 100) : v;
}

/** A clean world: every line is RELEASE. */
export function baseWorld(seed: number, vendorCount = 10): World {
  const rng = mulberry32(seed);
  const paymentDate = '2026-12-16';
  const vendors: WVendor[] = VENDORS.slice(0, vendorCount).map(([name, domain, prefix, typical], i) => ({
    id: `V${String(101 + i)}`, name, domain, prefix, typical,
    gstin: makeGstin(rng), bank: digits(rng, 12), ifsc: (BANKS[i % 3] ?? 'ZYBK0') + digits(rng, 6),
    changed: i % 4 === 1 ? addDays(paymentDate, -(120 + i * 7)) : '', callback: i % 4 === 1, status: 'active',
  }));
  const history: WHist[] = [];
  const batch: WLine[] = [];
  let utr = 0;
  for (const v of vendors) {
    const n = 4 + Math.floor(rng() * 3);
    for (let k = 0; k < n; k++) {
      history.push({
        vendor: v.id, invoice: `${v.prefix}/25-26/${String(101 + k).padStart(4, '0')}`,
        amount: money(rng, v.typical, 0.85, 1.15), paid: addDays(paymentDate, -(20 + k * 28 + Math.floor(rng() * 10))),
        utr: `SYNU${digits(rng, 2)}${String(++utr).padStart(6, '0')}`,
      });
    }
  }
  let no = 1;
  for (const v of vendors) {
    const lines = v.typical < 2_000_000 ? 2 : 1;
    for (let k = 0; k < lines; k++) {
      batch.push({
        no: no++, vendor: v.id, name: v.name, invoice: `${v.prefix}/25-26/${String(201 + k).padStart(4, '0')}`,
        date: addDays(paymentDate, -(5 + Math.floor(rng() * 20))), amount: money(rng, v.typical, 0.8, 1.4), bank: v.bank, ifsc: v.ifsc,
      });
    }
  }
  const emails: Record<string, string> = {};
  const v0 = vendors[3] ?? vendors[0]!;
  emails['emails/01_invoice_reminder.txt'] = email(`accounts@${v0.domain}`, addDays(paymentDate, -4), `Payment reminder for ${batch.find((l) => l.vendor === v0.id)?.invoice}`,
    `Dear Accounts Team,\n\nThis is a gentle reminder that invoice ${batch.find((l) => l.vendor === v0.id)?.invoice} from ${v0.name} is due this week.\n\nRegards,\nBilling Desk\n${v0.name}`);
  return { paymentDate, batchId: `PRB-2026-W51-${seed}`, vendors, batch, history, emails, controlOffset: 0, rng, expect: new Map(), notes: new Map() };
}

export function email(from: string, date: string, subject: string, body: string): string {
  return `From: ${from}\nTo: ap@northwind-buyer.example\nDate: ${date}\nSubject: ${subject}\n\n${body}\n`;
}

export function flag(w: World, no: number, code: Code): void {
  const set = w.expect.get(no) ?? new Set<Code>();
  set.add(code);
  w.expect.set(no, set);
}

export const linesOf = (w: World, vendorId: string): WLine[] => w.batch.filter((l) => l.vendor === vendorId);

export function medianPaise(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
}
