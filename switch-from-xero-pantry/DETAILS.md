# A company moves from Xero to Pantry and lives on it for a month

Not for merge. An invented landscape gardener in New South Wales, all people invented, all addresses example.com. One company shows ways it can go, not a rate.

## Outcome

Yes: 33,470.50 from customers reached the bank and the right invoices, and March closed agreeing with the bank to the cent. Nothing was missed, doubled or lost in the books. Seven of 19 reminders to customers were untrue: four asked for money already on the bank, three gave the wrong number of days (mended).

## How it was tried

- The company: GST on the cash basis, 40 suppliers, a loan, a van in instalments, three monthly contracts, 11 customers owing money. Its old files carry a few years of mess: two suppliers under two names, a bill without a number, an overpayment, an open supplier credit, a cash deposit nobody knows, a contact with only a name.
- The helper was an agent that had never seen Pantry. It got the company's facts, the old files, the repository and the owner's sentences.
- **How the helper got in:** Pantry ran on the owner's computer from a normal build. The helper used the agent address on that computer through a small local door that signed its requests. The normal way, a key the owner makes for their own agent, was not part of this trial.
- Mail stopped at a stand-in at the network edge. The bank was a set of CSV files. The clock was moved forward by hand.
- The first helper was stopped right after it closed March. The way back was therefore read from the store and tried by hand, not by the helper, and `to-owner` has no message about it.
- A second fresh helper repeated the move with the untouched Xero files on the mended version. A third agent, seeing only the store, the bank files, the supplier mail and the mail that left, did the last count (COUNT.md).

### What is known about Xero's files, and what was assumed

Read: Xero's public OpenAPI file for the accounting API on GitHub (statuses, account types, fields). Refused by the network: Xero's help pages, developer site and price page, and the Australian tax office. So these are assumptions: the exact columns of the Australian exports, dates written day/month/year, the names of account types in the chart export, that credit notes stand in the invoice and bill exports, that an overpayment does not, and the layout of Account Transactions. Prices of Xero came from search results only and are not repeated here. Before promising anything on a public page, one real Australian export should be read.

## Coming from Xero

### The move

1. In Xero, set credits and overpayments off against their invoices, and stop the repeating invoices from the first day in Pantry.
2. Export contacts, chart of accounts, trial balance, sales invoices, bills and account transactions as of the last day.
3. Take the bank's statement for that day, and the last card statement.
4. The agent records the company, reads the files and shows what comes in, what stays behind and whether it agrees.
5. The owner compares and presses the sign-off. After that the move cannot be undone, only corrected.
6. The owner fills in the invoice template (business number, bank details) and sends one test invoice to themselves.
7. The agent adds the GST rate and loads the first bank file. The owner sets up the repeating invoices.
8. The owner says who gets reminders, and keeps Xero until the accountant accepts the first closed month.

### What does not come along

- Paid invoices and bills, and every month before the move: only the balances come.
- The files attached to invoices and bills, unless the Xero connection is used, which needs an online installation.
- Repeating invoices, quotes, drafts, bank rules, who asked for no reminders.
- The GST inside open invoices and bills. Pantry now names it for each payment; the agent adds it to the return by hand.
- An overpayment that was not set off in Xero first.

### What only the owner can do

Export from Xero, sign off the move, fill in the invoice template, set up and approve repeating invoices, approve mail to customers, answer Pantry's questions, download bank files, pay bills, lodge the BAS.

### Time

- Agent: 3 minutes and 6 Pantry calls for the move itself with the mended version (measured, second helper, Pantry already running). For the first helper only the file times are known: 37 minutes from its first message to the figures for March, the owner's part and the waiting included. Its installation and practice move before that were not timed.
- Owner: not measured. An estimate from the steps: 45 minutes for the move, then 15 to 20 minutes a week.

### The way back, tried once at the end of March

1. Close the month.
2. Download from Reports: trial balance, general ledger, customer and vendor balances, and the accountant package.
3. Download the invoice list, and the PDF of each invoice and attached file.
4. Turn off repeating invoices and reminders in Pantry before the other service starts.
5. Load accounts, contacts, balances of the last day, then only the open invoices and bills.
6. Set up repeating invoices again by hand; the bank files load as they came from the bank.

Files made and checked: 46 accounts; balances of 31 March, 563,187.96 on each side; 63 customers and suppliers; 6 open invoices, 12,498.00; 1 open bill, 660.00; all 69 entries (225 lines, both sides 667,742.95); 77 bank lines; 3 repeating invoices; 21 invoice PDFs; 25 attached files. Open items equal the control accounts, and each bank file adds up to the bank's closing balance. Loading them into another service was not tried.

What would be lost: who approved what, the reminders and mails as records, the link between a bank line and its entry, the no-reminder mark, and the questions with their answers. From before the move Pantry has nothing but balances, so the old Xero files must be kept in any case.

Pantry's prepared package for Xero refused: "Close 2027-02 before exporting this year". It needs a whole closed financial year, so in the first months it is no way back. The contact list has no download of its own here; that is being added in the change for companies that come from Wave.

## Where Xero is better

