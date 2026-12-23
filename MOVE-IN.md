# Move in from QuickBooks Online, Xero or spreadsheets

Pantry has three move-in kits on one shared core (`src/pantry/cutover/`): QuickBooks Online (`qbo.ts`), Xero (`xero.ts`) and generic spreadsheets (`spreadsheet.ts`). Each parses its exports into the same records, so the tie-outs, the import plan, undo and sign-off (`plan.ts`, `commands.ts`) are one code path. A preview names its `source` (`quickbooks-online`, the default, `xero` or `spreadsheet`).

## QuickBooks Online

The QuickBooks Online kit takes a **cutover package** from QuickBooks Online (QBO): the chart, customers and vendors, an accountant-approved trial balance on the cutover date, the open invoices and unpaid bills behind its receivable and payable balances, and a general-ledger history kept read-only. It is built on Base's import kit (`src/modules/import-kit`): every upload is planned as a dry run, committed as one journaled import job with the exact uploaded bytes kept, and undone by the kit while nothing it wrote has changed.

QBO's export help (Settings → Export data) describes reports and lists exported as Excel files in one .zip, attachments exported as a separate .zip, and points to third-party apps for a full backup. Pantry therefore moves balances and open items, not transaction history: the history file is kept for reference only.

### The seven files

Run each report in QBO for the cutover date and upload its CSV or Excel (.xlsx) export. Pantry reads the first worksheet, checks values, and keeps the original workbook with the staged import. Each workbook may be up to 2 MB. If the worksheet contains formulas, export values before importing. Pantry reads the layout those exports use: title rows (company, report name, date), one header row, data rows, a `TOTAL` row and a footer naming the basis and time; grouped reports put a group heading row before each group and a `Total for …` row after it.

| File | QBO report | Columns Pantry reads |
| --- | --- | --- |
| Account List | Reports → Account List | `Account #` (optional), `Full name` (or `Account`), `Type`, `Detail type`, `Description` |
| Customer Contact List | Reports → Customer Contact List | `Customer full name` (or `Customer`), `Email`, and when shown `Phone numbers`, `Billing address`, `Terms` |
| Vendor Contact List | Reports → Vendor Contact List | `Vendor`, `Email`, and when shown `Phone numbers`, `Address`, `Terms` |
| Trial Balance | Reports → Trial Balance, "As of" the cutover date | account name (first column), `Debit`, `Credit` |
| Open Invoices | Reports → Open Invoices, as of the cutover date, grouped by customer | `Date`, `Num`, `Due date`, `Amount`, `Open balance` |
| Unpaid Bills | Reports → Unpaid Bills, as of the cutover date, grouped by vendor | `Date`, `Num`, `Due date`, `Amount`, `Open balance` |
| General Ledger (optional) | Reports → General Ledger for the history you want kept, grouped by account | `Date`, `Transaction Type`, `Num`, `Name`, `Memo/Description`, `Split`, `Amount` |

Account types map as: Bank → asset (bank); Accounts receivable (A/R) → asset (receivable control); Other Current Assets, Fixed Assets, Other Assets → asset; Accounts payable (A/P) → liability (payable control); Credit Card → liability (card); Other Current Liabilities, Long Term Liabilities → liability; Equity → equity (detail type Retained Earnings → retained earnings); Other Current Liabilities with detail type Sales Tax Payable → sales tax liability; Income, Other Income → income; Cost of Goods Sold, Expenses, Other Expense → expense. Any other type is refused with its row. Accounts without a number get one in their type's range.

A negative open balance is a credit: a credit memo or unapplied payment becomes a customer credit, a vendor credit becomes one on the bill side. Blank and repeated numbers are made distinct, and the preview lists each change. Open Invoices and Unpaid Bills must carry the trial balance's date. Rows after a sub-customer's total belong to the customer above it. A sub-customer's heading ("Unit 4") is matched to its full name in the contact list ("Oak Street:Unit 4"), or to the same name on its own. For both products, `stop` takes the customers who asked for no reminders by name, because no export says who they are.

For each Bank account on the trial balance, enter its bank, last four digits, and the date (`statementDate`) and balance of its **last reconciled statement**. `outstanding` takes what the books hold up to the cutover date that no reconciled statement shows: a list of `{date, amount, type?, number?, name?}`, or the rows pasted as CSV. Statement plus outstanding must equal the trial balance, or zero for an account with no trial balance row. The bank's part of the opening entry has one line for the statement and one for each item, so each matches its own bank line. Reconciliation counts from the statement date and keeps an unmatched item outstanding. A credit card may be entered the same way, with what is owed as a negative balance. Left out, it comes in with its balance, and you add its last four digits later to load its statements.

