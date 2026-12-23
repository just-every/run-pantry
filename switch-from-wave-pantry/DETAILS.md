# One invented company leaves Wave for Pantry: April 2027

Not for merge. A record of one trial. One company shows ways it can go, not a rate.

Larkspur Lane Photography is invented: one owner (Juno), 107 customers, three years in Wave without a reconciliation, private and business spending on one card. Bank, card, mail and Wave were stand-ins. A helper that had never seen Pantry got the company's facts, its old files, the address of the public repository and the owner's sentences, and nothing else.

**No page of Wave could be read.** The shapes of the Wave files, its fee of 2.9% plus 60 cents and the way its reminders and recurring invoices work are assumed from memory.

**How the helper was connected.** The guides have no way in without the Business service. The owner gave the helper the address of its Pantry's agent door and a signed grant made by a local stand-in for that service.

## Did it get there

The company got from its old records to money in the bank. The independent count (COUNT.md) found no bank or card line missed or doubled and no customer lost. April is closed and equals the bank. One customer was reminded three days after paying, and one invoice went out four days late.

| Day | Checking, bank = Pantry | Card owed, card = Pantry | Still owed by customers | Said to the owner |
| --- | ---: | ---: | ---: | --- |
| 31 Mar | 6,683.95 (Wave: 16,865.95) | 623.57 (Wave: 3,824.04) | 3,130.00, and 50.00 held for a customer | right |
| 7 Apr | 6,729.43 | 821.12 | 4,050.00 | right |
| 14 Apr | 8,795.86 | 432.05 | 1,050.00 | right |
| 21 Apr | 8,965.86 | 574.36 | 600.00 | right |
| 30 Apr | 7,603.86 | 720.44 | 725.00 | right |

Received in April: 5,300.00. Earned in April: 1,051.09 as billed, 3,896.09 by money moved. Earned in 2026: 23,400.22, where Wave said 18,518.83.

## Coming from Wave

1. Download Wave's customers, vendors, accounting transactions, trial balance and aged lists, and the bank's and card's own files.
2. Pick a day on which you know the bank's and the card's balance. Start from those, not from Wave's.
3. Let the agent compare Wave with the bank line by line and say what is wrong and why.
4. Decide what customers really owe, what they overpaid and which bills are open.
5. The agent lays the lists out as spreadsheet files and runs `pantry.move_in.preview`, then stages and continues.
6. Compare the opening amounts with the statements and sign off under **Tools → Move in from another product**.
7. Switch off recurring invoices and reminders in Wave. Set up the recurring ones and the reminder days in Pantry.
8. Load the bank and card files each week, record what they show, reconcile, and lock the month.

**Does not come along:** single payments and entries from before the start day, invoice PDFs, receipts, recurring invoices, reminder settings, card payment by Wave, invoice numbers, contact persons and city fields, supplier credits.

**Only the owner can do:** confirm the start figures and sign off, switch things off in Wave, approve each email to a customer, set up recurring invoices and reminder days, answer Pantry's questions, lock the month, settle tax with a preparer.

**Minutes:** the second helper moved the company in about 6 minutes of machine time. The owner's minutes were not measured, because scripts played the owner. The owner had 11 questions to answer, one sign-off, 6 approvals of invoice emails, and the settings above.

**The way back:** (1) download customers and vendors, (2) the invoice list and each PDF, (3) the general ledger, trial balance and both agings, (4) receipts and bills from Documents, (5) start the other product from the trial balance and add only what is still open, (6) switch off recurring invoices and reminders in Pantry before switching them on elsewhere. The helper's folder holds all of it except the PDFs. It was not loaded into another product.

## Where Wave is better

As remembered, not read. Wave takes card payments, emails invoices and fetches bank lines without anything to set up. In Pantry each of these needs an account of your own: Stripe, Cloudflare with a mail service, or a bank feed. **A company that sends a few invoices, is paid by card and has no agent or bookkeeper should stay with Wave** and reconcile there.

## The stops, worst first

