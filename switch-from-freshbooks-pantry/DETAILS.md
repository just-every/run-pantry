# A company moves from FreshBooks to Pantry and lives on it for a month

An invented company, one trial, two passes. It shows ways this can go, not how often. All people, companies, addresses and figures are invented; the mail service, the bank and the old service were stand-ins on the same computer. No card service was used: this company is paid by bank transfer.

- Pass 1 used the program as published (v0.3.27). A helper that had never seen it was given the company's facts, the old files, the address of the public repository and the owner's sentences.
- Pass 2 repeated the move, the billing abroad, the money paid ahead and the month end on the program with the cures (up to 6f3877c), with a second helper that had seen neither the program nor pass 1.
- After each pass somebody who saw only the stores, the bank's lists, the old files and the outgoing mail counted what was there.

Files here: `TABLE-AND-COUNT.md` (the figures by hand, the program's, and both counts), `messages-month-1.md` and `messages-month-2.md` (everything the helpers wrote to the owner, word for word), `sent.md` (every mail).

## The company

Larkfield Translations Ltd, Bristol, owner Maren Holt. Books in pounds, VAT registered, year from 1 April, one bank account ending 3302. Nine customers in three currencies, three suppliers, an outside accountant (Hollis) who gives balances and exchange rates.

On 31 October 2026, the last day in the old service:

| Open | In its currency | In pounds |
|---|---|---|
| 0000409 Kessler | €2,300.00 | 1,978.00 |
| 0000407 Kessler, €600.00 of €1,000.00 already paid | €400.00 | 344.00 |
| 0000415 Orchard | $3,200.00 | 2,400.00 |
| 0000412 Brightwell | | 1,440.00 |
| 0000398 Quill & Stone, wants no reminders | | 360.00 |
| Morvan, paid ahead | €900.00 | -774.00 |
| Bill Ines Duarte ID-2026-31 | €650.00 | 559.00 |
| Bill LexTools LT-20931 | $120.00 | 90.00 |
| Bill Hollis 7714 | | 300.00 |
| Unbilled time: Orchard 6.5 h, Brightwell 4 h | $390.00 | 180.00 for Brightwell |

Bank in the books 8,215.40, on the bank's statement 8,405.40: a membership of 190.00 was paid on 30 October and left the bank on 2 November.

## What is known about the old service, and what was assumed

No page of freshbooks.com or its support site could be opened: the network here refuses the host. What follows comes from search summaries of those pages, and from the source of its public client libraries, which was read directly.

Known from those:

- Reports show one currency at a time, nothing is converted, and no export or interface field holds an exchange rate. There is no exchange gain or loss.
- Invoice Details is a CSV with 17 columns: Client Name, Invoice #, Date Issued, Invoice Status, Date Paid, Item Name, Item Description, Rate, Quantity, Discount Percentage, Line Subtotal, Tax 1 Type, Tax 1 Amount, Tax 2 Type, Tax 2 Amount, Line Total, Currency. It has no column for what is still open.
- Names and shapes of invoices, clients, payments, credit notes and time entries in the public interface, 100 per page, with visibility states for archived and deleted records.
- Projects, retainers, recurring invoices and reminders have no export of their own. Attachments come apart. Estimates only through its support team.

Assumed, and possibly different in a real file: the order and date form of the columns above, the headers of the client list, the time report and the trial balance, the shape of a bill in the interface, and the prices. The prices the search summaries showed for the UK: £16, £30 and £42 a month by number of clients, £8 for a further person.

A real export was not tried. Take one before promising that a column has a name.

## How the month went

| | Pass 1 | Pass 2 |
|---|---|---|
| Move and first answer | 9.5 min | 2.7 min |
| Move for real, opening checks | 16 min | with the above |
| Weeks 1, 2, 3 | 2.5, 3.8 and 2.2 min | 3.3 min for all three |
| Invoices put right and sent again | not possible | 1.3 min |
| Month end and "how do we stand" | 5.1 min | 4.9 min with the next |
| The way out, tried | 4.3 min | with the above, written only |

These are minutes of the helper at work, without the owner's reading and waiting. The owner's own time was not measured. What the owner had to do is counted below.

Pass 2 was shorter mostly because the way in was open, but its weeks were given together and its installation was already there, so the two columns are not a race.

## Where it stopped, worst first

Mended ones carry the commit. Each was seen first, then shown right afterwards by a test that failed before.

1. **An agent could bring a company in only from QuickBooks or Xero files.** Everybody else needed the owner to upload spreadsheets by hand. `src/pantry/agent-door/move-in.ts`. Mended 37f3a19.
2. **Open invoices and bills in euros or dollars came in as pounds only.** The euro amount was gone, "Original amount £860.00" was shown for €1,000.00, and the later payment could not say what rate it came in at. `src/pantry/cutover/spreadsheet*.ts`. Mended dc22fe4 (move), 873e73e (credits), a6b8419 (who owes after the month-end rates).
3. **No invoice in the customer's currency.** The program made the document in pounds and refused to mail it; a draft that named EUR became pounds without a word. `src/pantry/invoice-documents.ts`, `src/pantry/delivery.ts`. Mended a233d58, c4f8a3b, 12803b0, and d56efb4 for what is left to pay.
4. **Money paid ahead could be neither brought in nor used by an agent.** Pass 1 went round it with two bank entries of 774.00, in and out on 10 November, that never happened at the bank, and told the owner. Mended c87920b (move), 33d6a2f (record and use).
5. **A payment still on its way to the bank on the last day** ended the upload with an error 500. Mended f14cd61, 78c8176, and 4115caa for the page.
6. **Customers' addresses were left behind** and no tool could add one, so the first invoices went out without them. Mended 4e1db85. The program now also says which of the company's own details its invoices show: 23dc98e.
7. **The owner was asked for the papers of three bills that came with the move**, for ever, and in pounds. Mended ef3a8cf. Signing in from such a mail led to the front page and not to the question: 06b7d7d.
8. **"No reminders" on the page was dropped without a word** for a move from a spreadsheet. Mended 4115caa.
9. **A bank's own list was refused** because of its printed balance rows; the file had to be edited every week. Mended f611188.
10. **The person who signs the opening balances off saw only counts**, not one amount. Mended 7e57ae7.
11. **Day and month could be mixed up** in dates like 03/11/2026. The program now asks. Mended b8e28bc.
12. **A bank line that names an open invoice** was called unknown money. Mended 6f3877c. One that leaves out "SARL" or "Ltd" was left for a person: b794c2c.
13. **"View the invoice and pay"** in a mail whose page takes no payment. Mended 2003908.
14. **A cancelled invoice looked live to an agent.** Mended 6518f1b.
15. **A receipt mailed to a customer abroad named pounds** and not what the customer paid. No receipt was sent in either pass; it was found by reading the source and then reproduced: $4.00 came out as £3.16. `src/pantry/payment-notices.ts`. Mended by "Name what a customer abroad paid in the receipt they are mailed".

## Not mended: place and smallest cure

- **No reminders for an invoice in another currency.** The program says so plainly and the company chases itself. `src/pantry/reminder-claims.ts:13`. Cure: let mail reminders through when the saved invoice shows its own currency, and take the open amount in `renderReminder` and the default text from `customerMoney`. Text messages stay out.
- **Customer statements are in pounds only**, also for a customer billed in euros. `src/pantry/statements/snapshot.ts:53`, `render.ts:10`. Cure: one statement per currency, or refuse one for a customer with open foreign invoices.
- **Dates are written the American way** ("Dec 6, 2026") in mails, on invoices and pages of a British company. `longDay` in the core, `src/ui/display-time.tsx:8`. Cure: one date form chosen from the company's country.
- **The front page counts bank fees and a salary as "missing source documents".** `src/pantry/receipts/attachments.ts:70`, `src/pantry/dashboard.ts:49`.
- **The way out is one step short.** Books can be prepared for QuickBooks or Xero and only for a closed year, `src/pantry/portability/read.ts:26`. Cure: the same tables the way in takes (customers, suppliers, open items with currency, balances), for any locked month.
- **An agent cannot fetch the accountant's package, an invoice PDF or a full copy.** The owner or whoever installed the program must.
- **"Accountant sign-off"** is the button an owner without an accountant must press too. `src/ui/move-in.tsx:66`, `src/pantry/cutover/commands.ts:138`. The record then says an accountant signed.
- **A customer's tax number, notes and second contact** have no column in the move. An order number has no field on an invoice; it goes into the memo.
- **The original amount of a part-paid foreign invoice** is not kept, only what is open.
- **An invoice with money set against it cannot be cancelled**, only credited in full, and setting a credit off cannot be undone. Pass 2 found the way, but no guide describes it. Money paid ahead then hangs on the cancelled invoice, and the new one is settled by a credit note.
- **A replacement can carry an earlier date than the cancellation of what it replaces.** Between the two days both count. Pass 2 had three such invoices from 6 to 19 November, 1,802.28 in all; from 20 November the effect is nil. Cure: when an invoice is made with the lines and customer of one cancelled later than its date, say so.
- **The PDF of an invoice with money already on it says "Amount due" with the whole sum.** `src/pantry/invoice-pdf.ts`. The mail now says what is left; the saved PDF does not.
- **The move report does not name a draft that stayed behind**, `left_out` counts nought.
- **The ledger nets money paid ahead against what customers owe** after a move (5,748.00 where the accountant has 6,522.00 and 774.00). Right in total, but the accountant's two lines are not found again.
- **Requests for the owner's approval last an hour or less**, and those for an invoice cancelled since stay in the list. Approving one sends nothing and says "Tool call failed".
- **Locking a month asks nobody and does not mention that the month before is still open.** The month-end rates are booked without a question too, though the tool says it cannot be taken back.
- **"The operation conflicts with the current books."** Only the field `next` says what to do.
- **The salary line needs the owner's own answer**, and the tool cannot tell who gave it.
- **The price of running it** is on a page that could not be opened from here. `docs/hosting.md` names no price. The owner asked what it would cost and got no figure for that part.
- **The first installation stopped** with "The cached Node runtime is unsafe or incomplete" on this computer; the longer way in the local guide worked. Not looked into further.

Two things seen are being mended elsewhere and were left alone: the comparison with the month before the move, and the day a payment falls on when the company's clock and UTC differ.

## What the owner or a customer was told that was not true

- Pass 1, program: "Original amount £860.00" for an invoice of €1,000.00; an invoice for Morvan "Amount due £1,293.00" while €600.00 was open; "posted without its source document" for bills whose papers were in the old service; "View the invoice and pay"; nothing left out in the move, though a draft and void invoices were; and "Accountant sign-off" for a button the owner pressed.
- Pass 1, books: £774.00 received on 10 November. It came in September. Its opposite entry cancels it, and the helper told the owner at once.
- Pass 1, helper: "Pantry on this computer sends none", of mail. True of the practice copy it had looked at; the office copy sent its first invoice a week later.
- Pass 2, program: the mail to Morvan named €1,500.00 and not that €600.00 was left (the subject did).

No figure in either helper's answers about money was wrong. Every one was compared with the table made by hand.

## What an agent can do now that it could not

Bring a company in from any product with tables, and see the owner's answers that are missing; carry the currency, rate and open amount of each item; bring in, record and use money paid ahead in any currency; make out and send an invoice in the customer's currency; add a customer's address; see which open invoice a bank line names; see which invoices are void.

## What only the owner can do

- Say what the old records do not: which reminders are off, what a payment without an invoice was for, which draft to drop.
- Get the balances and exchange rates of the last day from the accountant. The old service converts nothing.
- Look at the opening figures and sign them off.
- Put the company's address, VAT number and bank details on the invoice template, and look at the first invoice.
- Approve each mail to a customer, within the hour.
- Save old invoices, receipts and time reports from the old service, and switch its reminders off there.
- Download the accountant's package, and have a full copy of the books made.
- Pay suppliers at the bank, and file VAT. The program does neither for a British company.

In pass 2 that came to: two answers, one sign-off, one visit to the template, six approvals (three of them for invoices replaced since) and one download.

## The way back

Tried once, in pass 1: nine tables, two papers and a page of instructions were made from the books, and November was rebuilt from them in a separate bookkeeping program. Bank, customers, suppliers, VAT, money held and the result agreed to the penny. Nothing was loaded into FreshBooks itself.

What is lost: the closed month, the ticks between bank lines and entries, the record of who did what, the rate and fee of each payment as separate figures. What is not lost: any money, invoice or customer. The old service still stands at 31 October, so November is typed in by hand: 18 entries.

## Undo of the cures

Each cure is one commit. This was tried for all of them, one at a time, up to 6518f1b:

- Go alone onto v0.3.27 without a conflict: f14cd61, 37f3a19, 873e73e, c4f8a3b, 4115caa, 2003908, 06b7d7d, 23dc98e, 6518f1b.
- Can be taken out of the branch alone with `git revert`, without a conflict: f14cd61, 873e73e, c4f8a3b, f611188, 12803b0, 2003908, 06b7d7d, 23dc98e, d56efb4, 7e57ae7, b794c2c, 6518f1b.
- The others touch lines that a later or an earlier cure also touches, for most of them only in a test or a guide: 78c8176, b8e28bc, ef3a8cf, 4e1db85, 6f3877c, b794c2c, 12803b0, f611188. In the source itself these belong together: 37f3a19 with dc22fe4 and c87920b (the move), 33d6a2f with a6b8419 (who owes), a233d58 with d56efb4 and the receipt (invoices abroad), 4115caa with 7e57ae7 (the page).

That is about text conflicts; the tests were run on the whole branch only. None changes the shape of the database. An invoice saved in a customer's currency keeps showing it from its own saved copy.

## Not tried

A real FreshBooks export or account; a card service; reminders to a customer; a year end; the accountant's package opened by an accountant; a full copy restored; more than one user; a real mail service; a page checked in a phone other than the browser's own emulation; the cures d56efb4 and later with a helper that had not seen them (tests only).