The synthetic files in [`fixtures/quickbooks-online`](fixtures/quickbooks-online) are written in this layout.

## Xero

The Xero kit takes six of Xero's standard exports at a cutover date. Lists are Xero's CSV exports; report uploads accept either CSV or the original values-only Excel (.xlsx) workbook. Header names are read without case or the `*` Xero marks required columns with; columns Pantry does not read are ignored. Dates are read as DD/MM/YYYY or MM/DD/YYYY, YYYY-MM-DD or `31 Aug 2026`. An organisation writes all its exports in one order, so a day above 12 anywhere in the invoices, bills and bank lines settles it for every file; without one, books in US or Canadian dollars read the month first and all others the day first. Files that show both orders are refused.

| File | Xero export | What Pantry reads |
| --- | --- | --- |
| Chart of accounts | Accounting → Chart of accounts → Export (CSV) | `*Code`, `*Name`, `*Type`, `Description` |
| Contacts | Contacts → All contacts → Export (CSV) | `*ContactName`, `EmailAddress`, `MobileNumber` or else `PhoneNumber`, the `PO…` address columns, and `DueDateSalesDay`/`Term` for customers and `DueDateBillDay`/`Term` for suppliers. Only `DAYSAFTERBILLDATE` is a number of days in Pantry; terms counted from a month are listed with the contacts they belong to |
| Trial Balance | Reports → Trial Balance, as at the cutover date | title row `As at 31 August 2026` (or `As of August 31, 2026`); `Account` as `Name (code)` (or an `Account Code` column), `Debit`, `Credit`; group headings, `Total …` rows and `YTD` columns are skipped |
| Sales invoices | Sales → Invoices → All → Export (CSV), one row per line item | `*ContactName`, `*InvoiceNumber`, `*InvoiceDate`, `*DueDate`, `Total`, `InvoiceAmountDue`, `Type`, `Status` |
| Bills | Purchases → Bills → All → Export (CSV), one row per line item | as sales invoices; a bill with no number is told apart by supplier, date and total |
| Account Transactions | Reports → Account Transactions, bank accounts, period ending on the cutover date | title row `For the period … to 31 August 2026`; per account heading `Name (code)`: `Opening Balance`, lines (`Date`, `Source`, `Description`, `Reference`, `Debit`, `Credit`), `Closing Balance` |

Account types map as: Bank → asset (bank); Accounts Receivable → asset (receivable control); Current Asset, Fixed Asset, Non-current Asset, Inventory, Prepayment → asset; Accounts Payable → liability (payable control); Credit Card → liability (card); Current Liability, Liability, Non-current Liability, Wages Payable, Unpaid Expense Claims, Historical Adjustment, Rounding, Tracking Transfers, PAYG Liability, Superannuation Liability → liability; Sales Tax, GST, VAT → sales tax liability; Equity → equity; Retained Earnings → retained earnings; Revenue, Sales, Other Income → income; Expense, Direct Costs, Overhead, Depreciation, Wages Expense, Superannuation Expense → expense. Xero's system accounts keep their roles when an export shows only their broad type and they keep their default names (Accounts Receivable as Current Asset, Accounts Payable as Current Liability, Retained Earnings as Equity, Sales Tax, GST or VAT as Current Liability). Any other type is refused with its row.

An invoice or bill comes in when its status is Awaiting Payment (`AUTHORISED`), its amount due is above zero and it is dated on or before the cutover date, at its amount due; its lines must agree on the document's contact, dates, total, amount due, type and status. The rest are counted under **What will not come in, and why**: paid, draft or awaiting approval, voided or deleted, dated after the cutover date, and credit notes used up in Xero. A credit note with credit left at cutover comes in as a customer or vendor credit for what is left. Overpayments and prepayments are in none of the six exports, so the control tie-out fails and names them as the likely reason. A contact is a customer, a vendor or both by the invoices and bills that name it, as Xero decides; contacts on neither are counted and left out, except a customer named in `stop`. Bank lines are kept read-only as history, and a tie-out per bank account on the trial balance checks that its opening balance plus its lines reaches the trial balance (and the closing balance) with the report running to the cutover date.

