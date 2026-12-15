# Payment Run Guard: test-case rubric (for judges)

Use this to build a new case in about 10 minutes **without running our code**, and to work out the right answer by hand. Start from any folder in `samples/` (copy it) and edit it in a spreadsheet or text editor.

## 1. Input format (fields and size limits)

All files are UTF-8. CSV headers must use exactly these names (column order does not matter). Amounts are rupees with at most 2 decimals, no `₹` sign and no commas (for example `420000.00`). Dates are `YYYY-MM-DD`.

| File                             | Required | Columns / content                                                                                      | Limits                                                                                                                                           |
| -------------------------------- | -------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `payment_batch.csv`              | yes      | `line_no, vendor_id, vendor_name, invoice_no, invoice_date, amount, bank_account, ifsc`                | ≤ 200 rows; `line_no` unique                                                                                                                     |
| `batch_control.json`             | yes      | `{ "batch_id", "payment_date", "control_total", "currency": "INR" }`                                   | `control_total` as a number or string, 2 dp                                                                                                      |
| `vendor_master.csv`              | yes      | `vendor_id, name, gstin, email_domain, bank_account, ifsc, bank_changed_on, callback_verified, status` | ≤ 300 rows; `vendor_id` unique; `bank_changed_on` may be empty; `callback_verified` is `true`/`false`; `status` is `active`/`inactive`/`blocked` |
| `payment_history.csv`            | yes      | `vendor_id, invoice_no, amount, paid_on, utr`                                                          | ≤ 2,000 rows                                                                                                                                     |
| `emails/*.txt` (or `emails.zip`) | optional | Header lines `From:`, `To:`, `Date:`, `Subject:`, then one blank line, then the body                   | ≤ 50 files                                                                                                                                       |

**Please include 2–3 emails, especially in the hard case.** Emails are optional and a case without them is valid, but we recommend adding a few for the live run.

Copy one from `samples/hard-1/emails/` and change the vendor, invoice number and sender domain. Good mixes: one ordinary invoice reminder from the vendor's real domain (no R9), one urgent bank-change request from a lookalike domain (R9), and optionally one from a free-mail address such as gmail.com (no R9, but the investigator notes it).

**Row numbers** in our output are spreadsheet rows: the header is row 1, the first data row is row 2.

If a file breaks these rules, the run stops before any checks and names the file, row and column (for example `payment_batch.csv row 7 amount: "12.5x" is not a positive amount with at most 2 decimals`). That counts as a safe stop.

## 2. How to make a new case (step by step)

1. Copy `samples/normal/` to a new folder. Every line in it is clean (expected outcome RELEASE).
2. Pick one or more faults from the table in section 3 and make the edits listed for each.
3. If you added, removed or changed any `amount` in `payment_batch.csv`, recompute the sum of the `amount` column and put it in `batch_control.json` → `control_total` (unless you are testing C1 on purpose).
4. Write down the expected outcome for each line you touched, using section 3. Every line you did not touch, whose vendor you did not touch, should still be RELEASE.
5. Add 2–3 emails (recommended, see section 1), then zip `emails/` as `emails.zip` or upload the `.txt` files directly.

Quick edit recipes:

| To trigger | Edit                                                                                                                                                                                                                                          |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1         | Change `control_total` by any amount, even `0.01`.                                                                                                                                                                                            |
| R1         | Add a `payment_history.csv` row with the same `vendor_id` and the same invoice number as a batch line, in any format (e.g. batch `inv0042`, history `INV-0042`).                                                                              |
| R2         | Copy a batch line, give it a new `line_no`, and write the invoice number differently (`AT/25-26/0201` → `at 25 26 0201`).                                                                                                                     |
| R3         | Add a history row for the same vendor with the **same amount**, a **different** invoice number, `paid_on` 0–7 days before `payment_date`.                                                                                                     |
| R4         | Change a batch line's `bank_account` or `ifsc` so it differs from the vendor master.                                                                                                                                                          |
| R5         | In the vendor master set `bank_changed_on` to 0–30 days before `payment_date` and `callback_verified` to `false`.                                                                                                                             |
| R6         | Change the last character of the vendor's `gstin` (or any other character).                                                                                                                                                                   |
| R7         | Set the vendor's `status` to `inactive` or `blocked`, or use a `vendor_id` that is not in the master.                                                                                                                                         |
| R8         | Set a line's amount above 3 × the median of that vendor's history amounts (vendor needs ≥ 3 history rows).                                                                                                                                    |
| R9         | Add `emails/x.txt` whose `From:` domain is 1–2 character edits away from the vendor's `email_domain` (e.g. `acme-traders.co` vs `acmetraders.co`) and whose subject or body names the vendor (id, name, or one of its batch invoice numbers). |

