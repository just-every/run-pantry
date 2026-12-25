**Sales & bills** keeps your invoices, credits, bills, payments, customers and vendors. Every amount you enter posts to the same ledger your reports read.

## Invoices

1. Choose **Create invoice**, pick the customer and the issue date, and add lines with a description, quantity, rate and income account.
2. Give every line a sales tax code or mark it exempt. Pantry never assumes a zero rate: a line without a tax decision stops approval until someone decides.
3. Someone other than the preparer, holding the post grant, chooses **Approve**. Approval covers that exact version; if anyone edits the invoice afterwards, it returns to draft and its editor becomes the preparer, so they cannot approve their own change.
4. Choose **Issue**. Pantry posts the receivable, the income and any sales tax.

When a customer wants their own number on the invoice, such as a purchase order, enter it under **Order or reference number**. It prints near the top, above the dates.

**Discard draft** asks once, then takes away a draft or an approved invoice that is not issued yet. It cannot be brought back. Nothing was in the books, so nothing is reversed, and **Activity** keeps that it was discarded. The next invoice may take its number. Hours and expenses on it wait for the customer's next invoice. A draft made from an estimate or as a late fee stays.

An issued invoice never changes. To correct one, choose **Issue a credit**, which is approved and issued the same way and reduces what the customer owes.

