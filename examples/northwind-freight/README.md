# Northwind Freight

Northwind Freight LLC is a fictional 60-truck carrier based in Columbus, Ohio.
It runs dry-van loads across Ohio and neighboring states. Dispatch assigns a load
reference at booking. Billing uses it to match each invoice to the signed proof
of delivery, and customers use it when sending payment. Northwind bills most
customers at Net 15 and records negotiated terms on the customer record.

Use a fresh local Pantry with the test owner created by `rer dev`. Finish setup
in the browser, then apply [settings.json](settings.json) through the owner UI.

1. In **Settings → Business details → Accounting details**, enter Northwind
   Freight LLC, Multi-member LLC, OH, January, Accrual, and a books start of
   January 1, 2026. In **Books**, choose **Start with a service-business chart**.
2. In **Sales & bills → Invoice templates**, choose **New invoice template**.
   Name it **Regional freight**, select **Banner**, enter `#1B6253` for the accent
   and keep the text color in the example. Set **Default invoice terms (days)**
   to `15`. Paste the message, payment instructions and footer from the example.
   Under **Custom invoice fields**, add the key `load_reference` and label
   **Load reference**. Leave its default blank. Save the template, then select it
   as the **Business default invoice template** and save invoice defaults.
3. In **Customers & vendors**, add **Lakeview Packaging** with
   `billing@lakeview-packaging.example` and leave **Payment terms (days)** blank.
   In **Invoices**, create an invoice for it dated December 1, 2026. Enter
   `NWF-261201-042` as the load reference and use a line such as **Dry-van haul,
   Columbus to Toledo**. Use account 4000 and synthetic tax and rate inputs for
   the local exercise. Check the due date is December 16, then save the draft.
4. Find the reference under the invoice number, then search **Find a transaction**
   for `NWF-261201-042`. Back in **Invoices**, download the invoice CSV and look
   for the `custom:load_reference` column.
5. Approve and issue the invoice as owner. Choose **Send invoice** to create its
   customer link. Local delivery is suppressed. Open **Open the customer’s
   view** and its PDF to check the business name, green accent, load reference
   and freight wording. A test customer with explicit 30-day terms instead
   gets a due date of December 31 for a December 1 invoice.

An agent working with an authorized owner session can use the two objects in
`settings.json` as command bodies for `entity.save` and `invoice-template.save`.
The [adaptation guide](../../docs/adapt-pantry.md#owner-api) explains selecting
the new default, creating a draft and reading it back.

To replay the example in a disposable browser test, use the checkout's pinned
Node and pnpm and run from the Pantry root.

```sh
rer dev --stop
rer build
pnpm exec playwright install chromium
node --test --test-name-pattern='^Northwind Freight' tests/app/invoice-documents.test.mjs
```

The [business customization guide](../../ADAPTING.md) also works through
[profile.json](profile.json), which contains the invoice template configuration
for the same freight business.