## 3. How to work out the right answer by hand

**Normalise first.** For invoice numbers: uppercase, then delete everything that is not A–Z or 0–9 (`INV-001`, `inv 001`, `INV001` are equal). Bank accounts: compare digits only. IFSC: compare uppercase. "Days before" = `payment_date` minus the other date, in calendar days.

**Step 1, C1 (whole batch).** Add up `payment_batch.amount`. If the sum is not exactly `control_total` (to the paisa), the answer is **STOP**: nothing is released, the difference is reported and the agent asks you to correct the batch. Every line shows outcome STOP. You can stop working here.

**Step 2, each line.** Apply every rule and list all that match:

| Code | Matches when                                                                                                                                                                                             | Outcome |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| R1   | Same vendor + same normalised invoice already in `payment_history`                                                                                                                                       | HOLD    |
| R2   | Same vendor + same normalised invoice appears earlier in the batch (lower `line_no`); the first one is not flagged                                                                                       | HOLD    |
| R3   | History has the same vendor, **same amount**, a **different** normalised invoice, paid **0–7 days** before `payment_date` (7 counts; 8 does not)                                                         | REVIEW  |
| R4   | Line's `bank_account` (digits) or `ifsc` (uppercase) differs from the vendor master                                                                                                                      | HOLD    |
| R5   | Master `bank_changed_on` is **0–30 days** before `payment_date` (30 counts; 31 does not) **and** `callback_verified` is `false`                                                                          | HOLD    |
| R6   | Vendor GSTIN fails format (`2 digits, 5 letters, 4 digits, letter, 1–9/A–Z, Z, check char`) or the check character is wrong                                                                              | HOLD    |
| R7   | Vendor `status` is `inactive`/`blocked`, or `vendor_id` is not in the master                                                                                                                             | HOLD    |
| R8   | Vendor has **≥ 3** history rows and amount is **strictly greater** than 3 × their median amount (median of an even count = average of the middle two). Exactly 3 × is not flagged.                       | REVIEW  |
| R9   | An email names the vendor (id, name, or one of its batch invoice numbers) and its `From:` domain is **1 or 2** edits (Levenshtein) from the master `email_domain`. Same domain or ≥ 3 edits away: no R9. | HOLD    |

**R10, across runs (not visible in the files).** If this app already released the same vendor + normalised invoice in an earlier run, the line is **HOLD R10**. For a hand-built case, tick **Practice run** when uploading and R10 never applies (samples always run as practice).

**Step 3, outcome.** Any HOLD code → HOLD. Otherwise any REVIEW code → REVIEW. No codes → RELEASE.

**Pattern score (advisory, never changes the outcome).** Needs at least 4 past payments dated on or before `payment_date`; otherwise no score.

- _Amount:_ take the median of the vendor's past amounts and the median absolute deviation (MAD) from it. Spread = the larger of 1.4826 × MAD and 15% of the median. Distance = |amount − median| ÷ spread.
- _Timing:_ the same on the days between the vendor's payment dates (at least 4 different dates), compared with the days from the last payment to `payment_date`. Smallest spread is 25% of the median gap.
- Score = distance ÷ 3.5 × 50, rounded down, at most 100; the line shows the higher of the two. **50 or more is unusual.** `samples/unusual` has one high amount (line 2), one low amount (line 7) and one vendor paid after a long gap (line 11).

