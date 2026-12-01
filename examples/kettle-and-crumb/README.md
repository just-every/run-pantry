# Kettle & Crumb

Two bakers and a dispatch coordinator run an independent St Johns bakery. They
supply 40 Auckland cafés from three morning routes. A café receives one invoice
for the week. Dispatch checks the quantities against delivery dockets and the
owner approves it. Use a test book for this example. Pantry's accounting remains
USD with US entity and tax rules. These settings change the wholesale workflow
and presentation, while live New Zealand books would require NZD and GST
support.

## Set up the example

From a fresh checkout, copy the public sample answers into an ignored private
file and then start locally.

```sh
install -m 600 examples/kettle-and-crumb/setup.json .env.kettle-setup.json
rer setup --answers .env.kettle-setup.json --non-interactive
rer dev
```

Finish setup with the owner. In Overview, set the business name to **Kettle &
Crumb**. For the synthetic ledger, use a New York single-member LLC, USD,
accrual accounting, a January fiscal year start and books starting 1 December
2026. Start the chart before creating the customer. For an already configured
test installation,
use its saved owner email in the private answers file. Setup writes the app
brand to `src/branding.json`. Keep the answer inputs alongside the adaptation
so they can be reapplied in an empty restore checkout.

In **Sales & bills → Invoice templates**, create the template in
[wholesale-invoice.json](wholesale-invoice.json). Use **Banner**, the colours,
address, message and footer in that file, and add **Delivery run** with key
`delivery_run` and a blank default. The JSON doubles as the body for the
owner's native `invoice-template.save` command. Set the new template as the
business default in **Invoice numbering and business default**. The business
profile names the seller, while the invoice template controls its PDF colours
and customer wording. Preview an actual saved draft to check the result.

Create a customer such as **Fern Table Café**. In **Recurring**, create a
weekly cadence for that café and choose **Is created as a draft for approval** for each occurrence.
Dispatch updates the quantities from the week's dockets and enters a run code
such as `CITY-TUE` on the draft. The owner reviews and approves it for issue.
The schedule creates drafts. It does not approve or email them.

## Use the example as dispatch

Under **Settings → People and permissions**, add **Aroha Ngata** at
`dispatch@kettle-and-crumb.example.test` with the **Sales** role and leave
posting grants and issuing limits unset. Switch to Aroha using the local
[sign-in steps](../../docs/people.md#work-as-someone-else-on-your-own-computer).
Open an invoice draft and enter the delivery run under **Invoice
presentation**. Aroha can save the draft and read the sales list. The owner
approves it. Direct banking requests and attempts to change invoice
templates should return 403 when signed in as Aroha.

To list, search or export delivery runs, open `/api/pantry/sales` on the same
installation in your signed-in browser. Save its JSON response to
`exports/sales.json`, keeping it private. The report runs entirely on the
snapshot and includes drafts and issued invoices with a delivery run. The
native sales view is limited to the most recent 500 invoice and credit rows.

```sh
node examples/kettle-and-crumb/delivery-runs.mjs < exports/sales.json
node examples/kettle-and-crumb/delivery-runs.mjs city < exports/sales.json
(umask 077; node examples/kettle-and-crumb/delivery-runs.mjs --csv < exports/sales.json > exports/delivery-runs.csv)
```

For whole-book recovery use [a Pantry archive](../../docs/backup.md). An issued
invoice's delivery run also travels in `source/invoices.json` in a closed-year
destination package. The separate CSV gives dispatch the unclosed worklist.
