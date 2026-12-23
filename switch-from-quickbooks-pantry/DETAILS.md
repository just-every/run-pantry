# Coming from QuickBooks Online: one invented company, one month

The company got from its old records to money in the bank with the public pages only, and nothing was missed, doubled or lost in the books. Untrue mails did go out on the unmended version (see COUNT.md).

This is one company. It shows ways a move can go, not how often.

## Who and what

- A cleaning firm in Ohio, nine workers paid as contractors through an outside payroll service, two bank accounts and a card, 60 open customer bills, one owner, one accountant outside. All names and amounts are invented and all addresses end in example.com.
- The mess in the old records: two bills with one number, a bill without a number, sub-customers, a check never cashed, a payment the old books missed, a bank charge they missed, a bill a year old, missing tax IDs.
- The old service was a stand-in made of files. Intuit's help pages could not be opened from the test machine. The layout of sub-customers ("Customer:Project"), some column names and the way a card charge is signed in the reconciliation report are assumptions from general knowledge and the repository's own fixtures.
- The bank, the mail provider and the company's Business account were stand-ins at the edge of the network. The program was the production build, on a local worker and database.
- The helper was an agent that got the company's facts, the old files, the address of the public repository and the owner's own sentences. A second one repeated the move on the mended version, a third the weeks with the returned check, a fourth did the last count.

### How the helper was connected

The guides give an agent a way in through a company Business. There is no way in with a key the owner makes in Pantry alone. The shortest honest local step was a stand-in for that Business, which paired the installation, signed the policy and passed the calls on with a short-lived token. The helper got one address and no secret.

## Facts for a page

**The move, in steps**

1. Turn off the old service's recurring bills and its reminders.
2. Export seven reports as of the last day of a month: customers, vendors, account list, trial balance, general ledger, open invoices, unpaid bills. Take the last reconciliation report of each bank and card account with them.
3. Install Pantry, finish setup and connect the helper.
4. The helper previews the move. It names each check that fails and writes nothing.
5. Name the customers who must not get reminders. The helper stages the records.
6. The owner compares the staged trial balance with the old one and signs off.
7. The owner adds the state's sales tax code, the next bill number, the address and how to pay.
8. The helper loads the bank files since the cut-over, records what happened since, and sends the first bills.

**Does not come along:** paid bills as documents, attachments, recurring bills, reminders and who wants none, bank rules (a separate import), card and payroll connections, what an open bill was for, contractor totals before the switch, sales tax detail before the switch, tax IDs the export lacks.

**Only the owner can do:** finish setup, sign off the opening balances, make the sales tax code, set the next bill number and the bill template, change reminder settings, set up recurring bills (one by one, 42 here), give reasons for missing receipts at close, lock a month (unless the helper is granted it), download the package and the archive, make the backup.

**Minutes**

| | Agent, measured | Owner |
|---|---|---|
| Reading, trial run and answer to "what will change, what will it cost" | 5 | reading one page |
| Staging the books, questions, first bills | 9 | about 20 screens and fields (not timed) |
| The whole move again, mended version, second agent | 6 | the sign-off |
| Each week | 2 to 5 | sending the files and one message |
| Closing two months and the package | 4 | 6 reasons, 2 locks, 1 download |
| Taking everything out | 5 | one message |

**The way back, in steps**

1. Lock the last month and download the accountant package on the basis your accountant reads.
2. Ask the helper for the open bills, balances, customers, suppliers and every entry as CSV files.
3. Download Reports › Journal as CSV, your documents, and make the archive.
4. In the other service, enter the opening balances and the open bills. In QuickBooks, where the old books still are, enter only what happened since.
5. Compare the trial balance and the open bills with the last day in Pantry.
6. Turn off Pantry's reminders and disconnect the helper before the other service sends its first bill.

Tried once: 84 open bills, 45,049.04 owed by customers, 2,145.15 owed to suppliers and all 136 entries came out of the files the same when loaded into another bookkeeping program. It was not tried in QuickBooks itself. The going back would have been 43 bills, 21 payments, 24 supplier papers, 18 pay entries and 25 other entries, typed.

**Lost on the way back:** which mail went out and when, who approved and locked, the marks against the bank, documents as links to entries, the helper's connection.