Xero's exports show each invoice's amount due when exported. An invoice paid after the cutover date shows as paid, so receivables fall short of the trial balance and the import stops: export on the cutover date, or choose a later one.

### Attachments from Xero

Xero's CSV and report exports carry no attachments, so the Xero kit carries them over Xero's documented Accounting API once the import is staged (`xero-api.ts`, `xero-attachments.ts`):

1. **Connect** (bookkeeper or above): OAuth 2.0 authorization code flow with the installation's own Xero app, scopes `openid profile email offline_access accounting.invoices.read accounting.attachments.read`. These are Xero's granular read-only scopes; apps created since March 2026 have no broad `accounting.transactions`. The callback `/api/pantry/xero/callback` checks the state against the person who started it (15 minutes), exchanges the code at `identity.xero.com/connect/token`, and keeps the one organisation whose `authEventId` matches the access token's `authentication_event_id` (`GET api.xero.com/connections`). Tokens are sealed with the session secret, and the rotating refresh token is saved on each refresh.
2. **Carry** in batches of at most 40 Xero calls (Worker subrequests; Xero allows 60 a minute). Each imported invoice and bill is found by `GET /Invoices?InvoiceNumbers=…` (type `ACCREC` or `ACCPAY`, and the supplier for bills). Each one with `HasAttachments` is listed with `GET /Invoices/{InvoiceID}/Attachments`. Each file is fetched with `GET /Invoices/{InvoiceID}/Attachments/{AttachmentID}` (`Accept` its MIME type) and kept byte for byte with its SHA-256 as a document linked to the imported invoice or bill. A file over 1.5 MB, Pantry's document limit, is listed and not fetched. An HTTP 429 answers with Xero's `Retry-After`, and the page waits and continues.
3. **Undo** of the import deletes the carried documents with it. **Disconnect** deletes the tenant connection and revokes the refresh token.

A self-hosted installation sets `XERO_CLIENT_ID` and `XERO_CLIENT_SECRET` from a Xero Web app whose redirect URI is `<origin>/api/pantry/xero/callback`. RER Managed has no egress relay for integrations yet, so there the page and every call say carrying attachments is not available yet. Without the keys, the page says which keys to set.

The synthetic files in [`fixtures/xero`](fixtures/xero) are written in these layouts, and [`fixtures/xero-api`](fixtures/xero-api) holds Xero API responses in the shapes Xero's OpenAPI description documents.

## What happens (both kits)

A signed agent runs steps 1 to 3 through `pantry.move_in.preview`, `stage`, `continue`, `undo` and `inspect`, on the same code, for spreadsheets too (`source: "spreadsheet"` with a `cutoverDate`). Step 4 stays with a person who did not run the import. An import takes about a hundred records a call. An unfinished one is continued with `move-in.continue` or taken back with `move-in.undo`.

`pantry.move_in.compare` and the Move in page answer what would have happened in a past month had the company already switched (`src/pantry/cutover/compare.ts`). They read the staged or accepted history lines and pass each bank line through the live transfer, deposit and bank-rule code. They write nothing.

1. **Preview (dry run).** Counts per dataset, every refused row with its file, row and reason, the tie-outs, and the missing-documents note. Nothing is written. The preview has a fingerprint covering the files, the bank details and the mapping.
2. **Import as staged records** (bookkeeper or above). Allowed only when every tie-out matches, no row is refused, the books are empty and the fingerprint is the one previewed. Writes accounts, customers and vendors, bank accounts, opening invoices and bills (their open balance, original amount in the memo), the opening entry as a **draft**, and the history archive. Opening items post nothing: they are the detail behind the trial balance's control balances, so nothing is counted twice. What each is made of is [kept beside it](#what-the-open-items-are-made-of).
3. **Undo** (post grant). Removes everything the import wrote, while nothing has been posted or edited. Records entered afterwards that use imported accounts or contacts block undo.
4. **Accountant sign-off** (post grant). Re-checks that open invoices still equal opening receivables, unpaid bills equal payables and each bank's opening statement balance plus the items not on it equals its opening book balance, records the approval of that exact cutover version, and posts the opening entry. From then on, corrections are reversing or adjusting entries; undo is refused.

