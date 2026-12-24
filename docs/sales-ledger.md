A billing tool such as Nectar or Glove sends Pantry what it billed, credited, received, refunded and wrote off. Pantry records each entry once, with its date, tax and customer, and says whether both sides agree for a period. Any tool that can produce the entries below can use the same three calls.

## Connect a tool

The owner creates an [integration credential](/docs/integrations) with the scopes **Contacts**, **Invoices**, **Record external payments** and **Post approved sibling records**, and puts it with Pantry's address in the billing tool's private configuration. After that an agent asks the billing tool to send what is new, and to check a month.

The books keep one currency. A tool that bills in that currency works fully. An entry in any other currency is recorded when it brings [its rate and where that comes from](#another-currency). Without that it is refused by name and never converted.

## The three calls

All paths follow `/api/pantry/integration/v1/`. The credential's own idempotency keys are not used here: the pair of `source` and entry `id` identifies an entry for good, through any credential.

| Call | What it does |
| --- | --- |
| `GET sales-ledger` | What the books need to be told: `currency`, `booksStart`, `closedMonths`, `incomeAccounts`, `bankAccounts`, `badDebtAccounts`, `exchangeAccounts`, `feeAccounts` and `taxCodes`, each account with `id`, `code` and `name`. |
| `POST sales-ledger` | Records up to 20 entries, in the order given. |
| `POST sales-ledger/check` | Compares up to 5,000 entries with the books. It changes nothing. |

### Record

```json
{
  "shape": "sales-ledger/1",
  "source": "nectar",
  "startedBy": "agent",
  "accounts": { "income": "…", "bank": "…", "badDebts": "…", "salesTax": null },
  "recordLateOn": null,
  "entries": []
}
```

- `source` names the sending tool: lower-case letters, digits and hyphens. Never change it.
- `startedBy` is `agent` or `person`. Work an agent started is refused while Pantry is paused or stopped. After a Stop in the Business it is taken again once the owner chooses **Let Pantry's own AI go on** under **Questions**.
- `accounts` takes IDs from `GET sales-ledger`. Leave one out when the books have only one of that kind; otherwise the entry is refused with `choose_account`. The clearing account of a card processor, such as **Stripe payouts**, is listed under `bankAccounts` with `"clearing": true` and does not count as a second bank. `salesTax` is used only for a US sales tax. `exchange` and `fees` are used only for [another currency](#another-currency).
- `recordLateOn` is a date in an open month. Entries dated in a closed month are recorded on it instead, with their own date in the memo. Without it they are refused with `month_closed`. The closed month itself never changes. An entry the books already hold is answered `already`, also in a closed month.

The answer is `{ "results": [] }` with one result for each entry, in order, each with `id` and `status`:

| `status` | Meaning |
| --- | --- |
| `recorded` | Now in the books. `recordedOn` appears when that is not the entry's own date. |
| `already` | The books already held this entry. Nothing was added. |
| `waiting` | A bad debt above the owner's write-off limit. It waits as a draft for approval in Pantry. What is already written off of that invoice counts, less what was recovered. Above the limit only the whole balance is taken, and a part is refused. |
| `refused` | Not recorded. `code`, `message` and `next` say why and what to do. Later entries still run. |

`booksStart` is the first day the tool sends. After a move-in it is the day after the last day of the old books, because the opening balances already count everything up to then.

An invoice from before `booksStart` is never booked again. When the signed-off opening balances hold one with the same number, customer and date, for the same amount or what was left of it, the entry stands for that one and is answered `already`. Send it before the money that settles it, and a payment from the first month closes the opening invoice. Leave these invoices out of a check: they are part of the opening balances.

After a lost answer, send the same entries again. An entry sent again with different figures is refused with `changed`, and the record stays as it was.

The whole call is refused with HTTP 409 and `{ "error" }` when an agent started it while Pantry is paused or stopped, or when `recordLateOn` is in a closed month. A revoked credential gets 401, one without the four scopes 403, and too many calls in a minute 429.

### Check

Send the same `shape` and `source` with `entries`. Without `from` and `to` the answer is `{ "results": [] }` with each entry's `id` and `status`: `recorded`, `late`, `waiting`, `changed`, `reversed` or `missing`. That is how a tool finds what is new.

With `from` and `to`, send every entry dated from `booksStart` up to `to`, plus the tool's own reported figures:

```json
{ "from": "2026-11-01", "to": "2026-11-30", "figures": { "customersOwe": 482500, "customersOweBefore": 0 }, "entries": [] }
```

`customersOwe` is what the tool itself reports customers owe at the end of `to`, less money and credit it holds for them. `customersOweBefore` is the same at the end of the day before `booksStart`. They come from the tool's own balances, not from adding up the entries, so an entry the tool forgot to send shows as a difference.

The answer has `agrees`, `bank`, `figures` with `customersOwe`, `taxOnSales`, `sales` and `money` (received less refunded) as `{ "tool", "pantry", "elsewhere", "difference" }`, `differences` and `elsewhere`:

- `differences` names each entry that is not equal on both sides. Each has `problem`, `id`, `kind`, `date`, `number`, `customer`, `amount` and `message`. The `problem` is `missing`, `changed`, `late`, `waiting`, `reversed`, `not_sent`, `other_currency`, `only_in_pantry` or `figures_differ`. `figures_differ` has no entry. It says the tool's own figure is not what its entries add up to.
- `elsewhere` lists records made in Pantry itself, or by another tool, that move what customers owe, the sales or the money. An invoice issued in Pantry and an opening balance are examples. They are part of Pantry's figures and are never matched to this tool. At most 200 are listed, and `elsewhereCount` counts them all.

`difference` is the tool's figure less Pantry's, once `elsewhere` and the tool's own `customersOweBefore` are taken off. `agrees` is true only when there are no differences and all four are 0.

`agrees` speaks of the tool's own entries. It can be true while a bank line nobody entered leaves the month wrong, so `bank` says whether the books hold what the bank does on `to`. Pass it on to whoever asks whether a month is right. An agent whose billing tool does not show it reads the same in `pantry.close.inspect`. Books without a bank or card account have no `bank`:

```json
{
  "agrees": false,
  "message": "On 2026-11-30 the books hold 93.50 less than the bank in Everyday account …2210. 2 statement lines not in the books, 93.50 in on balance.",
  "accounts": [{ "bankAccountId": "…", "name": "Everyday account", "last4": "2210", "statementEnd": "2026-11-30", "difference": 9350, "linesNotInBooks": { "count": 2, "amount": 9350 } }]
}
```

Each `difference` is the bank's balance less the books' on `statementEnd`, the last day a loaded statement covers by `to`. A completed reconciliation of that statement has shown what was still on its way, such as checks nobody had cashed: the `difference` stays, and `agrees` does not count it. `agrees` is `null` when nothing differs but an account has no statement up to `to`.

`figures.customersOwe` also has `openBills` and `heldForCustomers`. `pantry` is the first less the second, so one customer's open bill and another's money paid ahead do not hide each other. When customers have money held, `note` says so with both sums.

All of these figures are in the currency of the books, and leave out what the tool billed in another one. The answer then also has `currencies`, with one item for each. Leave amounts in another currency out of `customersOwe` and send them in `figures.currencies`, as `[{ "currency": "USD", "customersOwe": 70000, "customersOweBefore": 0 }]`. Without it Pantry compares with what the entries add up to.

```json
{
  "currency": "USD",
  "customersOwe": { "tool": 70000, "pantry": 70000, "difference": 0 },
  "inBooks": {
    "currency": "GBP",
    "billed": { "tool": 192000, "pantry": 192000, "difference": 0 },
    "money": { "tool": 135900, "pantry": 135900, "difference": 0 },
    "customersOwe": 56000, "fees": 400, "exchangeGain": 300
  }
}
```

`customersOwe` is in that currency. `inBooks` is what the books hold for the same records: the invoices of the period at their own rates, the money the bank moved, what is still owed, the bank fees and the exchange gain, below zero for a loss. `agrees` also needs each `difference` here to be 0. A `pantry` of `null` means someone settled part in Pantry without its foreign amount. A difference about such an entry carries its `currency`.

## The entries

Every amount is a whole number in the currency's smallest unit, such as `12000` for 120.00. Every entry has:

| Field | |
| --- | --- |
| `id` | The tool's own permanent ID for this event, up to 200 characters. |
| `kind` | One of the kinds below. |
| `date` | `YYYY-MM-DD`, the day it counts in the tool, in the company's time zone. |
| `currency` | Three letters. |
| `customer` | `{ "id", "name" }`, optional `email`. Optional `contactId` names a Pantry contact to use. |

| `kind` | More fields | In the books |
| --- | --- | --- |
| `invoice` | `number`, `due`, `total`, `lines` | An issued invoice. |
| `credit` | `number`, `invoice`, `total`, `lines`, `reason` | A credit on that invoice. What the invoice no longer owes stays as credit for the customer. A voided or corrected bill is a credit for all or part of it. |
| `payment` | `amount`, `reference`, `applied` | Money received. `applied` lists `{ "invoice", "amount" }`. Anything beyond that stays on account for the customer. |
| `application` | `of`, `applied` | An earlier payment or credit put against an invoice later. |
| `refund` | `of`, `amount`, `reason`, optional `invoice` | Money that went back, from the payment or credit named in `of`. If a payment has less left on account than that, the invoice it paid is owed again. For money returned together with a credit note, send the refund of the payment first, with its `invoice`, then the credit. A returned or bounced payment is a refund of it. |
| `bad_debt` | `invoice`, `amount`, `reason` | A balance given up. It carries no tax relief. |
| `recovery` | `number`, `invoice`, `amount` | Some of a bad debt owed again because it is being paid. Apply the payment to the recovery's own `id`. |
| `other` | `amount`, `reason`, optional `number` | Something that has no kind here. `amount` is its effect on what the customer owes, below zero when they owe less. Pantry never records it. It is always named as `not_sent`. |

`invoice` and `of` hold the `id` of another entry. Send that one first.

Pantry remembers which contact each customer `id` stands for. A new `id` takes the contact with exactly the same name. It gets a contact of its own, named with the end of its `id`, such as `John Smith (cust-2)`, when the tool already has another customer there or when both sides have an `email` and they differ. Send `contactId` if it is the same customer after all. An entry never changes the email of a contact.

For a card payment, put the processor's own payment ID in `reference`, such as `pi_…`. [`pantry.payout.record`](/docs/agent-work#explain-card-payouts) then finds the payment inside its payout and books it once, whichever arrives first. Without that ID Pantry recognizes only the same amount for the same invoice, dated within five days, and part of an invoice paid later than that can be booked twice. Never send processor fees or payouts here.

For a bank transfer, put the bank's own words for it in `reference`, up to 80 characters, and the day the bank shows in `date`. Pantry then finds the payment on its bank line, never by the amount alone, and a receipt somebody already entered for that bank line stands for the entry instead of being booked beside it.

Send one line for each different tax and combine the rest. Each line is a sale:

```json
{ "description": "Design work", "net": 100000, "tax": { "amount": 20000, "country": "GB", "name": "VAT", "treatment": "standard", "rate": "20" } }
```

- `total` is the sum of every `net` and tax `amount`. Pantry keeps the tax amount it is given. It refuses one more than 5 units away from the rate, or more than 5 for each line the tool combined, given as `parts`.
- `treatment` is `standard`, `reduced`, `zero`, `exempt` or `reverse-charge`. `rate` is a percentage as text, and `0` for the last three.
- Pantry picks its own active code with the same country, name, treatment and rate. If there is none the entry is refused with `tax_code_missing`. Add the code with `pantry.tax.code.record` or in **Settings**, then send again.
- `"tax": null` means the company charges no tax on this sale at all, for example because it is not registered. It is recorded as exempt with no code.
- US sales tax uses country `US`, name `sales tax` and the `salesTax` account choice, which holds a Pantry tax code ID.

## Another currency

An entry in another currency than the books keeps its own amounts and adds `books`. It is optional and new: a tool that never sends it works as before. An entry in the currency of the books never has it.

| `kind` | `books` | In the books |
| --- | --- | --- |
| `invoice` | `rate`, `source` | The invoice at that rate, its tax at the same rate. |
| `payment` | `amount`, or `rate` and `source`. Optional `fee` | What the bank received. The difference from what the invoice was recorded at is an exchange gain or loss. |
| `refund` | `amount`, or `rate` and `source`. Optional `fee` | What left the bank, with the difference in the same way. |
| `credit`, `bad_debt` | None | Their invoice's own rate, so there is no gain or loss. |

```json
{ "id": "p-7", "kind": "payment", "date": "2026-12-03", "currency": "USD", "customer": { "id": "c3", "name": "Harbor Books" },
  "amount": 80000, "reference": "p-7", "applied": [{ "invoice": "i-4", "amount": 80000 }],
  "books": { "amount": 65000, "fee": 400 } }
```

- `rate` is text: the book currency for one unit of the other, such as `"0.79"` when one USD costs 0.79 GBP, with at most 8 decimals. `source` says where it is published and for which date. Never send an estimate.
- `amount` is what the bank shows, in the smallest unit of the book currency. Prefer it to a rate. If both are sent they must agree within one unit.
- `fee` is what the bank kept. On a payment it is not in `amount`, because it never arrived. On a refund it is part of `amount`, because it left too. It needs `accounts.fees`, an ID from `feeAccounts`.
- The first gain or loss needs `accounts.exchange`, an ID from `exchangeAccounts` that the owner chose. Later calls use the same account when it is left out.
- `applied`, `of` and `invoice` name entries in the same currency.
- `books` counts among the figures of an entry: sent again with others, it is `changed`.

A currency has two decimals here. A payment must be applied in full to its invoices, and a refund of a payment that settled several of them names one. Money left on account, an `application` and a `recovery` in another currency are refused with `not_supported`, and the check keeps naming them.
## Bank transfers and cards, once each

A bank file and a card payout both show money the billing tool knows already. Use one [order for the month](/docs/agent-work#the-order-of-a-month) each month:

1. Give the bank's file to the billing tool, such as Nectar with `nectar.statement.record`. It marks the bills paid and asks about transfers it cannot place. Bring it [the card payments it did not take itself](/docs/agent-work#card-payments-the-billing-tool-did-not-take).
2. Send everything to Pantry with `nectar.books.send`, and compare with `nectar.books.check`.
3. Give Pantry each card payout with [`pantry.payout.record`](/docs/agent-work#explain-card-payouts). It takes the card payments and refunds the tool sent and books only the fees.
4. Import the same bank file with `pantry.statement.import`, then call `pantry.match.record` with only its `statementId`. The transfers and payouts match by what the line says.
5. `waiting` lists what is left once, with the reason. Record each as what it is and match it: the payment of an open bill, a transfer between own accounts, or a question for the owner.
6. Book the costs with `pantry.costs.inspect` and `pantry.costs.record`. Then revalue what is open in another currency, complete the reconciliation and check the close.

Never type a customer's payment into Pantry when the billing tool sends it. If that has happened, Pantry takes the typed receipt when the bank line it is matched to names the payment, and otherwise refuses the tool's entry with `maybe_recorded`. A repeated file, an overlapping statement and a repeated send add nothing.

## Refusals

| `code` | What to do |
| --- | --- |
| `other_currency` | The entry is in another currency and brings no `books`. Send its rate and source, or keep it in the tool and tell the owner. An opening invoice also answers this when the opening balances hold it in another currency than the entry: keep the tool's bill there, and the accountant records its money by hand. |
| `rate_unlikely`, `amounts_disagree` | The rate or the bank amount does not fit the others. Read `message`, and correct it at its source. |
| `foreign_open_unknown` | Someone settled part of this invoice in Pantry without its foreign amount. Ask the owner to correct that first. |
| `month_closed` | Ask the accountant for an open date and send again with `recordLateOn`, or ask for the month to be reopened. |
| `before_books` | The entry is from before `booksStart`, and no opening invoice has its number. The opening balances count everything from before then. If it was settled by then, nothing is missing: do not send it again. If money is still owed on it, tell the accountant, who adds it by hand. |
| `tax_code_missing`, `tax_differs` | Add the rate to Pantry, or correct the bill in the tool. |
| `choose_account` | Send the account the owner chose. |
| `waits_for` | The entry it names is not in the books yet. Clear that one first. |
| `maybe_recorded` | Somebody entered a receipt of this amount for this customer here, and nothing shows that it is other money. Not matched yet: match it to its bank line, or reverse it when it was a mistake, then send again. Matched to a line that does not name this payment: import the statement showing the second payment and send again, or, when it is the same money, undo the match, reverse the receipt, send again and match the line. |
| `number_taken` | Pantry holds a different record with this number. Compare the two. |
| `changed` | The tool changed an entry after it was recorded. Correct it with a credit or a new entry. |
| `not_supported`, `invalid_entry`, `not_open` | Read `message`. Nothing was recorded. |
| `books_changed` | Someone changed the books at the same moment. Send again. |

Pantry never edits or removes a record because of an entry. Correct a mistake in the billing tool and send the correction. To stop a tool, revoke its credential; what it recorded stays.
