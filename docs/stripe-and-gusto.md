Connect the Stripe account customers pay you through and the Gusto company you run payroll in, and Pantry books what they move by itself: Stripe charges, fees and refunds posted through clearing at their event dates, and each Gusto payroll as one balanced entry. Both are matched to the bank line that shows the money when it arrives.

## Stripe payouts

Stripe pays out the money it collected less its fees and any refunds. Pantry books the whole of it, not just the deposit.

1. Connect Stripe under **Settings → Online payments (Stripe)** by pasting your Stripe secret key (the same connection invoices use for card and ACH payment).
2. Under **Stripe payouts**, choose the bank account Stripe pays out to, the income account for sales, and the activity start date. Choose **Book Stripe payouts**.

Pantry reads Stripe’s balance transactions independently of paid payouts. Each USD charge, refund, dispute or fee posts on the company's own day at the moment Stripe created it, with its own provider ID: a card payment taken in New York on the evening of 31 January is in January, although it is already February in UTC. The day follows the **Time zone** in **Settings → Business details**. Invoice-link payments use their existing receipt and fee entries, so the charge is never also booked as sales. A payout moves money from **Stripe balance** to the receiving bank on its provider event date; the expected arrival date is used to match its bank deposit. The payout view retains its gross sales, fees and refund totals.

**Stripe clearing**, on **Settings → Online payments (Stripe)** and in the close checklist, compares the current posted clearing ledger with Stripe’s reported USD available plus pending balance and names every missing, changed, unsupported, reversed or held provider item. The observation time is shown. An incomplete provider inventory cannot establish a tie. Re-reading is idempotent, and repairing a missing event clears its exception only when the actual ledger agrees; Pantry creates no unexplained balancing adjustment.

Prior payout entries stay immutable and their constituent provider IDs are associated with those entries before new recognition. Native invoice receipts are adopted once. The configured activity start date keeps otherwise-unowned earlier activity in a named historical review queue; use the accountant’s existing correction/opening-entry process to resolve a historical difference. Locked event dates remain held until an approved reopening permits their posting.

#### After a move from another system

The opening balances already count every card sale, fee and payout up to the last day in the old books. Pantry does not list those as missing, does not book them, and refuses an earlier activity start date. Choose the first day in Pantry as the start date. In **Stripe clearing** the earlier items read **covered** and hold nothing up.

Money that Stripe still held on the last day in the old books is paid out after the move. Stripe clearing then shows a difference of that amount. Record one journal entry dated on the first day in Pantry: debit **Stripe balance** and credit the account that held the money in the old books. If the old books did not hold it, ask your accountant which account to credit.

#### Entries booked before Pantry used the company's day

Earlier versions of Pantry dated Stripe receipts, fees, refunds and clearing items by the day in UTC. Entries already booked keep that day, and reading Stripe again does not move or repeat them. Only an entry next to a month end can be in the wrong month:

1. Open the general ledger for **Stripe balance** and list the Stripe entries on the first day of each month if the company is behind UTC, as in the Americas, or on the last day of each month if it is ahead, as in Asia, Australia and New Zealand.
2. Compare them with Stripe's balance report for the same two days, made in the company's time zone. An entry that Stripe shows on the other side of the month end crossed it.
3. Give the list to your accountant. They decide whether to leave the entries, or to reverse and record them on the right day. A locked month needs an approved reopening first.

### Payment link sales and other sales without an invoice

Connecting Stripe is not enough to book these. Until you choose **Book Stripe payouts**, Pantry lists every sale, refund and dispute that has no Pantry invoice under **Settings → Online payments (Stripe)** and in the month's close, with the count, the amount and the first date. Choosing the accounts and the start date then books each one once, on its own date, with its fee. A start date that would leave out listed sales is refused unless you say that you want them left out.

An agent with `card-sales:propose` can prepare the accounts and the date. You confirm them on the same page, or in **Agents** when your policy asks first.

A sale reaches the books once, whichever way it comes first. Where a receipt carries the sale's Stripe payment ID, or an issued invoice keeps that ID in its memo, as one from a shop's export does, Pantry takes that record without asking and adds only what it lacks. If Pantry booked the sale before the record arrived, it takes back its own entry, on a date in an open month once the sale's month is locked. A payout your agent recorded before you switched booking on is not booked again.