## Where the old service is better

- Recurring bills run by themselves, and an accountant or helper can set them up. In Pantry the owner types each one, or asks the helper each month.
- A cash-basis profit for the year of the move. In Pantry money received on old open bills stays outside it, now with the amounts named.
- Bank feeds are part of the price. Pantry needs an account of its own for them, or a file a week, and with files a customer who has paid can still be reminded.
- It is run by someone else. Pantry on your own account means updates and backups are yours.

Honest advice is to stay for: a company that runs payroll inside QuickBooks; one with many recurring bills and nobody to ask each month; one that files on the cash basis and is in the middle of a year with many old open bills, unless its accountant agrees to add them; one that has no helper and no wish to look after a program.

## The stops, worst first

### Mended

| What the company met | Place | Commit subject |
|---|---|---|
| Reminders said a wrong number of days, or "due today" for a bill already late | `src/pantry/delivery.ts` | Reminders name the days that have really passed |
| Open bills of sub-customers were refused (8,669.89 of 36,528.96) | `src/pantry/cutover/report.ts`, `qbo.ts` | Open invoices of QuickBooks sub-customers come in |
| A check returned after its deposit was matched: two finished steps undone and a made-up entry of 903.00 in and out | `src/pantry/journal.ts`, `reconcile.ts` | A returned payment keeps the match of the day it cleared |
| The line that took it back was called money the books do not hold | `src/pantry/questions/recorded.ts` | The books recognise the line that took a cleared payment back |
| The card came in as an ordinary account and could not be matched to its statement | `src/pantry/cutover/qbo.ts`, `plan.ts` | A QuickBooks credit card comes in with its statement |
| A cash loss of 11,668.08 in a month with an accrual profit, without a word why | `src/pantry/basis.ts`, `reports.ts`, `package-files.ts` | The cash profit says what it leaves out after a move |
| The close page gave the cash package without saying so | `src/ui/close.tsx` | The close page says which basis its accountant package is on |
| 20 customers got a bill and a reminder within a minute | `src/pantry/delivery.ts` | A bill sent on its due date is not followed by a reminder the same hour |
| The owner was asked for the receipt of the opening entry, named after a customer | `src/pantry/receipts/attachments.ts` | Nobody is asked for a receipt for the opening balances |
| Moved bills called themselves the original | `src/pantry/customer-page.ts`, `delivery.ts` | A moved invoice no longer claims to be the original |
| "Everything is explained" before anything was checked | `src/ui/questions.tsx` | Questions says all is explained only after a check has looked |
| Overview had no cash figure over books that agree with the bank | `src/pantry/dashboard.ts`, `home.ts` | Overview shows cash from the matched statements when no bank feed reports |
| Money in and out counted moves between own accounts without saying so | `src/ui/home-figures.tsx` | Overview says that money in and out includes moves between own accounts |
| The owner's own pay was listed as an expense without a receipt | `src/pantry/receipts/attachments.ts` | An owner's own draw is not asked for a receipt |
| The setting for payment receipts promised more than it does | `src/ui/payment-notices.tsx` | Payment receipts: say which payments get one by themselves |

A returned payment whose match is later undone cannot be matched again, because a reversed entry is never a candidate. Undo the match only for a payment that was entered wrongly.

### Not mended

