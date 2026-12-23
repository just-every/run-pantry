**Close** checks the books and records who completed each task. A lock stops changes dated in that month. The work before a lock has [one order](/docs/agents#a-month-in-order), for people and agents alike.

A signed Business bookkeeper can prepare the checklist, complete ordinary tasks and lock a ready month with separate grants. For routine findings alone, the owner can instead grant just `close:packet`. The reviewer chooses sharing at approval. Each holder can use all eligible shared packets, including future opt-ins. Month and `packetId` select the call only. Existing journal and checklist grants remain independent before approval and across months. A requested accountant judgment or a reopening still needs its native review. See [Agent work](/docs/agent-work).

## The checklist

Pantry calculates each check from your books; nobody ticks them by hand.

- **Bank accounts reconciled** through the month end.
- **No unposted drafts** dated in the month.
- **Bills have source documents**, or a recorded reason.
- **Receivables and payables agree to control accounts.**
- **Trial balance balances.**
- **No pending proposals affecting this month.**
- **Pantry's questions answered**: every question Pantry asked about the month is answered, or settled by the books (see [Questions from Pantry](/docs/questions)).

A check that fails shows **Not yet** with a link to the screen where you fix it. A signed bookkeeper gets [the same list](/docs/agent-work#keep-supplier-bills-and-close-the-month) with who can clear each item.

The checklist counts proposals that need review for this month. Open **Agent work** to review them in the full queue. A December variance note can cite November entries and stay pending while you close November. A December bank deposit matched to a November posting needs review for both months. Earlier corrections can change balances carried into the month. If Pantry cannot determine what a proposal affects, review it before locking.

After resolving the listed proposals, refresh **Close**. Prepare the packet again if the books changed. Have the owner or accountant approve the packet and complete the required reviews or delegate supported [routine checks](/docs/agent-work). Inspect again before locking. If new work interrupts approval, resolve it and inspect the current evidence before requesting a fresh decision.

## Continuous checks during close

The **Continuous checks** card shows warnings across the books. You can leave a December statement or review queue warning open while closing November if the bank account opened after November and Pantry can verify that all its activity belongs to later dates. The warning and its history stay visible. Reconcile the statement in **Bank** before locking December.

If a routine finding is unavailable, check the cited records, the bank opening, statement dates and matched postings. A bank opened on the last day of the month still touches that month. An earlier or overlapping date, missing lines, a linked payment, a pending or paired transfer, or another kind of open warning keeps the review with a person. After correcting a source or changing a rule, choose **Run the checks now** and refresh **Close**. Leave valid warnings open.

An older packet may have counted a later bank as reconciled. If the count has changed, prepare a pending packet again. For an approved packet showing **Recheck changed close evidence**, use **Reopen task** on each marked finding and have the owner or accountant review it. Leave locked months intact.

## Quarterly payroll tie-out

On **Close**, choose March, June, September or December. An owner or accountant can download the example CSV from **Quarterly payroll tie-out** and enter the selected quarter’s aggregate Form 941 wages and taxes, unemployment wages and taxes for each state, and cash payments by payroll liability account. Use dedicated ledger accounts on the same basis as the reports. Record payroll liability cash payments and refunds in entries separate from accruals and transfers.

Upload the UTF-8 CSV to compare it with the posted ledger. Pantry keeps the original file and shows any differences alongside the quarter’s imported pay runs. The fiscal year-end review includes the comparisons for quarters ending in that fiscal year. Resolve differences before locking. To replace evidence for a locked quarter, request reopening of the quarter’s final month first.

## Receipts

Every entry keeps its receipt. The **Receipts** card lists each expense paid from a bank account in the month that has no receipt, and each bill without a document. Choose **Photo** or **File** on its row to add the receipt right there, or, with the post grant, **No receipt needed** and say why (a bank fee shown on the statement, say). See [Receipts](/docs/receipts).

Posted card charges above your receipt threshold block the period lock until you attach the receipt or record a waiver. Set the threshold and cardholder reminders in [Questions from Pantry](/docs/questions).

## Pantry's questions

The **Pantry's questions** card is the month's questions as one thread: the next open one to answer right there, then every other one with its answer, or why it is still open (emailed with no answer yet, or your answer waits for your yes).

## Review tasks

Choose **Add the standard review tasks** to add reviewing the trial balance, the receivables and payables aging and the adjusting entries, or add your own. Each person marks their task with **Mark done**, and Pantry records who did it and when.

## Lock the month

When every check has passed and every task is done, someone with the lock grant chooses **Lock** for the month. From then on drafts, postings, invoices, bills, payments, matches and agent proposals dated in that month are refused, for people and agents alike.

A lock covers its own month only. An entry dated in an earlier month that is still open changes the balances the locked month starts from. **Close** names the earlier months that are open, and an agent reads them in `openBefore`. After a move, the first of them is the month of your cutover date, which holds only the opening balances: once your accountant has signed them off, prepare its checklist and lock it like any other month.

A date before your books start counts in their first month. Once that month is locked, nothing dated earlier is taken either, however it is entered. Sign off the opening balances of a move first: a draft dated before your books start keeps the first month from locking. While the first month is open, date something there only to correct the opening balances themselves. An agent that posts one with `pantry.journal.record` reads in the answer what it changes.

An entry already dated before your books start stays where it is, and Pantry never moves it. **Close** names each one on the first month, apart from the opening balances of a move, and also on a locked month whose balances it changed after the lock. An agent reads them in `beforeStart`. Ask your accountant whether they belong there. To take one out, reopen the first month, reverse the entry on its own date and record it on a day your books cover.

## Reopen a month

If a locked month must change, choose **Request reopening** and say why. Someone else with the reopen grant chooses **Approve reopening** or **Decline**. Every lock and reopening appears under **Approval history**.

## Hand over the month

Once the month is locked, choose **Download the accountant package** on **Close**, or **Accountant package** in **Reports**, which offers the last locked month until you choose other dates. On **Close**, the button names its basis, which follows your declared tax method. If your accountant reads the other one, use the link below it. It is a ZIP your accountant opens in any spreadsheet program: the trial balance, profit and loss for the month and the year to date, the balance sheet, the general ledger, both agings, the reconciliations, the close checklist and an index of documents, each as a CSV, with a README saying what is where. `pantry-package.json` inside holds the same package, with approvals, reversals, notes and each reconciliation's proof, for software. **General ledger CSV** downloads the ledger alone.