Keep the old system and its full archive available until a real close in Pantry is accepted by the accountant. The owner can review a separate attachment ZIP in Document archive originals. Exact source identities link originals; unmatched files wait for placement.

## What the open items are made of

The opening entry holds one amount per account and an opening item one amount per document. Neither splits a document into its amount before tax, its tax by code and its accounts, and an opening item has no lines and no entry of its own. The cash basis (`src/pantry/basis.ts`) shares each payment out over a document's lines, so a moved-in item had nothing to share and its payments counted nowhere.

`pt_opening_splits` holds those lines beside the item, with their evidence (`src/pantry/opening-splits/`). No opening record, entry or trial balance changes, and the accrual basis never reads it. The cash basis takes the open amount of a counted item out of the opening balances on the cutover date, and each settlement brings its share back on its own day. An item counts only when every line has an account and a tax code (or `none`), the old returns' method is known and, if money moved in a month that has ended or is locked, the owner or accountant has said from when.

- **Xero** (`xero-lines.ts`): `Description`, `AccountCode`, `LineAmount`, `TaxType`, `TaxAmount`, `TaxTotal` and `Currency` of the invoice and bill rows. The lines and `TaxTotal` must come to `Total`, with `LineAmount` before or including tax. Otherwise nothing is taken and the preview says why. `TaxType` is a name, which a person or an agent matches to a tax code after the import.
- **QuickBooks Online**: Open Invoices and Unpaid Bills have no tax and no account. A General Ledger that came in shows the accounts and tax total of the document with the same number and date, never the code, and is offered as evidence.
- **Spreadsheets**: none. The lines are given after the import.

The column names follow the products' published layouts and the synthetic files. They were never checked against a real export.

Commands: `move-in.split` (record grant) and `move-in.split-decide` (owner or accountant). View: `move-in/items`. Agent tools: `pantry.move_in.items` and `pantry.move_in.split`.

## Spreadsheets (CSV and Excel)

The **Spreadsheet** tab accepts any selection of customers, vendors, items, chart of accounts, open invoices, open bills and opening trial balance files. CSV files use a header row followed by values; Excel `.xlsx` files use the first worksheet (the API also accepts `sheet` to name another). Each upload is at most 2 MB (the combined JSON request, including workbook base64, must stay below 8 MB), with at most 10,000 data rows and 100 columns; expanded workbooks are bounded to 12 MB. Formulas and Excel error cells are refused by row: replace formulas with values first. Password-protected workbooks, legacy `.xls`, macros and external worksheet relationships are not imported. Shared strings, inline strings, numeric cells and formatted Excel dates are supported. Use ISO dates or US `MM/DD/YYYY` dates, and decimal dollar amounts with at most two fractional digits.

Download a CSV template beside each list. The columns shown by each template are:

| List | Fields |
| --- | --- |
| Customers / vendors | `externalId`, `name`, `email`, `termsDays`, `address` |
| Chart | `externalId`, `name`, `code`, `type`, `subtype`, `description` |
| Items | `externalId`, `name`, `kind`, `sku`, `description`, `rate`, `account`, `taxDecision`, `taxCode` |
| Open invoices / bills | `externalId`, `number`, `party`, `date`, `due`, `open`, `original`, `account`, `taxDecision`, `currency`, `foreignOpen`, `rate`, `rateSource` |
| Opening trial balance | `account`, `debit`, `credit`, `className`, `locationName`, `projectName` |

Headers may have any names: choose their matching fields under **Map columns**. Pantry saves a separate editable mapping for each list; saving a mapping and undoing an import are independent operations. An upload with unchanged headers uses that mapping again. Preview also saves the mappings selected on the page. Optional fields can be left unmapped. Opening dimensions must name enabled, active catalogue values and satisfy each account's requirements. Different dimension tuples may split an account across rows; account tie-outs use their combined amount.

Names, chart codes and account types are required. Chart types are `asset`, `liability`, `equity`, `income` or `expense`; `subtype` is `other` (the default), `bank`, `receivable`, `payable`, `tax` or `retained`. References to an account can use its name or code. Open items name an existing/imported customer or vendor and the relevant receivable/payable control account. Items require an income account, `service` or `non-inventory` kind, a rate, and an explicit `taxable` or `non-taxable` decision. A taxable item may also name an active Pantry tax-code ID. Open amounts already include any tax: explicitly choose `included` or `non-taxable`; importing the opening item does not charge tax again. An open amount can be no larger than the original amount. In the open invoices, an amount below zero is money the customer paid ahead or a credit they have not used; an open bill must be above zero. `open` and `original` stay in the book currency: for an item in another currency, the last four columns give its three-letter code, what is left in that currency, the book currency for one unit of it on the cutover date, and where that rate comes from.