1. **Recurring bills.** No tool lets a helper make them, and the old service's recurring list is not read. Place: `src/pantry/recurring.ts` has the command, `src/pantry/agent-door/` has no tool for it. Smallest cure: one signed tool over `recurring.save` that makes drafts only, with its own grant; sending without approval stays with the owner.
2. **Cash basis in the year of the move.** Place: `src/pantry/basis.ts`. The export of open bills has no income account or tax. Smallest cure: read the income split and the tax of open bills from the general ledger that is already uploaded, and settle by it.
3. **No export for another service before a fiscal year is closed.** Place: `src/pantry/portability`. The helper had to rebuild the entries from reports, without their own descriptions. Smallest cure: allow any locked month as the end of the package, and say it is part of a year.
4. **What only the owner can do right after a move:** state tax code, next bill number, template, reminder days. Smallest cure: signed tools that prepare them, with the owner's approval.
5. **Opening bills are asked for their papers by mail from day one** and stop the first close, though the move cannot bring papers. Place: `src/pantry/questions/checks.ts`, `src/pantry/dashboard.ts` missingSources. Whether that is wanted is a policy choice, so it was left.
6. **The move takes 43 to 50 calls to continue**, and twice one of them ended with "its effect is unknown". Reading the record solved it both times. Place: `src/pantry/agent-door/move-in.ts:121`. Smallest cure: a larger step, and the state of the import in that answer.
7. **One pay report for nine contractors.** The report attaches to the first bill; on the other eight it is held as a duplicate for a person to decide. Smallest cure: let the same bytes support several bills of the same day when the sender says so.
8. **Money in with part of it for an expense account** (a customer adding the bank's 12.00 fee) needs a separate entry before the match. A person can file it on the page; the helper's tool takes only income accounts for money in: `src/pantry/agent-door/banking.ts:71`.
9. **The sign-off is called "Accountant sign-off"** also when the owner presses it, and shows counts, not balances. Place: `src/ui/move-in.tsx`.
10. **The permission form stands above the questions** on the questions page, so an owner sees grants before the question the mail was about. Place: `src/ui/questions.tsx`.
11. **Locked months still say "missing source documents"** under Needs attention. Place: `src/pantry/dashboard.ts` missingSources.
12. **A duplicate bill number is shown to the customer** as "2988 · Harbor View Dental Lab". Place: `src/pantry/cutover/`.
13. **Installing as root stops** with "cached Node runtime is unsafe or incomplete". Place: shared tool, `@runeditrun/rer/cli/node-runtime-download.mjs:18` and `node-runtime-cache.mjs:20,35,65`.
14. **Xero cards** still come in as an ordinary account: `src/pantry/cutover/xero.ts:20`. Not met by this company.
15. **A reminder that a person moved to a text message** still goes on the due day of a bill sent that day: `src/pantry/texting/scheduler.ts:25`. Not met by this company.

## Told to the owner, and not true

By the program (unmended):
- "Do you have the receipt for the 24,387.48 charge" by a customer: there was no charge.
- November was a cash loss of 11,668.08: it left out the money received and paid on old bills.
- "All explained" and "No feed balance yet, 0 of 2 accounts reporting".

By the helper, corrected by itself in a later message:
- 21 office bills of about 18,067 were due. It was 20 bills and 17,680.42 once the owner had said what had changed.
- October could not be closed before the card's statement of 22 November. It could.
- The rent bill was one of the first three questions. It was another bill.

By the helper, a guess that did not hold: about 7,000 profit for November, marked as a rough guess. It was 8,351.77 without the December rent, 7,401.77 with it.

## What a helper can do now that it could not

- Bring in open bills of sub-customers, and a card with its statement, without editing the exports.
- Record a returned check in one step, with the earlier statement left finished, and be pointed to the line it belongs to.
- Read how much of the money received and paid the cash profit leaves out, and say so to the owner or the accountant.

## Undo

Each mending is one commit. Tried one by one: ten of the fifteen go back alone with `git revert` and nothing to settle by hand. Four stop only on a test file they share (`tests/api/move-in-week.mjs`, `tests/api/reminders-journey.mjs`), where the later test steps follow the earlier ones. The one about moves between own accounts stops in `src/ui/home-figures.tsx`, because the cash line above it changed later. Taken alone onto the base, ten apply as they are and five stop, on the same test files and that same page. In the order of the branch all apply.

By meaning, "The books recognise the line that took a cleared payment back" needs "A returned payment keeps the match of the day it cleared". No database change, no dependency change.

A payment reversed under the new rule stays correct when the change is taken back: it is an ordinary reversal, matched to the line that took the money.

## Not tried

- A real QuickBooks account, a real bank, a real mail provider, real delivery. A provider's acceptance is not delivery.
- The import into QuickBooks on the way back.
- The accountant's own sign-in. The package was downloaded and read, not opened by an accountant.
- Card payments by customers, payment by link, text messages, a bank feed, hosting on a real cloud account, backup and restore.
- 1099 forms, year end, the October sales tax return itself.
- The PDF preview on a printer. The page opened; the browser used here cannot show it.
