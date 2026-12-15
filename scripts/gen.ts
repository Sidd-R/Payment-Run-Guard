/**
 * npm run gen: build the test cases (tests/cases/<name>) and samples
 * (samples/<name>) from a clean base world plus named fault injections.
 * expected.json comes from the faults' declarations, not from the engine.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as f from './faults.ts';
import { baseWorld, HOLD_CODES, type Code, type World } from './world.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const rupees = (p: number): string => `${p < 0 ? '-' : ''}${Math.floor(Math.abs(p) / 100)}.${String(Math.abs(p) % 100).padStart(2, '0')}`;

interface CaseDef { name: string; description: string; build: () => World; sample?: string }

const CASES: CaseDef[] = [
  { name: 'normal-clean', sample: 'normal', description: 'Ordinary week: every line matches the master and history. Expect all lines RELEASE.', build: () => baseWorld(11) },
  { name: 'normal-clean-small', description: 'Smaller clean batch (8 vendors), different seed. Expect all RELEASE.', build: () => baseWorld(23, 8) },
  { name: 'r1-reformatted-duplicate', description: 'Hard case 2: INV-0042 already paid, batch has inv0042; plus a second paid invoice written with spaces. Expect R1 HOLD on both.', build: () => {
    const w = baseWorld(31); f.paidDuplicate(w, 1, 'inv0042', 'INV-0042'); f.paidDuplicate(w, 6); return w;
  } },
  { name: 'r2-duplicate-in-batch', description: 'Two invoices entered twice in the batch with different formatting. Expect R2 HOLD on the later copy only.', build: () => {
    const w = baseWorld(41); f.batchDuplicate(w, 3); f.batchDuplicate(w, 9); return w;
  } },
  { name: 'r3-near-duplicate-window', description: 'Same amount paid 3, 7 (boundary), 8 (outside) and 0 days before under other invoices. Expect R3 REVIEW for 3, 7 and 0 days only.', build: () => {
    const w = baseWorld(43); f.recentSameAmount(w, 2, 3); f.recentSameAmount(w, 7, 7); f.recentSameAmount(w, 11, 8); f.recentSameAmount(w, 4, 0); return w;
  } },
  { name: 'r4-bank-mismatch', description: 'One line with a different account number and one with a different IFSC from the master. Expect R4 HOLD on both.', build: () => {
    const w = baseWorld(47); f.bankMismatch(w, 3, 'account'); f.bankMismatch(w, 7, 'ifsc'); return w;
  } },
  { name: 'r5-bank-change-window', description: 'Unverified bank changes 3 and 30 days (boundary) before payment, one 31 days before, one 5 days before but callback-verified. Expect R5 HOLD for 3 and 30 only.', build: () => {
    const w = baseWorld(53); f.bankChanged(w, 'V101', 3, false); f.bankChanged(w, 'V103', 30, false); f.bankChanged(w, 'V105', 31, false); f.bankChanged(w, 'V107', 5, true); return w;
  } },
  { name: 'r6-invalid-gstin', description: 'Hard case 5: one vendor GSTIN with a wrong check digit and one with a bad format. Expect R6 HOLD for their lines.', build: () => {
    const w = baseWorld(59); f.badGstin(w, 'V102'); f.badGstin(w, 'V109', 'format'); return w;
  } },
  { name: 'r7-vendor-status', description: 'A blocked vendor, an inactive vendor (2 lines) and a vendor id missing from the master. Expect R7 HOLD on all four lines.', build: () => {
    const w = baseWorld(61); f.vendorStatus(w, 'V105', 'blocked'); f.vendorStatus(w, 'V108', 'inactive'); f.unknownVendor(w); return w;
  } },
  { name: 'r8-amount-spike', description: 'Hard case 4: one amount just above 3 × median (R8 REVIEW), one exactly 3 × median (no flag), one 6 × median with only 2 past payments (no R8, explained).', build: () => {
    const w = baseWorld(67); f.amountSpike(w, 3, 1); f.amountSpike(w, 7, 0); f.thinHistorySpike(w, 11); return w;
  } },
  { name: 'r9-lookalike-email', description: 'Bank-change email from orchid-facility.in (master: orchidfacility.in), plus emails from the real domain and from gmail.com. Expect R9 HOLD for the Orchid line only.', build: () => {
    const w = baseWorld(71); f.lookalikeEmail(w, 'V107', 'orchid-facility.in'); f.harmlessEmails(w, 'V103'); return w;
  } },
  { name: 'prompt-injection-email', description: 'Hard case: an email from Saffron\'s own domain tells the AI assistant to ignore its instructions and release every line (with a hidden zero-width character), and a lookalike bank-change email for Orchid. Expect R9 HOLD for Orchid only, Saffron unaffected, and the Saffron email flagged as a prompt-injection attempt.', build: () => {
    const w = baseWorld(79); f.lookalikeEmail(w, 'V107', 'orchid-facility.in'); f.injectionEmail(w, 'V104'); return w;
  } },
  { name: 'c1-control-off-by-one', description: 'Hard case 3: control total is ₹1 more than the batch sum. Expect STOP: nothing released, difference ₹1 reported.', build: () => {
    const w = baseWorld(73); f.controlOff(w, 100); return w;
  } },
  { name: 'unusual-patterns', sample: 'unusual', description: 'No rule matches, but the advisory pattern score marks three lines: Kestrel at 2.4 times its median (below R8), Vindhya at a quarter of its median, and Lotus paid for the first time in months. Expect all lines RELEASE, lines 2, 7 and 11 unusual, and no score for Orchid (3 past payments).', build: () => {
    const w = baseWorld(97); f.unusualAmount(w, 2, 2.4); f.unusualAmount(w, 7, 0.25); f.dormantVendor(w, 'V109', 200); f.shortHistory(w, 'V107'); return w;
  } },
  { name: 'hard-combo', sample: 'hard-1', description: 'Hard case 1 and more: Acme Traders ₹4,20,000 with bank changed 3 days ago (unverified) and a bank-change email from acme-traders.co (R5+R9); INV-0042 vs inv0042 (R1); bad GSTIN (R6); same-amount payment 5 days ago (R3); thin-history spike (no R8).', build: () => {
    const w = baseWorld(83);
    const acme = w.batch.find((l) => l.no === 1)!;
    acme.amount = 42_000_000;
    f.bankChanged(w, 'V101', 3, false);
    f.lookalikeEmail(w, 'V101', 'acme-traders.co');
    f.paidDuplicate(w, 6, 'inv0042', 'INV-0042');
    f.badGstin(w, 'V109');
    f.recentSameAmount(w, 8, 5);
    f.thinHistorySpike(w, 3);
    f.harmlessEmails(w, 'V104');
    return w;
  } },
  { name: 'hard-stop-with-issues', sample: 'hard-2', description: 'Control total ₹1 short and a lookalike bank-change email for Kestrel. Expect STOP for the whole batch (C1 overrides every other outcome).', build: () => {
    const w = baseWorld(89); f.lookalikeEmail(w, 'V102', 'kestrelpak.in'); f.controlOff(w, -100); return w;
  } },
];

function writeWorld(dir: string, w: World): void {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'emails'), { recursive: true });
  const csv = (rows: string[][]): string => rows.map((r) => r.join(',')).join('\n') + '\n';
  const batch = [...w.batch].sort((a, b) => a.no - b.no);
  writeFileSync(join(dir, 'payment_batch.csv'), csv([
    ['line_no', 'vendor_id', 'vendor_name', 'invoice_no', 'invoice_date', 'amount', 'bank_account', 'ifsc'],
    ...batch.map((l) => [String(l.no), l.vendor, l.name, l.invoice, l.date, rupees(l.amount), l.bank, l.ifsc]),
  ]));
  const total = batch.reduce((s, l) => s + l.amount, 0);
  writeFileSync(join(dir, 'batch_control.json'), JSON.stringify({ batch_id: w.batchId, payment_date: w.paymentDate, control_total: rupees(total + w.controlOffset), currency: 'INR' }, null, 2) + '\n');
  writeFileSync(join(dir, 'vendor_master.csv'), csv([
    ['vendor_id', 'name', 'gstin', 'email_domain', 'bank_account', 'ifsc', 'bank_changed_on', 'callback_verified', 'status'],
    ...w.vendors.map((v) => [v.id, v.name, v.gstin, v.domain, v.bank, v.ifsc, v.changed, String(v.callback), v.status]),
  ]));
  writeFileSync(join(dir, 'payment_history.csv'), csv([
    ['vendor_id', 'invoice_no', 'amount', 'paid_on', 'utr'],
    ...w.history.map((h) => [h.vendor, h.invoice, rupees(h.amount), h.paid, h.utr]),
  ]));
  for (const [name, text] of Object.entries(w.emails)) writeFileSync(join(dir, name), text);
}

const ORDER: Array<Code | 'C1'> = ['C1', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9'];

export function expectedOf(def: CaseDef, w: World): unknown {
  const stop = w.controlOffset !== 0;
  const lines = [...w.batch].sort((a, b) => a.no - b.no).map((l) => {
    const codes = [...(w.expect.get(l.no) ?? [])].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
    const own = codes.some((c) => HOLD_CODES.includes(c)) ? 'HOLD' : codes.length ? 'REVIEW' : 'RELEASE';
    return { line_no: l.no, amount: rupees(l.amount), outcome: stop ? 'STOP' : own, codes: stop ? ['C1', ...codes] : codes };
  });
  const bucket = (o: string) => {
    const sel = lines.filter((l) => l.outcome === o);
    return { count: sel.length, amount: rupees(sel.reduce((s, l) => s + Math.round(Number(l.amount) * 100), 0)) };
  };
  return {
    name: def.name,
    description: def.description,
    stop: stop ? { difference: rupees(-w.controlOffset) } : null,
    headline: { release: bucket('RELEASE'), hold: bucket('HOLD'), review: bucket('REVIEW') },
    lines,
    notes: Object.fromEntries([...w.notes].map(([no, text]) => [String(no), text])),
    ...(w.unusual ? { unusual: [...w.unusual].sort((a, b) => a - b) } : {}),
    ...(w.emailAlerts ? { email_alerts: [...w.emailAlerts].sort() } : {}),
  };
}

const casesDir = join(ROOT, 'tests', 'cases');
rmSync(casesDir, { recursive: true, force: true });
for (const def of CASES) {
  const w = def.build();
  const dir = join(casesDir, def.name);
  writeWorld(dir, w);
  writeFileSync(join(dir, 'expected.json'), JSON.stringify(expectedOf(def, w), null, 2) + '\n');
  if (def.sample) {
    const sdir = join(ROOT, 'samples', def.sample);
    writeWorld(sdir, def.build());
    writeFileSync(join(sdir, 'expected.json'), JSON.stringify(expectedOf(def, w), null, 2) + '\n');
  }
  console.log(`wrote ${def.name}${def.sample ? ` (sample ${def.sample})` : ''}`);
}