| What happened | Place | Now |
| --- | --- | --- |
| The agent could stage a move only from the report files of QuickBooks or Xero. A company from Wave had no way in | `src/pantry/agent-door/move-in.ts` | `e57eafe`, `b23dd12` |
| The credit card could come in only as a bank account that is an asset | `src/pantry/cutover/spreadsheet.ts` | `29badcc` |
| A bank download that starts on the first of the month again could not be reconciled | `src/pantry/reconcile.ts` | `a19df3d` |
| Cash profit left out payments for invoices and bills moved in open, and did not say so: 326.09 shown, 2,820.00 net left out | `src/pantry/reports.ts`, `src/pantry/moved-in-cash.ts` | `e3ec4d3` says how much. The figure itself stays without them |
| A customer was reminded three days after paying, because the payment was not in the books yet | `docs/sales-and-bills.md` | `55c7b34` warns and says what to set. **It can still happen** between two bank files |
| An invoice email asked for the full amount after a credit | `src/pantry/delivery.ts` | `9e64bc2` for the email. The PDF still shows the amount as issued |
| A customer's overpayment could not come in as a credit | `src/pantry/cutover/spreadsheet.ts` | `9ade371` |
| Pantry asked for a receipt for the opening balances, and then gave an untrue reason for closing the question | `src/pantry/receipts/attachments.ts`, `src/pantry/questions/run.ts` | `0af6adc`, `6bd05a7` |
| The approval page for an invoice email showed no amount and no due date | `src/pantry/agent-door/sales.ts` | `6247256` |
| The bank's payment of the company's own card was offered as a question about a cost | `src/pantry/missing-costs.ts` | `ccbfb34` |
| No customer list to download, and no guide on leaving | `src/pantry/contact-list-export.ts`, `docs/backup.md` | `513a4a9`, `9d4d780` |
| The guides said nothing on private purchases, a payment less a card fee, invoice numbers, recurring invoices, a card file without a balance, and named a menu that does not exist | `docs/` | `7c056f2`, `2c5022e`, `f9b7e3c` |

## Not mended

| What | Place | Smallest cure |
| --- | --- | --- |
| No agent tool for recurring invoices, reminder days, sent reminders, Pantry's questions, exports, W-9 and 1099 marks | `src/pantry/agent-door/` | Read tools first, then a proposal the owner approves |
| No agent tool adds a receipt to a cost already recorded. The helper took the entry back and booked it again | `src/pantry/agent-door/costs.ts`, `corrections.ts` | A tool that attaches a source document to a posted entry |
| Costs booked from the statement are not counted for a 1099 | `src/pantry/agent-door/costs.ts` | Let a cost name its supplier |
| The first invoice is INV-0001, whatever the last number in Wave was | `src/pantry/invoice-templates.ts:50` | Ask for the next number in the move |
| An issued PDF keeps its first "Amount due" after a credit | `src/pantry/invoice-documents.ts:61` | Add the open amount when it is sent |
| QuickBooks and Xero cards come in as an ordinary liability, so they cannot take statements | `src/pantry/cutover/qbo.ts:21`, `xero.ts:20` | Give them the subtype the spreadsheet move now uses |
| "Accountant sign-off" puzzles an owner without an accountant | `src/ui/move-in.tsx` | "Sign off" |
| The Questions page opens with a form for agent permissions | `src/ui/agent-permissions.tsx:7` | Move it below the questions |
| An approval link opened after the session ended asks for sign-in first. In the trial the script that played the owner stopped there unnoticed, and the invoice was four days late. An owner could miss it in the same way | `src/modules/agent-door/` | Say on the sign-in page what waits. Shared code, not changed |
| After an approval expires, the page says to ask for a new request and the tool says only that it is not available | `src/modules/agent-door/answers.ts:57` | Say the same in both. Shared code, not changed |
| The profit PDF and CSV do not carry the note on moved-in payments | `src/pantry/report-export.ts` | Add the line |
| Supplier credits cannot come in from a spreadsheet. The move refuses and says why | `src/pantry/cutover/spreadsheet.ts` | A credit list for vendors |
| The hosting guide names no prices, and `docs/getting-started.md` shows `{{run.start}}` in the repository | `docs/hosting.md`, `docs/getting-started.md:4` | Name what each account costs. Fill in the command |

## Told to the owner and not true

- "Pantry on this computer can't send email." That was true of a plain local copy, but this one had mail connected and sent 7 invoices and 4 reminders. Never corrected.
- The reminder days were promised "while it is unpaid". Pantry knows a payment only once it is entered.
- "Nothing gets counted twice" with overlapping downloads was true, but those downloads could not be reconciled until `a19df3d`.
- The page behind the link in an invoice email does not open for customers of a copy on the owner's own computer.
- Pantry itself asked about "$623.57 Opening balances" as if it were a purchase.
- The second helper told the owner to look under **More**. The guides said so. It is **Tools**.

COUNT.md lists the smaller ones.

## What an agent can do now that it could not

Move a company in from any product's records, with overpayments and a credit card. Be told what stays behind before it starts. Reconcile overlapping downloads. Say what a cash profit leaves out.

## Repeated

A second fresh helper moved the company in again after the first cures: 154 of 154 records, all checks passed. On 14 April it reconciled two overlapping weeks of bank and card with no refusal, and gave the cash profit rightly as 2,506.09, using the new note.

## Not tried

Reading any page of Wave. A real Wave export. Pantry online, a real mail service, Stripe or a bank feed. Pairing with the real Business service. Loading the way-out folder into another product. Undoing the move after sign-off. A second month. A real person as the owner.

## Files here

COUNT.md is the independent count. SENT.md is what the mail stand-in received. `messages/` holds what the helpers wrote to the owner. WAY-OUT-README.txt describes the folder made for leaving.