A bookkeeper connected through **/agents** can void an unpaid invoice, return a card payment through Stripe and stop reminders when you grant it those tools. Company policy decides which of these wait for your approval. See [Put an invoice right](/docs/agents#put-an-invoice-right).

### Let an agent prepare invoices for you to read

Ask your agent to get invoices ready and it leaves each one here as a draft. Open it under **Invoices**, read the PDF as your customer will get it, then choose **Approve** and **Issue**, and send it. If something is wrong, tell the agent: it corrects the price, wording, dates, note or order number, or takes the draft back. You can also change it yourself with **Edit** or remove it with **Discard draft**.

What an agent may do alone depends on the grants you gave it:

| Grant | What it lets the agent do | What waits for a person |
| --- | --- | --- |
| `invoices:draft` | Prepare, correct and take back drafts. Your company policy can ask you before it does. | Approving and issuing each draft. No tool does either. |
| `contacts:read` | Look up a customer or vendor by name. It never adds one. | Nothing. |
| `recurring:record` | Set up a schedule that prepares a draft on each date. | Approving and issuing each draft, and ending the schedule. |
| `invoices:issue` | Post an invoice of its own straight into the books, without a draft. | Only what your company policy holds for you, such as invoices above an amount. |
| `invoices:send` | Email an invoice that is already issued. | The first mail, and whatever your policy holds. |

You choose these grants on your Business when you approve the agent's access, and take them away there. In Pantry, **Settings → Agent access** shows the grants each agent held at its last call. To see every invoice before it goes out, leave `invoices:issue` out or take it away. An agent that has it can still prepare drafts, and those still wait for you.

Until a person issues it, the PDF is marked as a draft. A draft keeps the dates written on it, so change them before you issue it on a later day.

An agent connected before Pantry had drafts for agents keeps the access it had and cannot prepare one. Add `invoices:draft` to its access on your Business. Nothing else changes until you do.

### Charge VAT or GST

A business outside the US adds its rates under **Books › Sales tax › VAT and GST codes**. Add one code for each rate and treatment your accountant confirms: standard, reduced, zero-rated, exempt or reverse charge. Then choose the code on each invoice line. Enter rates before tax. Use a code for zero-rated, exempt and reverse-charge sales too: a sale marked only **Exempt** is left out of the [VAT and GST figures](/docs/reports#vat-and-gst-for-a-period).

A saved rate never changes. When a rate changes, retire the code and add another. Invoices and bills that used the old one keep it.

The invoice names the tax as VAT or GST and shows the rate of each line beside its amount. For Canada choose GST for HST too: a rate above 5% prints as HST. With Australian GST on it, it is headed **Tax invoice**, and a credit **Adjustment note**. Add your business's own tax number, such as an ABN, and any wording your country requires, to the invoice template. A draft shows them under **On the invoice**, so you can check before you approve. It keeps the template as it was when the draft was saved and says when the template has changed since: choose **Edit** and save the draft again to use the new one.

### Customers who pay another way

A template holds one set of payment instructions. When some customers pay by e-transfer and others by wire from abroad, make a template for each, under **Sales & bills › Invoice templates**. Then choose the template for each customer under **Customer invoice default** on the same page. Their next invoices carry it. An invoice already issued keeps the instructions it was issued with.

### Refund items on a paid invoice

Open the paid invoice and choose **Refund invoice items**. Enter the quantities to return, select your cash-on-hand asset account, and choose **Prepare item refund**. Review the net and tax amounts calculated from the original sale. The owner or a second person with the posting grant approves the refund. If your credit limit covers the refund, you can approve and record it in one step. A correction to an invoice you self-approved requires another approver.

After returning the cash, choose **Record cash refund** or **Approve and record cash refund**, as applicable. Pantry issues an RR-numbered receipt on the invoice with a link to the journal entry. The invoice stays paid and its receivables aging is unchanged. Ask the owner to handle a refund above your payment approval limit.

The sales tax report shows the reversal in the refund period. Use the item refund workflow for invoices settled by the refund date that have no separate sales credit, dispute, or other refund.

## Hours

Type hours under **Time**: the person, the day, the customer, a project of theirs, a service and the hours. The service comes from your products and services, with its rate. Hours marked **Waiting for invoice** join the next invoice you draft for that customer, one line for each entry, at the service's rate in your book currency.

Before the first hours, add each service with its rate under **Sales & bills › Products & services**, and a project for the customer on the **Time** page. A colleague whose hours you type must be a member, under **Settings › People and permissions**; the role **Time tracking only** shows them no amounts. Every hour typed here waits for an invoice, so leave out hours that a retainer covers.

A signed agent writes its own lines. When the customer has hours waiting, Pantry lists them and asks which ones the invoice bills, so that no hour is billed twice or forgotten. The agent sees what waits for each customer in `pantry.receivables.aging`, and types the rate itself for a customer you bill in another currency. In a draft that you read first, Pantry adds the waiting hours as lines of their own and tells the agent, so ask it whether its own lines bill the same work. An agent cannot type hours. Voiding an invoice puts its hours back in the queue.

## Send it, and Pantry follows up

Open an issued invoice and choose **Send invoice**. Pantry emails it to the customer's address (or the addresses you type) with the PDF attached and a link to the invoice's own page, where the customer can read it, download the PDF and pay. The panel shows when it was **sent** and when the customer first **viewed** it; opening the link yourself while signed in does not count.

The PDF you issued never changes, because it is the tax record. While some of the invoice is paid or credited and some is still open, there is a second PDF, headed **Copy of Invoice …**, with `-copy` in its file name. It shows what was paid, what was credited and what is left on that day. Emails and reminders attach both. The customer's page shows the copy and links to the issued one too. An invoice that is unpaid or fully paid has only the issued PDF. For an invoice you moved in, the page links only to the copy, which counts what was paid since the move. If Pantry does not know what is left in the invoice's own currency, there is no copy.

You can also mail bills from your own mailbox. Tell your agent which folder on your computer is for files to send. It asks Pantry for the PDF, saves it there, checks that it arrived whole, and records the day once the mail is out. It needs the grants `invoices:read` and `invoices:delivered`, and `payments:read` for sales receipts. The command that saves a file works for five minutes, and stops at once when you pause agents or take the agent's access away. Fetching a file sends nothing and starts no reminder. Estimates you have sent need the grant `estimates:read`. The steps are in [Send a bill from the owner's own mailbox](/docs/agents#send-a-bill-from-the-owners-own-mailbox).

Pantry reminds a customer only about an invoice it knows they have. If you gave one to the customer another way, open it, choose **The customer already has it** and record the day, also when it is already paid: Pantry then does not count it as unsent. Pantry sends nothing then, and reminders follow as for an emailed invoice. An overdue invoice can get its latest reminder the same day. A reminder whose day passed more than 30 days ago is not sent, so an invoice overdue for longer than your last reminder day plus 30 gets none: ring or write to that customer yourself. Updating Pantry never starts reminders for an older invoice by itself.

Reminders follow the schedule in **Settings → Invoices and reminders**, for example 3 days before the due date, on the due date and 7 days after (`-3, 0, 7`). Days follow the company's time zone, which the owner sets there or in **Settings → Business details**. Books that never set one use US Eastern time. Each step goes once, at most one a day, and they stop as soon as the payment is recorded in Pantry. An invoice sent on its due date skips the due-date reminder when a later one follows. Without a [connected bank](/docs/bank-feeds-and-rules), Pantry learns of a payment only when you or your agent record it or load the bank's file. If you do that once a week, choose days that leave time for it, such as `8`, so that nobody who has paid is reminded. When you change the days, no customer gets the same reminder twice, but a later last day brings one more: move it from 7 to 10, and everybody who had the reminder of day 7 and is 10 to 40 days late gets another the same day. Pause those invoices first if you do not want that. Pantry's own reminder names the invoice, its due date and what is still open, and says that a customer who has already paid can ignore it. A text of yours under **Reminder message** takes the place of those words; the link to the invoice, its PDF and how to reach you follow either way. The invoice panel says beside the next reminder when the bank's statements end before that day, and an agent hears the same from `pantry.receivables.aging`. Pause them for one invoice from its panel, or turn them off for a customer by editing the customer. The invoice panel says when reminders are off, whoever stopped them, and you can start them again in the same place. Every invoice and reminder Pantry sends is listed under **Deliveries** with the mail provider's answer; "accepted" means the provider took the message, not that the customer read it. If the mail service refuses one, the delivery says why and what to do. Pantry never writes again to a person who opted out or said they did not ask for mail.

Pantry on your own computer sends no email. Once it is [online](/docs/hosting) with a mail provider account of your own ([Connections and keys](/docs/connections#mail)), invoices and reminders are emailed.

## Recurring invoices

Under **Recurring**, choose **New recurring invoice**: the customer, how often (weekly, every two or three weeks, monthly, every three months or yearly), the first date, an optional last date and the lines. The next date is shown on the list. Amounts are in your book currency. For a customer you bill in another one, ask your agent to issue each invoice on its date.

Each invoice is either **created as a draft**, which is approved like any invoice, or **issued and emailed automatically**. Automatic sending starts only after someone other than the preparer, holding the post grant, approves the recurring invoice; any edit sends it back for approval. If a tax rate changes so an invoice no longer matches the approved amounts, that invoice waits as a draft instead. Pantry creates each occurrence once, whether it runs from its schedule or while people use the app, and lists every run with any reason it failed.

**Pause** stops an invoice's or a bill's schedule. **Resume** goes on from its first date on or after that day. Dates that passed while it was paused make nothing, so enter one of those yourself if you still want it. Once a schedule has made something, its first date and how often it repeats stay as they are: end it and start a new one from the next date.

A signed agent with the `recurring:record` grant sets up recurring invoices and bills with `pantry.recurring.record`. It makes drafts only. A person changes, pauses or ends an invoice's schedule under **Recurring** and a bill's under **Bills**, in **Recurring bills**. Only a person can let an invoice go out by itself. The separate `recurring:read` grant lets an agent list every schedule, recurring journals too, with `pantry.recurring.inspect`.

## Payments that match themselves

When you import a bank statement, a deposit for exactly an open invoice's amount that names the invoice number, or the customer's **bank statement reference** (set on the customer, for example `CEDAR STUDIO LLC`), is recorded as the customer's payment and matched to the line. It shows as **Matched automatically** on the reconciliation screen with an **Undo**, which removes the payment and reopens the invoice. A deposit that fits more than one invoice, or names neither, is left for you, with the reason beside the line.

## Customers pay by card or ACH

Connect your own Stripe account in **Settings → Online payments (Stripe)** by pasting its secret key. Pantry checks the key, adds a webhook when your install is reachable from the internet, and adds two accounts to your chart: **Stripe balance** and **Stripe fees**. The invoice page then offers **Pay by card** and, for a US Stripe account, **Pay by bank account (ACH)**. Customers pay on Stripe's own page; card and bank details never reach Pantry. If a customer opens the payment page again, the earlier page stops taking money, and none opens once the invoice is paid. A page already open when the invoice is paid another way, credited or voided can still take money until Stripe confirms it has ended, usually within moments. Pantry keeps asking until it does. Money that arrives in between shows as the customer's unapplied payment, for you to refund. Pantry records the payment against the invoice in Stripe balance and books Stripe's fee. An ACH payment shows as processing for a few business days and counts as paid when it clears.

On RER Managed installs online payment is not available yet: they cannot reach Stripe until RER adds a relay, and the invoice page says so.

## Bills

Record a vendor's bill with its reference, date and lines, and post it to payables. Attach the receipt or vendor invoice under **Attach source document**; it is kept exactly as uploaded. A posted bill without a document stays on the close checklist until a document is attached, or until someone with the post grant records why there is none.

With VAT or GST, choose the code on each bill line and enter the amount before tax. Pantry adds the tax as its own line, so the bill still totals what you owe. Type the tax the supplier printed when it differs from the rate by a cent or two. For a reverse charge the supplier bills no tax: Pantry records the tax due and the tax reclaimed together. Leave the code out, and enter the full amount, when the tax cannot be reclaimed.

A person's bill approval limit covers vendor credits too. Ask the owner to record a larger one.

Bank lines, bank rules, captured receipts and vendor credits do not take a VAT or GST code. Record the purchase as a bill, then match its payment.

## Payments

Pantry records payments; it never moves money itself. Payments made through the invoice link are recorded for you. Record any other payment received or made, choose the bank account, and allocate it to one or more open invoices or bills, wholly or in part. Money not yet applied stays visible as a credit. Reversing a payment reopens what it paid.

When you write a check or approve a bill, Pantry shows a vendor name or mailing address that changed since the last check it knows was right: the earlier one, the new one, who changed it and when. With a **First-payment threshold** set in **Bank → Checks**, a larger check waits for a call to the vendor and a second person when somebody who may not approve payments made that change, and when it is the vendor's first payment. Payments you recorded yourself count as earlier ones once they are matched to bank lines and together pass the threshold. Checks to one vendor count together until a second person approves one or the bank clears it, so two smaller checks wait as one larger check does. A check for a bill somebody else approved after the change is issued at once. When the vendor's phone number was replaced too, the second person sees the earlier number and checks the new one before approving.

## Locked months

Invoices, credits, bills and payments dated in a locked month are refused, drafts included. Date the work in an open month, or ask for the month to be reopened as described in [Close the month](/docs/close).