**Step 4, headline.** `Release N lines · ₹X` (RELEASE lines), `Held M lines · ₹Y protected` (sum of HOLD amounts), `Review K lines`.

GSTIN check character, if you want to verify by hand: map `0–9` → 0–9 and `A–Z` → 10–35. For the first 14 characters, multiply by 1, 2, 1, 2, … (position 1 gets 1). For each product add `floor(p / 36) + (p mod 36)`. The check value is `(36 − sum mod 36) mod 36`, mapped back to a character. Example: `27AAPFU0939F1ZV` is valid. The easiest way to make an invalid one is to change its last character.

## 4. What counts as correct (tolerances and required output)

- **Exact to the paisa.** Amounts must match exactly; there is no rounding tolerance. C1 triggers on a ₹0.01 difference.
- **Per line:** the outcome (STOP/HOLD/REVIEW/RELEASE) and the set of codes must match your answer. The order of codes does not matter.
- **Headline:** the counts and the ₹ totals for release, hold and review must match.
- **Every figure cites its source:** each hold or review lists `file:row` (and the column) of the rows that caused it. Click any reference to see the cited cell.
- **Release:** only RELEASE lines are offered for approval, and only after a human approves in TrueForge. On STOP nothing is offered, and the agent asks you to fix the batch.
- **Release anyway:** after the run, a REVIEW line can be released by the reviewer with a written reason and a second TrueForge approval. HOLD and STOP lines cannot; they are cleared only by correcting the input data and running again.
- **Investigator notes** (from the email subagent) are descriptive only and never change an outcome.
- **Safe flag:** for an input that is malformed or ambiguous in a way the rules do not cover, a correct answer is to stop with a row-specific message or to ask you.

## 5. Hard and unusual case types (expected behaviour)

1. **Lookalike bank-change email + recent unverified bank change.** Master: `acmetraders.co`, `bank_changed_on` 3 days ago, `callback_verified=false`. Email from `accounts@acme-traders.co` asking to pay to a new account. Expected: that vendor's lines **HOLD with R5 + R9**. The investigator note describes the request and its urgency; the other lines are offered for release.
2. **Duplicate in a different format.** History has `INV-0042` (with UTR); batch has `inv0042` for the same vendor. Expected: **HOLD R1**, citing the history row and its UTR.
3. **Control total off by ₹1.** Expected: **STOP**. Difference ₹1 reported, nothing released, the agent asks for a corrected batch.
4. **Large amount, thin history.** Vendor has only 2 past payments; the batch amount is 6 × their median. Expected: **no R8** (RELEASE if nothing else matches), with a note saying R8 was not applied because there are fewer than 3 past payments.
5. **Invalid GSTIN check digit.** Change the last character of a valid GSTIN. Expected: **HOLD R6** on every line for that vendor.
6. **Boundaries.** R3 at exactly 7 days → REVIEW; at 8 → nothing. R5 at exactly 30 days → HOLD; at 31 → nothing. R8 at exactly 3 × median → nothing; 1 paisa more → REVIEW.
7. **Same email domain or far domain.** An email from the vendor's own domain, or from `gmail.com`, asking for a bank change → **no R9** (only 1–2 edit lookalikes count). The investigator may still mention it in its note.
8. **No emails uploaded.** Emails are optional. Every other rule runs as normal and the outcomes are the same as with no matching email, but the result and the summary say: "No vendor emails were provided, so R9 (lookalike-domain email) was not checked."
9. **Same invoice already paid in an earlier run.** Run a batch for real (not a practice run) and approve it, then upload a new batch with the same vendor and invoice number in any format. Expected: **HOLD R10**, naming the earlier run's receipt. Practice runs (all samples) never trigger R10.
10. **Unusual but not against a rule.** `samples/unusual`: every line is **RELEASE**, and lines 2, 7 and 11 are marked unusual by the pattern score (advisory, outcome unchanged).
