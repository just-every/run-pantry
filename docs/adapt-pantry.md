# Adapt Pantry to one business

Start from your own checkout with `rer dev` and finish first-run setup as the
test owner. Use a fresh local checkout for experiments involving sample books.
The [Northwind Freight example](../examples/northwind-freight/README.md) keeps
its business values and workflow together so you can follow the same steps
with your own settings.

| Change | Where to make it | What it affects |
| --- | --- | --- |
| Name customers see | Settings → Business details → Accounting details → Legal name | Newly issued invoices, customer invoice pages and invoice email sender names |
| Colors and wording | Sales & bills → Invoice templates → New invoice template | Template accent in PDFs and customer invoice pages, and message, payment instructions and footer on both |
| Custom reference | Custom invoice fields in the template editor | Draft editor, retained invoice, invoice list, transaction search and invoice CSV |
| Default due date | Default invoice terms (days) in the template editor, then select the business default template | New invoice due dates calculated from the issue date |

Choose a stable field key such as `load_reference`. Use lowercase letters,
digits and underscores, starting with a letter. The label is the wording users
see. Leave the default blank when the field varies per invoice. In the invoice
list, look under the invoice number. In **Find a transaction**, use the field
value as the query. This search is available to native invoice readers with
unmasked access. **Download invoice CSV** exports the same list of up to 500
recent invoices and credits and adds a `custom:<key>` column for each field
represented in those records. A record without the field has an empty cell.
For moving a Pantry installation, use [the backup and restore commands](backup.md).
The invoice CSV is a report. It omits record details such as invoice lines,
template settings and retained documents, which travel with an installation backup.

Leave customer payment terms blank to use the selected template's terms. An
explicit customer term takes precedence over the template, and an explicit due
date takes precedence over both. Use **Customer invoice default** on the
templates tab to select another template for a customer. A recurring schedule
with blank terms uses the same default when saved and keeps the resulting terms
for its runs. Previously issued
invoices keep their original documents and due dates. A template edit does not
change the field labels or values saved on issued records.

The installed app and the public Run site have separate branding. For
installation branding, `APP_NAME` and `PRIMARY_COLOR` are setup fields described
in [ONBOARDING.md](../ONBOARDING.md). Customer invoice branding uses the legal
name and invoice template above. The invoice email uses the business name and
attaches the branded PDF. Reminder subject and body can be edited separately
in **Settings → Invoices and reminders**.

## Owner API

Use the [native session and Origin rules](../API.md#people-apipantry) for these
commands. The proposal agent and scoped integrations have separate interfaces.

1. Save the accounting settings with `entity.save`, then use `chart.start` on
   empty books for the starter chart. On existing books, read `state` for the
   entity revision before editing.
2. Call `invoice-template.save` with the template settings. A new template
   returns its `id` and `revision`. An edit includes both. Read
   `GET /api/pantry/invoice-documents` for the business settings `revision` and
   `nextNumber`. Send that revision, the numeric part of `nextNumber` as
   `nextInvoice`, and the template ID as `defaultTemplateId` to
   `invoice-document-settings.save`.
3. Use `contact.save` to add a customer. Omit `termsDays` on creation or send
   `""` to inherit template terms. To save a draft, call `invoice.save-draft`
   with `customFields: {"load_reference":"NWF-261201-042"}` alongside the
   usual customer, date and lines. Omit `dueDate` to use the terms. An optional
   `templateId` selects a different saved template for this draft.
4. Read `GET /api/pantry/sales` for the invoice list. The saved
   `document_template` and `document_values` JSON strings retain the revision's
   field definitions and values. Use `GET /api/pantry/search?type=invoice&q=…`
   to look up the value and `GET /api/pantry/sales/invoices.csv` for the CSV.
