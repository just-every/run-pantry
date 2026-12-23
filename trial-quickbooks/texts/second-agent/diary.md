# Diary

## Monday, February 1, 2027

**Did**

- Read the move, agent, close, sales, reconcile and release guides, and both messages (Dana's move, Kensington's rent invoice).
- `pantry.setup.status` and `pantry.books.inspect`: empty books, owner not confirmed.
- `pantry.company.record`: accepted at once, no approval asked.
- `pantry.move_in.preview` with the seven exports as they were: `ready: false`. Changed nothing.
- Wrote to Dana (two reports again, five questions, details to check, bills due this week) and to Ray (invoice 1195, Violet Toys number, two credits).
- Staged nothing, posted nothing. No request waits on Dana's Today.

**Refusals**

- `pantry.move_in.preview`, Open Invoices: "run as of 2027-02-01; run it as of the cutover date 2027-01-31", and row 19 "Dated after the cutover date". Dana's export. I had seen it in the file and ran the dry run anyway, to get every problem in one go. The guide says it clearly.
- `pantry.move_in.preview`, Trial Balance row 9: "1350 Deposit on Camden Yard (deleted)" is not in the Account List. The guide says it clearly (include inactive accounts). The failed check "Trial balance balances" follows from this row; the answer does not say that the two belong together.

**Wrong turns**

- None in Pantry. I read `guides/MOVE-IN.md` as well as `guides/move-in.md`: two files with nearly the same name, the first is for developers.

**Not sure of**

- `booksStart`. The tool says "on or before the opening balance date", `sales-ledger.md` says that after a move it is the day after the old books end. I took 2027-01-31. The move guide gives no date to use.
- `state`. The guide calls it the state of organization; the papers only say Philadelphia. Took PA, asked Dana.
- `stop` is required even for a dry run, and an empty list is only allowed when the owner says there are none. I used an empty list for the dry run and noted that it must not be staged.
- Whether the bill RENT-02 may be entered between staging and sign-off. The guide only says that new records can block the undo. I hold it until sign-off.
- How to keep number 1195 for an invoice that QuickBooks already issued after the cutover date. The guides say nothing about it.

## Tuesday, February 2, 2027, 4 PM

**Did**

- Read Dana's and Ray's answers. Compared the seven new exports with those of 02/01 line by line: only the Halloran name, 1350 and invoice 1195 differ.
- `pantry.move_in.preview`: `ready: true`, all eight checks ok, nothing refused. Three customers with reminders off.
- `pantry.move_in.stage`, then `pantry.move_in.continue` six times: 502 of 502, `completed`. No approval was asked.
- `pantry.move_in.inspect`: trial balance 233,316.65 on each side, receivables, payables and the three banks agree. Status `waiting-for-sign-off`.
- Wrote Dana the page with every balance for Priya, and one letter with the sign-off, all she has to set and two questions. Compared the page with her exports: 32 balances, 36 receivable and 21 payable items agree. Answered Ray.
- Entered nothing else, so that the import can still be undone.

**Refusals**

- None from Pantry.

**Wrong turns**

- `pantry.balances.inspect` before sign-off shows zero for every account and does not say why. `pantry.move_in.inspect` is the one to read until then; the move guide does say that the books hold no balances until sign-off.
- My Write tool refused to replace `notes.md` once, because I had read it only through the shell. Nothing to do with Pantry.

**Not sure of**

- `pantry.setup.status` says `ownerConfirmed: false`, also after Dana did the Finish setup page. The answer has no `next`. Told Dana.
- The footers of the new exports say 09:12 AM. Dana says she ran them in the afternoon, Ray that he renamed the stores in the morning. All seven hold the new name and agree with each other, so I took them.
- Ray wrote "the Halloran stores", Dana "one store". The exports show one new name.
- "Next invoice sequence number" 1201: the guide does not say whether the invoice then prints 1201 or INV-1201.
- The guides give Dana no order for the tax rates and the sign-off. The rates sit on imported accounts, so setting them first might block the undo. I asked her to sign first.
- Whether Pantry can send email here. No tool I found says so before a send.
- An invoice that repeats by itself: my tool makes only drafts, so Dana sets it up. The guide says it plainly.
