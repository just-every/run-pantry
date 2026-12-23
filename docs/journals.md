**Books** holds your chart of accounts, your journal and your sales tax codes. Posted entries never change: corrections are reversals, and both stay in the history.

## Prepare an entry

1. In **Books**, open **Journal entries** and choose **New journal entry**.
2. Enter the date and a description, then add lines with an account and a debit or credit. Cite a source document if there is one.
3. Choose **Save draft**. Pantry refuses an entry whose debits and credits do not balance.

Receivable, payable and other control accounts post only through invoices, bills and payments, so the subledgers always agree with them.

## Tax inside an entry

Use this for tax with no bill, invoice or sales receipt of its own, such as a staff expense claim or the day's cash takings. Put the tax on its own line, on the tax account. That line then asks for three things:

- **Tax code**: the rate, from the codes under **Books › Sales tax**.
- **Counts as**: tax on sales for tax you charged, or tax on purchases for tax you reclaim. A refund stays on the side of the sale or purchase it gives back.
- **Amount before tax**: only the part this tax belongs to. Leave out anything sold or bought without tax.

The [VAT and GST figures](/docs/reports#vat-and-gst-for-a-period) and the sales tax report count the line on the entry date, on the cash and accrual basis alike. A reversal takes it back on its own date. Use one line for each rate. A zero-rated or exempt amount has no tax line. Record a reverse charge as a bill.

Choose **Not in the tax reports** for money paid to or from the tax office. A line without a code still posts, and the reports list it as left out. Never add tax that a bill, invoice or sales receipt already carries, because it would count twice.

### Count tax posted without a code

The tax of an entry posted without a code can still count, also when its month is locked or the entry is matched to the bank. Prepare one entry in an open month with two lines on the same tax account and the same amount:

| Line | Debit | Credit | Tax code |
| --- | --- | --- | --- |
| Tax account | 55.30 | | Not in the tax reports |
| Tax account | | 55.30 | GST 10%, tax on sales, 553.00 before tax |

These lines count 55.30 of tax on sales. For tax on purchases, swap the debit and the credit. The balance stays the same, the locked month keeps its figures and the tax counts in the open month. Ask your accountant whether that is the right return for it. To undo it, reverse the entry.

## Post it

Someone other than the preparer, holding the post grant, opens the draft and chooses **Post entry**. Posting approves the exact version they reviewed: if anyone edits the draft first, the editor becomes its preparer and the approval has to be given again. The owner may post their own preparation.

The entry then shows **Debits** equal to **Credits**, who prepared it and who posted it.

## Correct a posted entry

Open the posted entry and choose **Reverse**, give the reversal a date and a reason, and choose **Post reversal**. Pantry posts the opposite entry, links the two both ways and keeps both in the ledger. Then prepare the correct entry as usual.

An issued invoice is corrected by a credit instead, as described in [Sales and bills](/docs/sales-and-bills). A posting already matched to a bank line must be unmatched first.

## Sales tax codes

Under **Sales tax**, someone with the post grant adds each rate your accountant confirms for your state, with the liability account it posts to. Pantry gives no tax advice and never assumes a rate.