Every data row appears in the dry run, with values, its source row, and whether it is ready, unchanged, an update, or refused. Duplicate names/IDs, unknown accounts and missing tax decisions carry their own reasons. An unbalanced opening is also refused. Correct the files or explicitly choose to leave refused rows out; that acknowledgement never overrides a failed tie-out. The opening must balance, accepted open invoices must equal receivables, accepted bills must equal payables, and each bank account must agree with its entered reconciled statement balance. Lists can be imported on their own. An open-items import must include its opening trial balance.

Accepted rows use the same staged import journal, original-byte retention, undo and accountant sign-off as the other kits. Large files advance over bounded requests; **Continue spreadsheet import** resumes the stored job after an interrupted browser session. Refused rows remain in its retained import plan and are listed in the import outcome. Undo removes newly imported rows, or restores the exact prior native values when a staged re-import updated them. Its saved header mappings remain available. A partially completed undo has a **Continue undo** action.

Before sign-off, another file updates matching records by external ID, or by name when no ID is supplied. Matching is case-insensitive. External IDs let a record be renamed without creating a second record. Invoices match by number, and bills by vendor plus number. Conflicting names and external IDs are refused. Re-importing a financial opening uses the same cutover date and requires the full open-item lists behind that trial balance; importing only a changed customer/vendor/item/chart list does not replace the opening entry. Existing posted books and other sources' cutovers are refused. After sign-off, make corrections through the normal accounting flows.

The HTTP commands are `move-in.spreadsheet.inspect` (`dataset`, `file`), `move-in.spreadsheet.mapping` (`dataset`, `columns`), and `move-in.spreadsheet.template` (`dataset`). For `move-in.preview` / `move-in.commit`, send `source: "spreadsheet"`, `cutoverDate`, `files`, optional `mappings` keyed by list, and optional `banks`. CSV files are `{name, content}`; workbooks are `{name, base64, sheet?}`. The commit requires the reviewed `fingerprint` and, when applicable, explicit `leaveRefusedOut: true`. A returned job in `applying` is continued with `move-in.continue` and its `jobId` until `completed`. Repeat `move-in.undo` while its returned job is `undoing`. All these commands use native Pantry authentication and the existing record/post grants.

## Extracted document archive batches

On Move in, the owner can import reviewed original files from QuickBooks Online, Xero, FreshBooks, Hubdoc or Dext. Extract the export locally first. This is a bounded manifest path, not a parser for every vendor's ZIP layout. Each batch accepts up to ten originals, eight MB total; use a distinct export identity for each batch. Supported originals are PDF, JPEG, PNG, WebP, text and CSV.

Select the originals plus a JSON manifest in this format:

```json
{"provider":"hubdoc","archiveKey":"synthetic-pantry-1","files":[{"name":"synthetic-pantry-2.pdf","sourceId":"synthetic-pantry-2","sourceSystem":"xero","transactionSourceId":"synthetic-pantry-3","kind":"invoice","targetId":"<reviewed Pantry invoice ID>","sha256":"<optional original SHA-256>"}]}
```

`sourceId` identifies the original in its export. `sourceSystem` and `transactionSourceId` identify its transaction in the source books, not a filename or contact name. Supply `targetId` only after reviewing that exact transaction in Pantry; its native ID is available through Search. The confirmed mapping is retained for subsequent files with the same source system, transaction kind and source ID. A conflicting mapping is refused. Omit the target when unsure: the original is retained in the unlinked queue for explicit placement. Current transaction kinds are invoice, bill, journal, payment, statement and imported history. No names or invoice numbers silently become source IDs.

Preview displays every original's computed SHA-256, size and placement. Import requires that exact preview fingerprint. Replaying identical export identity and bytes creates no second copy; changed bytes or mappings under that identity are refused. The private move-in journal and Activity record counts, original hashes and byte totals; linked original bytes are downloadable without conversion. Existing document permissions, retention and erasure apply; imported files never become public. Live Xero organisation acceptance and automatic vendor-layout/source-history discovery remain unproven.
