# What was sent

Every mail that reached the stand-in mail service, in the order it was sent. The customer's own invoice link and every sign-in link are left out as [link]. Every address is invented and ends in example.com. No other mail left the program in either month, and no reminder went to anybody.

## Month 1, the program as published

| When (UTC) | To | Subject | What it was |
|---|---|---|---|
| 6 Nov 16:03 | accounts.brightwell | Invoice INV-0416 from Larkfield Translations Ltd: £216.00 due Dec 6, 2026 | Invoice with PDF. The text said "View the invoice and pay: [link]"; the page takes no payment here |
| 8 Nov 12:00 | maren | Pantry: Do you have the bill or receipt for Ines Duarte's ID-2026-31 (£559.00, Oct 21, 2026)? | Question about a bill that came with the move. In euros it was €650.00 |
| 13 Nov 15:59 | maren | ... for LexTools Inc's LT-20931 (£90.00, Oct 28, 2026)? | The same, one of the bills was already paid. In dollars it was $120.00 |
| 13 Nov 15:59 | maren | ... for Hollis Accounting's 7714 (£300.00, Oct 30, 2026)? | The same |
| 30 Nov 17:11 | maren | Your sign-in link for Pantry | Asked for on the sign-in page. Works once, for 15 minutes |

INV-0417 (Morvan, €1,500.00) and INV-0418 (Orchard, $390.00) were never sent by the program: it would only make them out in pounds. The helper drew both PDFs by hand for the owner to send.

## Month 2, the program with the cures up to 6f3877c

| When (UTC) | To | Subject | What it was |
|---|---|---|---|
| 20 Nov 16:00 | maren | Your sign-in link for Pantry | Asked for on the sign-in page |
| 20 Nov 16:09 | ap.orchard | Invoice INV-0421 from Larkfield Translations Ltd: $390.00 due Dec 12, 2026 | In dollars, with the customer's order number, PDF in dollars |
| 20 Nov 16:09 | compta.morvan | Invoice INV-0420 from Larkfield Translations Ltd: €600.00 due Dec 10, 2026 | In euros. The text named €1,500.00 and not that €600.00 was left; cured afterwards in d56efb4 |
| 20 Nov 16:09 | accounts.brightwell | Invoice INV-0419 from Larkfield Translations Ltd: £216.00 due Dec 6, 2026 | "View the invoice: [link]", no word of paying online |

The mail to Morvan, whole:

> Larkfield Translations Ltd has sent you invoice INV-0420 for €1,500.00, due Dec 10, 2026.
>
> View the invoice: [link]
>
> The invoice is attached as a PDF. Reply to this email to reach Larkfield Translations Ltd.

With the last cure its first line ends: "... due Dec 10, 2026. €600.00 of it is left to pay."

The owner approved each of these sends on its own page. Three earlier requests, for INV-0416 to INV-0418, were left waiting, those invoices were cancelled or credited, and approving the old requests sent nothing.

"Sent" here means that the mail service took the mail. Whether anybody read it is not known from this, except that the customers' pages were opened during the trial from a phone and a desktop.