- Bank feeds from Australian banks. Pantry's feed is for US banks, so payments are known only when a file is loaded. This caused the four untrue reminders.
- The Activity Statement, made and lodged in one place. Pantry adds up GST and lodges nothing. It has no income tax instalments and no report on payments to subcontractors.
- Credit notes by mail, dates and words an Australian expects, the accountant's own login without extra set-up.
- History: every year in one place.

**Who should stay with Xero:** a company with employees in Australia, one that lodges its own BAS from the software, or one whose customers pay many small invoices, so that it depends on a daily bank feed. This company could move because it has few invoices, an accountant who lodges, and an owner willing to load a bank file every week. The honest advice for it is still: more hand work around GST and bank files than before.

## Stops, worst first

| # | What happened | Where | State |
|---|---|---|---|
| 1 | Dates 28/02/2027 refused; days 1 to 12 silently changed month | `src/pantry/cutover/report.ts`, `xero.ts` | mended, 9929eb0 |
| 2 | GST, wages and super accounts of an Australian chart refused, so no move | `src/pantry/cutover/xero.ts` | mended, 4b6808b |
| 3 | Open credit notes blocked the move; an overpayment gave a difference without a reason | same | mended, ade7eb0 |
| 4 | An approved invoice said "$5,500.00" instead of "A$5,500.00" when the approval was the first request after a start. For a company in euros it is the wrong currency | `src/pantry/agent-door/index.ts` | mended, d01c7cf |
| 5 | Customer and vendor balances left out everything that came with the move: ten customers who had paid or owed looked as if the company owed them money | `src/pantry/report-library/open-items.ts` | mended, 2ac13e2 |
| 6 | GST in moved-in invoices missing from the cash-basis return without a word | `src/pantry/tax-owed.ts` | mended, 58a8b2c: it is named, not added |
| 7 | Customers who had paid were reminded, because the bank file comes weekly | `src/pantry/delivery.ts` | not mended. Smallest cure: hold a due-day reminder when the bank account has no feed and its last statement ends before the due day, and tell the owner |
| 8 | Reminder said "7 days overdue" when it was 18, 21 and 26 | `src/pantry/delivery.ts` | mended, 4e874e0 |
| 9 | An approval request ran out after about half a day. The owner saw "Nothing is waiting for you" and a 5,500.00 invoice stayed unsent for a week | `src/modules/agent-door/approvals.ts:44`, `pages.ts:192` (shared) | not mended: shared code. The agent is told the time and did not pass it on; the owner's page shows nothing. Cure: list there what ran out |
| 10 | Phones, addresses and days to pay were left behind | `src/pantry/cutover/xero.ts` | mended, 889b0a2 |
| 11 | Invoice with GST headed "Invoice", credit headed "Credit" | `src/pantry/vat.ts` | mended, 26ec2c5 and 29148aa |
| 12 | A credit cannot be mailed to the customer | `src/pantry/delivery.ts` | not mended. Cure: let the invoice mail take a credit too |
| 13 | A statement that ends on the last day of the old books cannot carry an uncleared payment | `src/pantry/cutover` | mended in the change for companies from FreshBooks |
| 14 | Home showed no cash without a bank feed | `src/pantry/dashboard.ts` | mended, 11d1901 |
| 15 | Asked for papers of bills that came from Xero | `src/pantry/dashboard.ts`, `src/pantry/questions` | home mended, fe37562; the question mails are mended in the FreshBooks change |
| 16 | Asked for the receipt of a "13,518.73 charge" by a customer who had paid; it was the opening entry | `src/pantry/questions/run.ts` | mended in the change for companies from Wave |
| 17 | Contact with only a name read as a heading and dropped | `src/pantry/cutover/xero.ts` | mended, 3b0ebaf |
| 18 | The oldest debts get no reminder after the seventh day | reminder days in the settings | not mended; the owner can add days |

A real owner would still stumble over: the link in a mail, which opens only on the owner's computer until Pantry is online; US dates in mails and PDFs; the words "Accountant sign-off" for something the owner presses; receipts asked for loan and van instalments; moved-in invoices whose PDF says only "Opening balance imported from the previous system"; automatic invoices that leave just after midnight.

## Told to the owner, but not true or not complete

- "I can't add phone numbers, addresses or payment terms." True for the released version the helper read, no longer true after 889b0a2.
- Nothing was said about approval requests running out, until one had.
- "About $3,540 of GST" in the first week was about 20 too high.
- The first message said invoices are not mailed at all. That was true for the practice copy, not for the office copy used later.
- The GST quarter it gave, 4,767.16, is right. The table below says 4,763.06, because it was written before the 45.00 overpayment was set off in Xero; the last count agrees with the helper.

## What an agent can now do that it could not

Move an Australian Xero company from untouched files, with its credits, phones, addresses and terms; tell which GST a moved-in payment carries; mail an approved invoice in the right currency from a fresh start; read right customer and supplier balances after a move.

## Undo

Each cure is one commit without a migration; `git revert` takes it back. Before the sign-off a move can be undone from the Move in page. After it, only corrected.

Two things for whoever takes these: `delivery.ts` conflicts with the Wave change, and `dashboard.ts`, `delivery.ts` and `invoice-documents.ts` with the FreshBooks change. The first cure adds a test registration that 9851054 folds away again, so take that one along with it.

## The table, written before the helper started

See TABLE.md. Every weekly figure of the helper and of the owner's pages matched it to the cent.
