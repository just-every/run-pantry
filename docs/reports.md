**Reports** reads one set of books in several ways: the trial balance, general ledger, profit and loss, balance sheet, cash flow, receivables and payables aging, sales tax by state sales by customer, expenses by vendor and 1099 contractors. Every report is calculated from posted lines when you open it; nothing is typed in as a total.

## Every figure opens to its records

On the **Profit and loss**, **Balance sheet** and **Trial balance**, choose an account amount or total. On the **General ledger**, choose a debit, credit, opening, running or closing balance. Pantry lists the lines behind it: the date, the invoice, bill, payment or journal entry it came from, the documents attached, and the bank statement lines it was matched to. The list adds up to the figure, and the page says so. Choose a record to open it with its lines, journal entry, payments, documents and statement lines, and use the trail at the top to go back to the figure or the report. The address of each step can be bookmarked or sent to your accountant.

## Cash or accrual, one switch

Pantry keeps accrual books. The **Cash** and **Accrual** switch on the trial balance, general ledger, profit and loss, balance sheet, sales by customer, expenses by vendor and sales tax report changes only how the books are read; the ledger never changes. Reports and API requests without an explicit basis open on the tax method declared in the business settings (accrual when undeclared). An explicit basis always wins.

On the cash basis:

- an invoice counts as income when it is paid, and a bill counts as an expense when it is paid;
- a partial payment counts in proportion across the document's lines, tax included, so a fully paid invoice always counts exactly its lines;
- a credit applied to an invoice settles that share of both, and a reversed payment takes its share back out on the reversal date;
- unpaid invoices and bills, and the sales tax on them, stay off the balance sheet. Money received or paid but not yet applied stays in receivables or payables;
- payments, bank items, journal entries and opening balances read the same on both bases. An invoice, bill or credit moved in open from another system counts when it is paid too, once Pantry knows [what it is made of](/docs/move-in#tax-inside-open-invoices-and-bills). Until then it stays at its opening value and a cash profit does not count its payments. The report, its downloads and the accountant package then say how much was received and paid for such items in their dates.

The cash profit and loss ends with a bridge from accrual net income to cash net income. Download PDF or CSV on any financial report; every PDF page repeats its basis and range. Customer sales and vendor expenses include an Unassigned row for direct postings without a matching counterparty, so their totals agree with the P&L. Every financial report, the general ledger CSV (a **Basis** column, and `-cash` in the file name) and the accountant package name their basis.

### A worked example

October 2026 for a New York design studio:

| Record | Amount |
| --- | --- |
| INV-0001, Oct 5: website design $600.00 taxed at 8.875% ($53.25), brand workshop $400.00 exempt | $1,053.25 |
| Payment on INV-0001, Oct 20 | $500.00 |
| INV-0002, Oct 10: retainer, exempt, paid Nov 5 | $2,000.00 |
| Bill BL-1042, Oct 2: software, paid by check Oct 15 | $640.00 |
| Bill R-1026, Oct 1: rent, unpaid | $1,300.00 |
| Bank fee journal, Oct 31 | $12.00 |

**Accrual, October:** income $600.00 + $2,000.00 (service) + $400.00 (workshop) = $3,000.00; expenses $1,300.00 + $640.00 + $12.00 = $1,952.00; net income **$1,048.00**.

**Cash, October:** the $500.00 payment covers 500.00 / 1,053.25 of INV-0001. Each line's exact share is design 600.00 × 500 / 1,053.25 = 284.8326, tax 53.25 × 500 / 1,053.25 = 25.2789 and workshop 400.00 × 500 / 1,053.25 = 189.8885. Rounded down they are 284.83, 25.27 and 189.88, which leaves 2 cents; they go to the largest remainders (tax .89, workshop .85), giving **$284.83 design, $25.28 tax and $189.89 workshop**, exactly $500.00. INV-0002 and the rent are unpaid and drop out. Income $284.83 + $189.89 = $474.72; expenses $640.00 + $12.00 = $652.00; net income **−$177.28**.

The bridge: accrual $1,048.00 − invoices and bills recorded in October ($3,000.00 − $1,940.00 = $1,060.00) + their shares paid in October ($474.72 − $640.00 = −$165.28) = **−$177.28**.

The balance sheet at October 31: on the accrual basis receivables are $2,553.25, payables $1,300.00 and sales tax $53.25; on the cash basis receivables and payables are $0.00 and sales tax is $25.28, with $9,848.00 in the bank either way. November's cash report counts the rest of INV-0001 when its $553.25 arrives (design $315.17, tax $27.97, workshop $210.11, so each line totals exactly its invoice amount) and INV-0002 in full.

## Sales tax by state

**Sales tax by state** lists, for the dates you choose, each state and each tax code in it with taxable sales, tax charged on invoices (less credits), tax collected from customers in the period and tax owed. On the accrual basis tax is owed when an invoice is issued; on the cash basis when the customer pays. Exempt sales are shown on their own line. The report ties to the ledger: for each sales tax liability account it shows the opening balance, the tax from invoices and credits (which must equal the tax owed above), payments to the state and other entries, and the closing balance.

Each tax code belongs to a state, set when you add it under **Books › Sales tax**; codes made before this report start in the business's own state and can be moved. Pantry uses the rates you enter and files no returns.

## VAT and GST for a period

With a [VAT or GST code](/docs/sales-and-bills#charge-vat-or-gst) in the books, **Sales tax by state** opens with what the period owes: tax on sales, plus any reverse charge due, less tax on purchases. Below zero, the tax office owes the business. Open **entries behind these figures** to see every invoice, credit, refund, bill and journal line that counts.

The figures follow the report's basis. On the accrual basis, sales count when issued and purchases when billed. On the cash basis both count as they are paid, in proportion for a part payment. Some schemes count sales when paid and purchases when billed: choose that under **Count purchases**.

Corrections count once, in the period they are dated. On the accrual basis a credit lowers the tax on its issue date and a void on the void date; returning the money changes nothing more. On the cash basis a credit lowers the tax when it is set against an invoice or its money goes back, and voiding an unpaid invoice changes nothing. The period of the original sale stays as it was.

Open invoices, bills and credits brought in from earlier books count on the cash basis as they are paid or used, once Pantry knows [what each is made of](/docs/move-in#tax-inside-open-invoices-and-bills). Until then the section lists the payments made on them in the period, because the tax inside those payments belongs to it and is in no figure here. On the accrual basis their tax belongs to the earlier product's report. The ledger tie shows tax held in the opening balances, and tax on a bad debt, as other entries of the cash basis only.

The **Tax on sales, all codes** figure lower on the page counts sales only. When you have VAT or GST codes, the amount the business owes is the one in the VAT and GST section, after tax on purchases.

Tax booked by a journal counts when its line has [a tax code](/docs/journals#tax-inside-an-entry). It counts on the entry date on both bases.

Read **Not in these figures** before you use them. It names sales marked exempt without a code, bills with no code, card processor fees with no code, expenses recorded without a bill and bills still waiting to be posted. A processor may charge VAT or GST inside its fees: check its tax invoice. The tie to the ledger shows other entries on the tax account, such as a payment to the tax office or [a journal posted without a code](/docs/journals#count-tax-posted-without-a-code).

These are the books' figures, not a tax return. Pantry does not work out bad-debt relief, partial recovery, thresholds, return boxes or your country's rounding rules, and it files nothing. Your accountant decides what to file.

## 1099 contractors

Mark a vendor you pay for services as a **1099 contractor** and keep its W-9 details: legal name, TIN and address. Ordinary views show only the last four TIN digits. TINs are encrypted with a vendor-specific purpose under the installation session secret; existing stored digits are upgraded before Pantry serves data. The owner or an unmasked accountant can confirm sign-in by email in the same browser and reveal the TIN within five minutes; the display hides after thirty seconds.

For each calendar year Pantry totals what you paid each contractor:

- The vendor's assigned box counts check, ACH, wire and cash payments;
- card and payment-network payments (such as PayPal) are left out, because the processor reports them on Form 1099-K;
- reversed payments are left out;
- a payment whose method was never recorded is shown apart until you set it; record the method when you record a payment.

A contractor at or over its threshold is flagged as the year goes on. The general threshold is $600 for payments made in 2025 and earlier, $2,000 in 2026 and $2,100 in 2027. The threshold for 1099-MISC box 10 attorney gross proceeds is $600. Unmarked vendors who reach their assigned box threshold by check, ACH, wire or cash appear for classification review.

After December 31, **1099-NEC forms** lists each form's recipient, box 1 and box 4 ($0.00). **1099-MISC forms** lists rents in box 1, other income in box 3 and attorney gross proceeds in box 10, with each recipient's W-9 certification status in Pantry. Assign one box to each vendor in Contacts. The owner or someone with the posting grant can download masked CSVs for both forms and PDF and Excel copies for NEC. A role set to mask TINs reads the report with the TIN hidden and asks the owner for these files and the contractor review files, which carry the last four digits. Full-TIN downloads require an owner or an unmasked accountant to confirm sign-in by email in the same browser within five minutes. Downloads are recorded in the activity log with the tax identities omitted. Missing filing details and backup-withholding flags hold the forms and appear in fiscal year-end readiness. Resolve unknown payment methods for supported MISC boxes before downloading the MISC CSV.

Use the CSV as a filing worksheet for your accountant or filing service. Pantry's books restore from a `.rer` archive. The CSV remains a report for the tax year. In a restored installation with a different encryption secret, re-enter the full TIN from the W-9 before requesting an unmasked download. A leading apostrophe in protected CSV text keeps spreadsheets from interpreting the text as a formula.

## Statement of cash flows

Choose **Cash flow** on Reports and set any From and To dates. The indirect statement starts from accrual net income, adjusts for changes in working capital and noncash activity, then shows investing and financing. Its net change equals closing cash less opening cash on the balance sheet. Opening cash is the day before From. Transfers between cash accounts have no net effect; entries with no net cash are excluded from investing and financing and shown as noncash adjustments where needed.

Cash defaults to asset accounts with the bank role; other assets default to investing, equity and other liabilities to financing, and the remaining accounts to operating. Under **Cash-flow account classes**, an accountant or another person allowed to record can change those classes, including identifying cash equivalents. Classes apply to all periods; income and expenses always start in net income, with classified cash activity moved to its chosen section.

Choose any amount, including a section total, net change or cash balance, to see its contributing ledger entries. Open an entry to see its accounts and linked evidence. **Cash-flow CSV** exports the selected range; the monthly accountant package also includes the statement in JSON and as `cash-flow.csv`. The statement uses the indirect method regardless of the basis selected for other reports.


From **Close → Fiscal year-end**, choose the calendar year in which the fiscal year ends. Review calculated earnings on both sides of the year boundary, the current 1099 readiness and recorded Gusto totals, and every monthly close. In **Books → Journal entries**, flag an adjusting draft and date it at fiscal year end; its designation is reviewed with the exact draft and cannot change once posted. The year-end view lists the posted adjustments and downloads their PDF. Complete the final month’s 1099 and payroll review tasks, resolve all monthly checks, then lock the fiscal year to lock all twelve months together. Reopen a month through the existing request/approval path if it needs correction. These checks use Pantry’s records and do not certify external payroll or tax filings.

## Source evidence and downloads

On a P&L or balance-sheet figure, **Export source lines CSV** downloads the same rows and signed integer-cent amounts as the screen, with the figure total, basis, range and report context. On a native bill, invoice, payment or journal record, **Export record JSON** includes its entries, links, documents, bank lines, exact approvals, audit history and retained provider event IDs. These reads use the same financial permissions as the report. No provider event is claimed when none is linked.

Follow **Linked records** from a bill to its payment and bank evidence. Approvals include the revision, decision, actor and note; audit details retain the approval actually relied on. Stripe checkout/balance transactions/payouts, Gusto payroll and matched Plaid feed transactions show the provider evidence Pantry retained, rather than claiming a fresh provider validation.

Trial-balance source lists explain each net debit or credit balance, not gross turnover. Their debit and credit totals contain only the accounts contributing to that side. General-ledger running balances include opening activity and stop at the selected row in the report's own order; opening and closing balances include all earlier activity. Cash settlements keep the original document and the payment or credit that settled it.

On a cash-flow contribution, **Export source lines CSV** downloads its signed contribution amounts, source transactions, documents and bank evidence. Opening cash includes all posted cash activity through the day before From; closing cash includes all activity through To. The export stays labeled indirect method with accrual starting income even if Cash is selected elsewhere.

On a custom figure or operand, **Export figure JSON** downloads the value, units, exact intermediate value when applicable, formula and operand links. An additive source operand also offers **Export source lines CSV**; derived ratios and percentages retain their operand explanation rather than claiming their source amounts add to a ratio. The saved definition's filters, revision, basis, range and selected operand accompany record links and record JSON. **Back to the figure** returns to that operand; every read and export rechecks the current report access.

Sales by customer, sales by item and expenses by vendor amounts open to exactly the ledger lines each row grouped, Unassigned included. With comparison, month, quarter, year-to-date or customer columns, every cell opens for its own column's range; a change cell lists the current column's lines and, negated, the prior column's, and a change % cell shows its two operands and the rule (change over the absolute prior value, rounded half away from zero to two places, undefined when the prior value is zero), downloaded as figure JSON. The four lines of the cash bridge open to accrual net income, the income and expense lines of documents recorded in the range, the shares of them settled in the range, and cash net income. On **Budget versus actual**, a budget figure lists the plan's account/month cells with the days of each month the range covers, an actual its posted lines on the selected basis, a variance both, and a variance % its operands. On **1099 contractors**, box 1, card and network, unrecorded and reversed amounts list the year's payments that make them, on the payment basis. Each of these keeps its columns, budget or tax year in the address, its record links and its exports.

On **Receivables aging** and **Payables aging**, an item's open amount lists its original amount and each payment or credit applied by the as-of date; a bucket or the total lists its open items; the money received or credited but not yet applied lists those payments and credits less their applications; and the control account balance lists its posted lines. On **Sales tax by state**, each code, state and all-states figure lists the invoice and credit lines (accrual) or the settled shares (cash) it adds up; when early-payment discounts were taken, the tax-kept, tax-reduced and tax-reduced-amount columns appear and open to the discount credits, each linked to the invoice it discounts; the tie to the ledger opens to the liability account's postings. Every money cell and total in the everyday library opens to its lines, payments or open items; on reconciliation reports the statement balances open to the statement and the book, outstanding and cleared figures to the bank account's postings through the statement end date.

Every figure on every report opens this way. A report added later carries the same obligation before it ships.

## When an application counts in aging

A payment or credit affects its control account on the posting date. Aging
keeps it unapplied until the allocation date and the bill or invoice date
have both arrived. For an imported opening, the accepted cutover date also
has to arrive. Open the item amount to see the effective application date
and any earlier instruction date. Unapplied funds stay with their own
supplier or customer.

A reversal releases the amount on the reversal date. If a July payment
settled a bill in full and its reversal takes effect on August 1, another
full application can start August 1. A July replacement would count twice.
Pantry checks later settlements too when you backdate an application.

An **Overapplied** row retains the original total less every effective
application. Its signed balance is part of **Unaged**. Review the item
and its posted transactions before choosing a correction. A payment or
credit used beyond its amount, an unsupported link or an overapplied
item prevents agreement even if the totals match. Both signed aging reads
report these counts in `allocationExceptions` when present.

## Foreign amount worksheets

The owner retains a named-source, issue-date USD-per-unit rate and an optional override reason. A foreign original is confirmed only when its converted total exactly equals an existing native USD invoice or bill; approval limits and all current books remain USD. Worksheet currencies currently have two decimals: CAD, EUR, GBP, AUD, NZD and CHF. Rates have up to eight decimals; conversion rounds half up to USD cents once per document. Manually attested rates are not a live provider connection.

The owner or unrestricted accountant compares an entirely open original at another date's same-currency rate. Positive gain means a receivable increased in USD or a payable decreased. The retained comparison shows carrying USD, new USD, source, override, gain/loss and a next-day reversal date. It explicitly posts nothing and creates no accounting approval or journal. Partial native USD payments cannot establish foreign units remaining, so comparisons stop rather than infer them. Native document edits invalidate comparisons.

A bookkeeping agent can also [record bills and sales in another currency](/docs/agent-work#keep-bills-and-sales-in-another-currency), settle them in parts with their exchange gain or loss, and revalue what is open at month end. Those documents appear here with their rate and source. Receivables and payables aging show a month-end revaluation on its own row until it reverses.

A customer gets the invoice in the currency of the sale, by email, on its page and as a PDF. Foreign bank accounts, and settling a foreign amount from Pantry's own payment screen remain unimplemented under CURRENCY-001.
