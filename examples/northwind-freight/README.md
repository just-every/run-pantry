# Northwind Freight

Northwind Freight LLC is a fictional 60-truck carrier based in Columbus, Ohio.
It hauls palletized freight between Ohio, Indiana and Michigan. Billing creates
one invoice per completed load. The shipper's accounts payable team uses the
dispatch load reference to match the invoice to its proof of delivery.

Use [profile.json](profile.json) and the [customization guide](../../ADAPTING.md).
Everything in the profile is synthetic. Apply it to a fresh local book as the
owner.

1. Save the Ohio LLC details and start the chart. Add a customer such as Lake
   Erie Distribution with email `ap@lake-erie-distribution.example`. Leave its
   payment terms blank.
2. Add the Northwind Freight template and make it the business default. The
   hosted invoice and PDF carry Northwind's name, teal accent, freight wording
   and billing contact. Net 15 is the default for spot loads so collections
   keep pace with weekly driver pay and fuel bills. Customers with negotiated
   terms can set their own.
3. Create an invoice for **Columbus, OH to Fort Wayne, IN linehaul**, with
   **Load reference** `NWF-260301-0042` and issue date March 1, 2026. The due
   date should be March 16. For this synthetic trial, use one service line at
   $1,250 and explicitly choose Exempt as the fixture's tax treatment.
4. Save the draft. Check the load reference under the invoice number, search
   for it and download the invoice CSV. Preview or issue the invoice to check the
   same reference, name, wording and accent on the customer document. Local
   delivery records the send attempt and lets you open the customer link.

For a coding agent working through an authorized owner session, the profile's
`business` and `invoiceTemplate` objects are request bodies for `entity.save`
and `invoice-template.save`. Use `chart.start` for fresh books. After saving
the template, read `invoice-documents` and save the default using
`invoice-document-settings.save` with the returned template ID and the
current settings revision and sequence. Send the load reference in
`customFields: {"load_reference":"NWF-260301-0042"}` with `invoice.save-draft`.
Omit `dueDate` and the customer's `termsDays` to exercise the template
default. See the [API guide](../../API.md#invoice-templates-and-register).
