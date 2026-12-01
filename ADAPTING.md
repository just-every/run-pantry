# Adapt Pantry to a business

Start from your own checkout and follow [Run it locally](RUN-LOCALLY.md). Use a
fresh local book for experiments. After confirming the owner, open **Settings
→ Business details** to enter the legal name and accounting details. Use the
chart setup step on **Overview** before creating the first invoice.

## Customer-facing invoices

Open **Sales & bills → Invoice templates → New invoice template** as the
owner. Set the accent, message, payment instructions and footer that customers
will see. The invoice uses the business legal name. The hosted invoice and PDF
use the saved accent and copy, and an invoice email names the business and
attaches that PDF. Setup's `APP_NAME` and `PRIMARY_COLOR` control the Lobby and
sign-in identity separately. A source-level branding change uses
[`src/branding.json`](src/branding.json) and the [setup adapter](ONBOARDING.md).

Choose the template under **Business default invoice template** and **Save
invoice defaults**. Leave the proposed next sequence number in place unless
moving an invoice sequence from another system. Under **Customer invoice
default** on the same screen, you can assign a different template to a customer.
In **Contacts**, open the customer and choose **Edit contact details** to set
negotiated terms in **Payment terms (days)**.
Leave that field blank to inherit the selected template's terms, or enter zero
for due on receipt. An explicit invoice due date takes precedence over both.
The due date is saved on the draft. A recurring schedule saves the effective
terms when you save the schedule.

## Add a custom invoice field

Choose **Add custom field** in the template editor. Use a stable lowercase key
such as `job_reference`, a customer-facing label such as **Job reference**, and
an optional default. Leave the default empty when it varies on every invoice.
These fields are optional text and appear on customer documents. Use them for
business references appropriate to share with the recipient.

1. In **Sales & bills → Invoices**, choose **Create invoice** and select the
   customer. Enter the value under **Invoice presentation** and save the draft.
2. Return to **Invoices**. The saved label and nonempty value appear under the
   invoice number. Renaming a field on a template leaves previously saved labels
   intact until the draft is saved again.
3. Open **Find a transaction** and enter the value in **Amount, reference or
   words**. Native invoice readers can search saved custom values visible to
   their role.
4. Choose **Download invoice CSV** on **Invoices** to export the same latest 500 rows
   shown there. Each saved key has a column named `custom:<key>`. Older
   invoices with no value have a blank cell. To export the customer-facing
   document, use the PDF in invoice preview or the customer invoice link.

Use [the installation archive](docs/backup.md) to move the templates, customer
terms and saved invoice fields together. The invoice register CSV is a report.

Keep the business data together in one example or in the business's own
settings. The [Northwind Freight walkthrough](examples/northwind-freight/README.md)
shows a configuration you can reproduce through the UI or the
[native invoice commands](API.md#invoice-templates-and-register).