If somebody recorded a sale without that ID, as a journal or as a receipt on an invoice, Pantry names the entry that looks the same and waits. Say whether they are the same money. If they are, the entry you recorded stays and Pantry adds only what it lacks, such as the fee. If they are not, both stay. A refund follows the answer given for its sale. The same question appears when Pantry booked the sale first and somebody recorded it afterwards. To take back a "same" answer, reverse the entry Pantry added.

Pantry compares single entries within five days of the Stripe date, for the full amount or the amount after the fee. It does not recognize one journal that covers several sales. Reverse such a journal and let Pantry book the sales. Pantry does not know the tax in a payment link sale, so check it before you file.

### Changes and corrections

When an invoice is paid another way, credited or voided while a customer still has its Stripe page open, Pantry ends that page. If Stripe cannot be reached, Pantry tries again on its next check. When Stripe refuses a refund, it is marked failed and the customer’s balance is free to use again. When Stripe’s answer to a refund is lost, the refund stays pending and Pantry looks for it at Stripe on each check. It never asks for the refund again by itself.

A refund made in the Stripe dashboard reaches its invoice by itself. If somebody has already recorded a refund of the same amount for that payment or invoice, Pantry waits and asks the owner. The question is under **Settings → Online payments (Stripe)**, in **Payment comparison**. If it is that refund, the one in the books stays and takes Stripe's ID. If it is another one, Pantry books it as well.

Once a day Pantry compares what it knows with Stripe's own list of payment events and takes in what it missed. An event that needs somebody stays listed in **Payment comparison** with its reason. Pantry tries it again on each check, and the next day's comparison goes on without it.

Payouts are read every few hours and when you choose **Read payouts now**. Manual, unsupported and non-USD movements remain named items for review. Stripe in Pantry is US-dollar only: it connects only to books kept in USD. For books in another currency, or another card processor, a signed agent can [explain each payout](/docs/agent-work#explain-card-payouts) from the processor's own lines.

## Gusto payroll

1. Under **Settings → Payroll (Gusto)**, choose **Connect Gusto**, sign in to Gusto as a company admin and choose the company.
2. Back in Pantry, choose the bank account Gusto debits (it is chosen for you when you have one) and the first check date to post.

Each processed payroll posts as one balanced entry on its check date: gross wages to **Wages and salaries**, the employer's taxes to **Payroll taxes**, company benefit contributions and reimbursements to their expense accounts; out of the bank, Gusto's net pay debit and its tax debit (the taxes withheld from employees and the employer's taxes, each on its own line); and what you still owe others (paper checks, benefit and other deductions) to **Payroll liabilities**. Pantry matches the entry to Gusto's debits when they arrive, whether Gusto took them as one debit or one per kind. A payroll whose totals do not add up, or whose month is locked, waits for you with the reason. If you post it by hand, choose **Already posted by hand** beside that entry under **Settings → Payroll (Gusto)**, and the payroll is tied to it. When Gusto's totals are right later and the books hold an entry like the payroll, Pantry asks before it posts: name the entry, or choose **Post it now**. Reversing the entry that records a payroll asks again.

Each reading also compares the payrolls already posted with Gusto. When one changed there, or Gusto no longer lists it, Pantry leaves the entry as it is and shows both figures under **Payroll (Gusto)**, in the daily checks and at year-end. If Gusto is right, reverse the entry and choose **Post it now**; for a cancelled payroll the reversal is all. If the entry is right, choose **Keep this entry as it is**. Payrolls entered in Gusto only for its records (external payrolls) are not posted.

Gusto works through a Gusto developer app of your own, separate from your payroll account. Until it is set up, the **Payroll (Gusto)** card says so and shows the steps, with your Pantry's redirect address filled in; they are also in [Connections and keys](/docs/connections#payroll-gusto).

## On RER Managed

RER Managed installations cannot reach Stripe or Gusto until RER adds a relay for provider connections, and both cards say so in one line. A self-hosted Pantry connects them today.
