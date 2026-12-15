/** Which uploaded emails concern a vendor, for the vendor investigator. */
import { levenshtein, normInvoice } from './normalize.ts';
import { mentions } from './rules.ts';
import { DEFAULT_SETTINGS } from './settings.ts';
import type { Dataset, Email } from './types.ts';

/** Emails about one vendor: they mention it (id, name or batch invoice), or come from a domain at most 2 edits from its master domain. */
export function vendorEmails(ds: Dataset, vendorId: string, maxDistance = DEFAULT_SETTINGS.r9MaxDistance): Array<{ email: Email; distance: number | null }> {
  const v = ds.vendors.find((x) => x.vendor_id === vendorId);
  const lines = ds.batch.filter((l) => l.vendor_id === vendorId);
  const names = [v?.name ?? '', ...lines.map((l) => l.vendor_name)];
  const invoices = lines.map((l) => normInvoice(l.invoice_no));
  return ds.emails
    .map((email) => ({ email, distance: v ? levenshtein(email.from_domain, v.email_domain) : null }))
    .filter(({ email, distance }) => mentions(email, vendorId, names, invoices) || (distance !== null && distance <= maxDistance));
}
