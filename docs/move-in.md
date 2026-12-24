Pantry's move-in kits bring your books across at a cutover date. From QuickBooks Online and Xero they read the product's own exports: the chart of accounts, customers and vendors, an accountant-approved trial balance, the open invoices and unpaid bills behind it, and a read-only history. From Xero, the files attached to those open invoices and bills come too. From any other product, such as Wave, FreshBooks or Zoho Books, the records come in as [spreadsheet lists](#from-wave-or-another-product) that you or your agent lay out.

Open **Move in from another product** under **Tools** and choose your old system.

For your own CSV or Excel files, choose the **Spreadsheet** tab. This tested route brings in lists and an opening, without claiming support for another provider's export package or API. A signed agent can write those lists from any other product's records and bring them in the same way: see [From a product other than QuickBooks Online or Xero](/docs/agents#from-a-product-other-than-quickbooks-online-or-xero).

## From Wave or another product

Pantry does not read the export files of other products. It takes their records as the [spreadsheet lists](#from-spreadsheets-templates-and-mappings) below. Your agent can lay them out and bring them in, or you can upload them under **Spreadsheet**. Past transactions do not come in, so keep the old files.

1. **Choose the last day in the old books.** The last day of a month is best, because your bank and card statements end on it too.
2. **Download everything you will want later.** Take all transactions, the customers and vendors, and the trial balance, unpaid invoices and unpaid bills as of that day. Take the year's profit and loss, and the PDFs and receipts you may need for tax.
3. **Chart of accounts.** If the old product exports no account list, take the names from its trial balance and give each a code. A bank account has type `asset` and role `bank`. A credit card has type `liability` and role `bank`, so its statements can be reconciled and it is not counted as cash. What you owe on the card is a credit in the trial balance and a negative statement balance.
4. **Open invoices and bills.** List only what is still owed. If the export has no due dates, read them on the invoices themselves. [From FreshBooks](#from-freshbooks) lists what to check in that product's reports.
5. **Opening trial balance.** The balances of that day. Receivables equal the open invoices, payables the open bills, and each bank or card account its statement.

Then read [what stays with the old product](#what-stays-with-the-old-product), payment links included, and [what only the owner sets](#what-only-the-owner-sets).

## Books nobody ever compared with the bank

The old balances are then what somebody typed, not what is there. A move does not need years of reconciling. It needs one day on which every figure is true.

- **Bank and cards:** open with the balance the bank's own statement shows on the last day. Enter that as the reconciled statement. Add **Not on that statement yet** only for a check or deposit you know is still on its way.
- **Customers and suppliers:** go through each old unpaid invoice and bill with the owner. It is still owed, already paid, or never was owed. Bring only what is still owed. If someone paid too much, list the difference as a negative amount under the old invoice number.
- **This year's income and costs:** take them from the bank and card statements, without private spending, transfers and card payments. A sole owner's own income tax is private spending too. Then add the open invoices you bring to income and the open bills to costs, because their later payment is not counted as income or cost again on the accrual basis. Tell the owner which part of the result is not paid yet. Bring only what you have checked.
- **The difference:** put what is left over in the owner's equity in one line, and keep a note of what it is made of: income counted twice, costs never entered, a payment never recorded.

Do not change the old books to make them agree. A tax return for an earlier year may rest on the wrong figures. Ask your accountant before you correct one. From the first day in Pantry, reconcile each statement as it arrives.

## QuickBooks Online bank rules

In QuickBooks Online, open **Rules** and choose **Export rules** from the **New rule** menu. In Pantry, open **Move in**, choose **QuickBooks Online**, and upload the rules workbook in **QuickBooks Online bank rules**. The importer reads the first worksheet of an `.xls` or `.xlsx` workbook, or a CSV saved from it, with **Rule Name**, **Rule Conditions** and **Rule Outputs** columns. A file can contain up to 50 rules and 2 MB.

Set up the destination categories, bank accounts and payees first. Pantry matches category names or account codes and bank accounts and payees by name. Choose **Preview bank rules** to see the rule order, matching conditions, categories, splits, payee, memo and mode. Pantry uses the export's priority when present and sheet order otherwise. It carries over supported percentage and fixed-amount splits. Auto-add rules retain their automatic mode. Rules without an auto-add flag are treated as suggestions. Bank-text matches use Pantry's bank-line description. The preview identifies unsupported fields and operations, such as rules that match any of several conditions, and missing or ambiguous destinations. Resolve each refused row and preview the file again before import.

Choose **Import rules disabled**. Uploading the same rules again leaves the existing rules in place, including any owner edits or enablement. In **Bank → Rules**, the owner can enable each rule individually. Automatic rules can then file new matching lines as they arrive, and suggestion rules still wait for review. Earlier lines remain available for review.

## From spreadsheets: templates and mappings

Use one file per list, with unique, nonempty headers in the first row. Download **template** beside each list; templates are CSV, and uploads accept CSV or `.xlsx`.

| Template | Fields |
| --- | --- |
| Customers | `externalId`, `name`, `email`, `termsDays`, `address` |
| Vendors | `externalId`, `name`, `email`, `termsDays`, `address` |
| Items | `externalId`, `name`, `kind`, `sku`, `description`, `rate`, `account`, `taxDecision`, `taxCode` |
| Chart of accounts | `externalId`, `name`, `code`, `type`, `subtype`, `description` |
| Open invoices | `externalId`, `number`, `party`, `date`, `due`, `open`, `original`, `account`, `taxDecision`, `currency`, `foreignOpen`, `rate`, `rateSource` |
| Open bills | `externalId`, `number`, `party`, `date`, `due`, `open`, `original`, `account`, `taxDecision`, `currency`, `foreignOpen`, `rate`, `rateSource` |
| Opening trial balance | `account`, `debit`, `credit`, `className`, `locationName`, `projectName` |

The customer list takes one `email` for each customer. When invoices go to a second person too, add that contact on the customer's page after the move, with the billing role.

Headers may use your own names. Open **Map … columns**, select a header for each field, then **Save … mapping**. Each list keeps its own editable mapping. Preview also saves the selected mappings. Optional fields may stay unmapped; a header cannot supply two fields. If a later file removes a saved header, map that field again.

Name each chart account, give it a code and choose `asset`, `liability`, `equity`, `income` or `expense`. Its role (`subtype`) is `other`, `bank`, `receivable`, `payable`, `tax` or `retained`. A credit card is a `liability` with the role `bank`. Account references can use a name or code. Items use `service` or `non-inventory`, an income account and a rate; choose `taxable` or `non-taxable` explicitly. A taxable item can name an active Pantry tax-code ID.

Open items name a customer or vendor and the appropriate receivable or payable account. Their open amount cannot exceed the original amount. In the open invoices, an amount below zero is money the customer still has with you: paid ahead, paid too much, or a credit they have not used. It arrives as a credit to set against their next invoice. The open bills take no amounts below zero. Choose `included` for tax already included in that opening amount, or `non-taxable`; Pantry does not charge the tax again. Write dates as `YYYY-MM-DD`. Books in US or Canadian dollars also read `MM/DD/YYYY`; other books refuse a date with slashes, because it can be read two ways. Amounts have at most two decimal places.

For an item in another currency, `open` and `original` stay in the book currency. `currency` is its three-letter code, `foreignOpen` what is left in that currency, `rate` the book currency for one unit of it on the cutover date, and `rateSource` where the rate comes from. Leave the four columns empty for the others.

Opening dimension columns are optional unless the account requires them. Enable the dimensions and create their active values in Pantry first. Separate rows can give one account different class/location/project amounts; bank and control tie-outs still use that account's combined opening.

## Spreadsheet limits and refusals

The page reads the first worksheet of an `.xlsx`; the API can select a named sheet. Replace formulas with values before uploading. Formula and Excel error cells are refused, and password-protected workbooks, legacy `.xls`, macros and external worksheet relationships are unsupported.

The implemented limits are 2,000,000 bytes per file, 10,000 data rows and 100 columns. Expanded workbook contents are limited to 12,000,000 bytes and 2,000 ZIP entries. The combined command request, including encoded workbook bytes, must fit within 8 MB. These are import limits, not a measured scale guarantee.

Set **Spreadsheet cutover date**, add the files and bank details, then choose **Preview spreadsheets**. The dry run writes no imported records. **Every row** shows its source file, row, values and ready, update, unchanged or refused result, with paging and filters. Refusals name duplicate or conflicting identities, unknown accounts, missing tax decisions, invalid dates/amounts, inactive or required opening dimensions, or an unbalanced opening.

Lists can move on their own. Open invoices or bills also need their opening trial balance. **Spreadsheet tie-outs** must show **All match**: the opening balances, accepted invoices equal receivables, accepted bills equal payables, bank openings equal the entered reconciled statements, and the control-account roles agree. Correct refused rows or explicitly choose **Leave … refused rows out of this import**. Leaving them out never overrides a failed tie-out. Changing files, mappings or relevant native records requires a fresh preview.

## Stage, re-import, undo and accept spreadsheets

Choose **Import spreadsheet records as staged** with the record grant. Pantry retains the original bytes, mapping and reviewed plan, and stages the records and opening draft. If interrupted, **Continue spreadsheet import** resumes the stored job; it does not start a second import. Refused rows remain listed in the outcome. Importing open items does not post them again on top of the opening trial balance.

Before sign-off, re-import updates records matched by external ID, or by name without an ID, case-insensitively. A stable external ID permits a rename. Invoices match by number; bills by vendor and number. Conflicting identities are refused. A changed financial opening needs the same cutover date and its full open-item lists; a lists-only update does not replace the opening.

Someone with the post grant can **Undo import** before acceptance. Undo restores exact previous values for updated records and removes newly imported ones. Undo newer imports first; native edits, postings or dependent records can refuse undo. Saved header mappings remain. **Continue undo** resumes a partially completed undo.

The owner, or someone with the post grant other than the importer, chooses **Accountant sign-off** after pending work finishes. Pantry rechecks the tie-outs, records approval and posts the opening. Undo and spreadsheet re-import are then refused; use normal accounting corrections.

Spreadsheets do not bring provider history or original attachments. Upload supporting files in **Documents**, and keep the old system's archive through the first accepted close. Generic XLSX support does not establish a real QuickBooks, Xero, FreshBooks or other provider migration, or support for its attachment ZIP.

## From FreshBooks

Follow the steps [for Wave or another product](#from-wave-or-another-product). Export, for the last day and in every currency you use: **Invoice Details**, **Accounts Aging**, **Credit Balance** and **Trial Balance**. Export your clients, bills and chart of accounts too.

Check these before the preview:

- **Currencies.** The reports show one currency at a time and hold no exchange rate. Add up the trial balances in your book currency with your accountant, and ask them for the rate of each open item in another currency.
- **What is still open.** Invoice Details shows when an invoice was paid in full, not how much is left of one paid in part. Take the open amount from Accounts Aging or from the invoice.
- **Money paid ahead.** Prepayments and unused credits belong in the open invoices, below zero.
- **Clients listed twice.** Archived clients are in the list too. Bring each customer once.
- **Addresses.** Put each customer's full postal address in `address`; invoices print it. Contacts, tax numbers and notes do not come along.
- **Unbilled time, projects, recurring invoices and retainers** do not come along. Bill the time in FreshBooks before the switch, or keep the time report and bill it from Pantry. Hours worked from the first day in Pantry go on its **Time** page. Do not type the old ones there as well as billing them from the report. Turn reminders off in FreshBooks, and open every recurring invoice there to see that it is off, also the small ones: one left on is sent once more. Pantry repeats an invoice only in your book currency, so one in another currency is issued by hand each time.

If you mean to end the subscription, save the reports, the invoices as PDF and the attachments first. Unbilled hours, old invoices and receipts can only be read there.

## From QuickBooks Online: seven reports

In QuickBooks Online, run each report for the cutover date, export it, and save each sheet as CSV without changing its values:

1. Account List
2. Customer Contact List
3. Vendor Contact List
4. Trial Balance, as of the cutover date
5. Open Invoices, as of the cutover date, grouped by customer
6. Unpaid Bills, as of the cutover date, grouped by vendor
7. General Ledger, for the history you want kept, grouped by account. This one is optional

Run them all in one sitting, and change nothing in QuickBooks, names included, until the opening balances are signed off. The lists carry no date: a customer renamed between two exports no longer matches their invoices, and Pantry refuses those.

Include inactive accounts in the Account List. A balance on an account that is not in the list is refused. QuickBooks marks an inactive account "(deleted)". It comes in with that name and its balance, so you need not make it active again.

Upload the files as QuickBooks wrote them. Pantry also brings in each contact's phone, address, extra emails and terms when the lists show them. Credit memos, payments not yet applied and vendor credits arrive as credits. An invoice or bill with no number, or a number used twice, comes in under a distinct number that the preview lists.

Open Invoices and Unpaid Bills must be run as of the same date as the Trial Balance. A report as of another date is refused.

Read [what stays with QuickBooks](#what-stays-with-the-old-product), payment links included, and [what only the owner sets](#what-only-the-owner-sets) before the first new invoice.

## From Xero: six exports

Export these from Xero on the cutover date, before you record anything dated later. Lists export as CSV; reports export to Excel, and you save the sheet as CSV without changing its values.

1. **Chart of accounts**: Accounting → Chart of accounts → Export.
2. **Contacts**: Contacts → All contacts → Export.
3. **Trial Balance**: Reports → Trial Balance, as at the cutover date.
4. **Sales invoices**: Sales → Invoices → All → Export.
5. **Bills**: Purchases → Bills → All → Export.
6. **Account Transactions**: Reports → Account Transactions, with your bank accounts selected, from the start of the month to the cutover date.

Pantry brings in the invoices and bills that were awaiting payment on the cutover date, at the amount still due. The others stay in Xero, and the preview counts each kind and says why: paid, draft, voided, dated after the cutover date, or a credit note already used. A contact becomes a customer or a vendor in Pantry the way Xero decides: by the invoices and bills that name it. A contact on neither is counted, so you can add it when you need it, unless you name it as a customer who wants no reminders. A credit note with credit left arrives as credit that the customer or supplier still holds. An overpayment or prepayment is in none of these exports: allocate or refund it in Xero first, or open items come to more than the trial balance and the import stops. The bank lines come in as read-only history. Pantry checks that each bank account's opening balance plus its lines reaches the trial balance.

## What stays with the old product

Whichever product you leave, its exports do not carry these.

- **Recurring items, reminders and automatic payments.** Turn them off in the old product before the switch, or a customer may be billed or chased twice. Set the recurring ones up again in Pantry before their next date. A signed agent can do it as drafts with `pantry.recurring.record`. A person sets up an invoice that should go out by itself, under **Sales & bills → Recurring**.
- **Payment links in invoices already sent.** They go on working in the old product. Money paid through one arrives through it, less its fee. Record the full amount as the payment and the difference as a fee. Before you close the old product or its payment service, make sure that no open invoice is still paid that way.
- **Which open invoices your customers have.** Pantry reminds nobody about an invoice that came in until somebody records that the customer has it. A signed agent does that with `pantry.invoice.delivered`, one invoice at a time.
- **Who wants no reminders.** Ask before you import. Type those customers' names, one per line, and Pantry keeps automatic reminders and payment receipts off for them.
- **Sales tax before the switch.** It arrives as one balance. File that period from the old product's sales tax report, then record the payment against the sales tax account. Pantry's own report starts the day after.
- **What an open invoice or bill was for.** Its open balance arrives in the opening balances. If you count tax when it is paid, Pantry also needs [what each one is made of](#tax-inside-open-invoices-and-bills). Keep the old product's invoice and bill details for your accountant.
- **1099 totals before the switch.** Pantry counts the contractor payments recorded here. Add the earlier part of the year from the old product.

### What only the owner sets

An agent has no tool for these. Set them before the first new invoice:

- **The next invoice number**, under **Sales & bills → Invoice templates → Next invoice sequence number**. Pantry's own invoices start at INV-0001. To go on from the old numbers, type the first unused one.
- **Your address and how customers pay you**, under **Sales & bills → Invoice templates**. Both start empty and are printed on every invoice.
- **US sales tax rates**, under **Books → Sales tax**, each with the account that holds the tax.
- **The reminder days**, under **Settings → Invoices and reminders**. Without a connected bank, a customer who has paid is still reminded until the payment is in Pantry. If you load the bank's file once a week, choose days that leave time for it, such as `8`.

### If you keep the old service too

You need not close it. You can run both for as long as you like. Decide which of the two bills each customer, sends reminders and takes automatic payments, so that nobody is asked or charged twice. If both keep the full books, enter everything dated after the cutover date in both and compare the two trial balances at each month end. Pantry reads nothing from the old service after the import, and changes nothing there.

## Tax inside open invoices and bills

This is for a business that counts VAT, GST or sales tax when it is paid, or reads its profit on the cash basis. If you count tax on the invoice date, the old books' return already had it and you can skip this. If you have not chosen a tax method in Pantry yet, decide it with your accountant. Until then Pantry shows the items and says so.

An opening balance is one amount per account, and an open item is one amount per document. Neither says how much of an invoice is tax, under which code, or which income it was. So Pantry cannot count the tax or the income when the invoice is paid until somebody says what it is made of. **Tax in the invoices and bills that came in open**, on the Move in page, lists every item and what is missing.

| Old product | What its files hold |
| --- | --- |
| Xero | The invoice and bill exports have a row per line with its account, amount, tax and tax rate name. Pantry reads them with the import. You only match each tax rate name to a tax code. A document whose lines do not add up to its total, or one in another currency, is listed and left for you. |
| QuickBooks Online | Open Invoices and Unpaid Bills hold the date, type, number, due date, amount and open balance, and nothing about tax or accounts. The General Ledger has the accounts and the tax of each document, without a tax code. When you bring it in, Pantry shows its lines beside the item. The tax code is on the invoice or bill itself, or in a detail report by tax rate if your country's edition has one. |
| Spreadsheets | The open invoices and open bills lists hold the open amount only. Take the rest from the invoice or bill. |

These columns come from the products' published layouts. None was checked against a real company's export, so compare the first few items with the documents.

1. **Set up your tax codes** under **Books → Sales tax**, if you have not yet.
2. **Match the old tax names** to them. One answer covers every item with that name.
3. **Say what the old returns counted.** If they counted tax when invoices were paid, the tax in these items is still to come. If they counted it on the invoice date, it is already filed: Pantry then keeps it out of every tax figure and counts only the income or cost.
4. **Add the lines that no file holds** from the invoice or bill: account, amount before tax, tax and tax code. Copy the tax. Nothing is worked out from a rate. The lines add up to what was open, or to the whole document if part was paid before the move.
5. **Leave out what nobody knows.** The item stays on the list, and the reports name each payment on it.

A signed agent does the same with `pantry.move_in.items` and `pantry.move_in.split`, and says where each line comes from.

From then on a payment, a part payment, a credit used, a refund and a reversed payment each count their share of the tax and of the income or cost on their own day. The last payment takes the rounding. A bad debt counts no tax as owed. The opening balances and the trial balance you signed stay as they are, and nothing changes on the accrual basis.

**If you moved in earlier**, add the lines now. An item that was paid in a month that has ended, or is locked, waits. So does every item once your first month is locked, because counting it changes the cash-basis balances of the locked months: leave it waiting to keep them. Pantry records no filed VAT or GST return, so it names those months and the owner or accountant decides: count the money when it was paid, which changes the tax and cash profit of those months, or count it from a day in an open month. Cash-basis balances from the last day in the old books on leave the open items out until they are paid, in either case. Compare them with any cash report you already gave away.

Two things stay with you: the tax on a bill under reverse charge, which Pantry does not take here, and any correction of a return already filed. Lines of an item in another currency are entered in that currency.

On a cash report by class, location or project, an item takes the tag its account had on the opening trial balance. Where that account came in under several, the item is unassigned.

## Bank balances

For each bank account on the trial balance, and any at zero with items still to clear, you also need its bank, its last four digits, and the date and balance of its last reconciled statement. Enter a credit card the same way, with what you owe as a negative balance, or add it under **Bank** after the move to load its statements.

If that statement ends before the cutover date, or a check has not cleared, paste the difference under **Not on that statement yet**: every payment and deposit the old books hold up to the cutover date that no reconciled statement shows. The reconciliation report lists them. The statement balance plus those items must equal the trial balance.

Each item then waits in Pantry under its own date and description. Import the next bank statement from the day after the reconciled one and match its lines to those items. Nothing is posted twice.

## Preview first

Add the files and the bank details and choose **Preview (dry run)**. Nothing is written. The preview shows:

- how many accounts, contacts and open items come across;
- every refused row, with its file, row and reason;
- the **Tie-outs**: the trial balance balances, open invoices equal receivables, unpaid bills equal payables, each bank balance equals its statement plus the items not on it yet, and there is one control account of each kind;
- **What will not come in, and why**.

If receivables differ from Xero's trial balance, an invoice was probably paid after the cutover date: Xero's export shows it as paid. Export again before recording later payments, or choose a later cutover date.

## Import as staged records

When every tie-out shows **All match** and no row is refused, choose **Import as staged records**. Pantry needs empty books for this.

The import writes the accounts, contacts, bank accounts, open items and the opening balances as a draft entry, and keeps the history read-only. Nothing posts yet. The page keeps what came in and what did not. A large import runs in steps. If it is interrupted, choose **Continue import** or undo it. No other import can start until then, and one that is part-way in or out cannot be signed off.

A signed agent can preview, stage, continue, undo, inspect and compare this import. See [Move a company in](/docs/agents#move-a-company-in). Sign-off stays with a person who did not run it.

While nothing has been posted or edited, someone with the post grant can choose **Undo import** to remove staged records and attachments carried directly from Xero. Independently reviewed archive originals remain in Pantry and return to the placement queue when their transaction is removed.

## If you had already switched

Once the import is staged, **If you had already switched** on the Move in page answers it for a past month. Nothing needs signing off first, and you can still undo the import. Export the General Ledger for the months you want to see.

Pantry takes each bank line of the old ledger through the bank rules set in Pantry today and shows it beside what your old books recorded: profit, bank balances, what customers owe, what you owe suppliers, tax, the lines Pantry would have filed by itself and the lines that would wait for a person. Every line is listed with its reason. Choose other days with **From** and **To**. A signed agent reads the same with `pantry.move_in.compare`, which leaves names and wording out so the answer can be passed on.

- **Unknown** means the files do not say. A dash means the records do not show which was better.
- Without the General Ledger only the closing balances are compared. Xero's export has no account for each bank line, so profit and the bookkeeper's choice stay unknown.
- The files hold your old books' words for each line, not the bank's. Your bank feed may match more or fewer lines.
- Nothing changes in Pantry or in the old books, and a month closed there stays as it was.

## Attachments from Xero

Xero's exports carry no files, so after a Xero import the page offers **Connect Xero**.

1. Xero asks you to choose the organization you moved from. Pantry asks only to read invoices and their attachments.
2. Choose **Carry attachments over**. Pantry finds each imported invoice and bill in Xero by its number (and vendor, for bills) and keeps each attached file byte for byte as a document on that record.
3. The table lists every file and whether it was kept. A file over Pantry's 1.5 MB limit for one document is listed and not carried; keep it from Xero. A record Xero cannot find by its number is listed too.
4. Choose **Disconnect Xero** when you are done. This ends Pantry's access at Xero.

Attachments on paid or voided documents stay in Xero, because those documents do not come in.

Carrying attachments needs a Xero app of your own, made with your Xero login. Until it is set up, the **Attachments from Xero** card says so and shows the steps; they are also in [Connections and keys](/docs/connections#attachments-xero).

On RER Managed, carrying attachments over from Xero is not available yet: a managed installation cannot reach Xero until RER adds a provider relay, and the page says so. Upload the files in **Documents** instead.

Review a separate attachment download in **Document archive originals**. Files with exact moved source identities can be linked; the rest wait for owner placement.

## Accountant sign-off

Sign-off is by someone with the post grant who did not run the import, or by the owner. The page lists every opening balance, with the open items and the bank statement behind it, to compare with the old trial balance. They choose **Accountant sign-off**. Pantry re-checks the tie-outs, records the approval and posts the opening balances, so Pantry's trial balance at the cutover date is the old system's, account by account. From then on, corrections are entries, never undo.

Credits that came in can be applied after sign-off, in **Sales & bills** or by a signed agent with `pantry.credit.apply`. Applying one moves no money and cannot be taken back. Pantry's refund steps need the sale behind a credit, so a moved credit cannot be refunded there: ask your accountant for the entry.

Keep your old system and its archive until your accountant accepts your first close in Pantry.


## Read a company from QuickBooks Online

On a self-hosted installation, the owner can use the advanced authenticated HTTP commands `move-in.qbo.connect` and `move-in.qbo.read` through the native command route. Set the installation’s own `QBO_CLIENT_ID` and `QBO_CLIENT_SECRET`; connect takes the authorized company ID, environment and Intuit refresh grant. Pantry verifies the selected company before permitting reads. The encrypted grant is excluded from book archives. `move-in.qbo.disconnect` forgets it; revoke the app in Intuit to invalidate authorization. A connection form, Pantry Connect and the browser OAuth callback remain unimplemented. The grant can permit writes, but these Pantry commands only read the company.

The reader pages through accounts, customers, vendors, invoices, bills and attachment inventory, and requests the accrual trial balance and general ledger. Its complete JSON snapshot enters `move-in.preview` as `files.apiSnapshot`, with a chosen history start, cutover date and independently reconciled bank details. The existing staged import, undo and sign-off apply. Current open balances must agree with the chosen trial balance; historical balances affected by later settlements are refused rather than guessed.

This remains a partial migration: history is reference data rather than replayed postings. Monthly comparisons, parallel-run detection, original downloads, reconciliation state, items, classes, locations, terms and tax-code replay are not implemented by this reader.

## Document archive originals

The owner can select a vendor ZIP or a JSON or CSV manifest with extracted originals. ZIPs support stored and deflated files, nested relative paths, and one embedded `manifest.json`, `attachments.json`, `documents.json` or CSV equivalent. Multiple embedded manifests require an explicit selection. Encrypted, corrupt or unsafe archives are refused. Each batch accepts at most 100 originals and 8 MB of original bytes.

A manifest can declare `provider`, `archiveKey` and `files`. Each file names its exact `path`, `sourceId` and optional `sourceSystem`, `transactionSourceId`, `kind` and `sha256`. Explicit QuickBooks attachment references and Xero invoice identities are also recognized. A path only locates bytes; filenames and party names never infer transaction links. Exact IDs are resolved against confirmed owner mappings and published moved history. Ambiguous and unknown identities stay visible for placement.

Preview the hashes and placement, then import the reviewed originals. The private journal preserves source IDs, original hashes, byte counts and mapping evidence. Owner placement can record the exact external source identity for subsequent archives. Originals are kept until owner deletion; undo detaches them from removed imported transactions. Restoring a book archive preserves these originals, mappings and the unplaced queue. Source-contact erasure retains original financial evidence until the owner confirms expiry. An original whose bytes were erased cannot be imported again under a new export identity.

## Export a closed year to another accounting system

Open **Export a closed year to another accounting system** under Move in. The owner or an accountant with unmasked access to all books can choose QuickBooks Online or Xero and a closed fiscal year. Review the manifest and download its ZIP. It includes provider CSV resources, native request templates, exact source records, posted history, trial balances, open balances and original documents with hashes. Source history needed for the closing balance is retained; draft entries are excluded.

Every month of the year must be locked, also the month of your cutover date. In the middle of a year, [take your records as plain files](/docs/backup#take-your-records-to-another-product) instead.

What was open when you moved in goes along as opening documents, each for the amount that was still open, with the payments made on it since:

- **Xero** gets your opening balances as conversion balances for the first of the month after the cutover date. Send the request in the package, or type `xero/conversion-balances.csv` in under Conversion balances in Xero's settings, never both. Xero counts what the opening documents post and adds only the rest, so nothing is in it twice. When the cutover date is not the last day of a month, Xero cannot hold these balances for that day and the package names it as an issue.
- **QuickBooks Online** gets your opening balances as one journal. The journal and the opening documents both use Opening Balance Equity, which must be zero after the import. Income, costs and tax that a document brings with its own lines are left out of the journal.

Do the books go back to the same Xero or QuickBooks company they came from? It already has everything up to the cutover date. Skip each request marked `"opening": true` and map it to the record that is already there.

An item whose [lines you gave](#tax-inside-open-invoices-and-bills) goes out with its own accounts, amounts before tax, tax and tax types. The others go out as one line without tax. The page names each of those with what is missing, and `review/moved-in-items-to-complete.csv` lists them. The package never works a tax out from a rate. Give the lines on the Move in page and export again, or look them up on the original. If you report tax on the cash basis, this matters for every payment on such an item. The page also names the items whose tax the returns of your earlier books already counted, so that you do not report it twice.

VAT and GST are written beside the amount before tax they were charged on, and each line carries its tax type. For Australian GST codes the CSV files use Xero's own names, such as GST on Expenses. For every other code they use the name of the code in Pantry, and you match it to a tax type in the destination.

In QuickBooks Online you apply each credit to its invoice or bill by hand, and US sales tax on an invoice still needs a mapping of its own. The package names both as issues.

These files and requests were never loaded into a real Xero or QuickBooks company. The column names, field names and tax types come from public documentation. Try one small file first.

The package names destination mappings and unsupported records explicitly. It sends nothing to either destination. Resolve every issue using actual destination accounts and IDs, use one import method for each resource, and compare the destination trial balance, open items and document hashes afterward. Generation of a package does not prove that either provider has accepted it.
