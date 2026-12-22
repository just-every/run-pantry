A billing tool such as Nectar or Glove sends Pantry what it billed, credited, received, refunded and wrote off. Pantry records each entry once, with its date, tax and customer, and says whether both sides agree for a period. Any tool that can produce the entries below can use the same three calls.

## Connect a tool

The owner creates an [integration credential](/docs/integrations) with the scopes **Contacts**, **Invoices**, **Record external payments** and **Post approved sibling records**, and puts it with Pantry's address in the billing tool's private configuration. After that an agent asks the billing tool to send what is new, and to check a month.

The books keep one currency. A tool that bills in that currency works fully. An entry in any other currency is refused by name and never converted.

## The three calls

All paths follow `/api/pantry/integration/v1/`. The credential's own idempotency keys are not used here: the pair of `source` and entry `id` identifies an entry for good, through any credential.

| Call | What it does |
| --- | --- |
| `GET sales-ledger` | What the books need to be told: `currency`, `booksStart`, `closedMonths`, `incomeAccounts`, `bankAccounts`, `badDebtAccounts` and `taxCodes`, each account with `id`, `code` and `name`. |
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
- `startedBy` is `agent` or `person`. Work an agent started is refused while Pantry is paused or stopped.
- `accounts` takes IDs from `GET sales-ledger`. Leave one out when the books have only one of that kind; otherwise the entry is refused with `choose_account`. The clearing account of a card processor, such as **Stripe payouts**, is listed under `bankAccounts` with `"clearing": true` and does not count as a second bank. `salesTax` is used only for a US sales tax.
- `recordLateOn` is a date in an open month. Entries dated in a closed month are recorded on it instead, with their own date in the memo. Without it they are refused with `month_closed`. The closed month itself never changes. An entry the books already hold is answered `already`, also in a closed month.

The answer is `{ "results": [] }` with one result for each entry, in order, each with `id` and `status`:

| `status` | Meaning |
| --- | --- |
| `recorded` | Now in the books. `recordedOn` appears when that is not the entry's own date. |
| `already` | The books already held this entry. Nothing was added. |
| `waiting` | A bad debt above the owner's write-off limit. It waits as a draft for approval in Pantry. |
| `refused` | Not recorded. `code`, `message` and `next` say why and what to do. Later entries still run. |

After a lost answer, send the same entries again. An entry sent again with different figures is refused with `changed`, and the record stays as it was.

The whole call is refused with HTTP 409 and `{ "error" }` when an agent started it while Pantry is paused or stopped, or when `recordLateOn` is in a closed month. A revoked credential gets 401, one without the four scopes 403, and too many calls in a minute 429.

### Check

Send the same `shape` and `source` with `entries`. Without `from` and `to` the answer is `{ "results": [] }` with each entry's `id` and `status`: `recorded`, `late`, `waiting`, `changed`, `reversed` or `missing`. That is how a tool finds what is new.

With `from` and `to`, send every entry dated from `booksStart` up to `to`, plus the tool's own reported figures:

```json
{ "from": "2026-11-01", "to": "2026-11-30", "figures": { "customersOwe": 482500, "customersOweBefore": 0 }, "entries": [] }
```

`customersOwe` is what the tool itself reports customers owe at the end of `to`, less money and credit it holds for them. `customersOweBefore` is the same at the end of the day before `booksStart`. They come from the tool's own balances, not from adding up the entries, so an entry the tool forgot to send shows as a difference.

The answer has `agrees`, `figures` with `customersOwe`, `taxOnSales`, `sales` and `money` (received less refunded) as `{ "tool", "pantry", "elsewhere", "difference" }`, `differences` and `elsewhere`:

- `differences` names each entry that is not equal on both sides. Each has `problem`, `id`, `kind`, `date`, `number`, `customer`, `amount` and `message`. The `problem` is `missing`, `changed`, `late`, `waiting`, `reversed`, `not_sent`, `other_currency`, `only_in_pantry` or `figures_differ`. `figures_differ` has no entry. It says the tool's own figure is not what its entries add up to.
- `elsewhere` lists records made in Pantry itself, or by another tool, that move what customers owe, the sales or the money. An invoice issued in Pantry and an opening balance are examples. They are part of Pantry's figures and are never matched to this tool. At most 200 are listed, and `elsewhereCount` counts them all.

`difference` is the tool's figure less Pantry's, once `elsewhere` and the tool's own `customersOweBefore` are taken off. `agrees` is true only when there are no differences and all four are 0.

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

## Bank transfers and cards, once each

A bank file and a card payout both show money the billing tool knows already. Use one order each month:

1. Give the bank's file to the billing tool, such as Nectar with `nectar.statement.record`. It marks the bills paid and asks about transfers it cannot place.
2. Send everything to Pantry with `nectar.books.send`, and compare with `nectar.books.check`.
3. Give Pantry each card payout with [`pantry.payout.record`](/docs/agent-work#explain-card-payouts). It takes the card payments and refunds the tool sent and books only the fees.
4. Import the same bank file with `pantry.statement.import`, then call `pantry.match.record` with only its `statementId`. The transfers and payouts match by what the line says.
5. `waiting` lists what is left once, with the reason: costs, transfers between accounts and questions for the owner. Settle those, then complete the reconciliation and the close.

Never type a customer's payment into Pantry when the billing tool sends it. If that has happened, the tool's entry is refused with `maybe_recorded` until the typed receipt is matched to its bank line or reversed. A repeated file, an overlapping statement and a repeated send add nothing.

## Refusals

| `code` | What to do |
| --- | --- |
| `other_currency` | The books keep one currency. Keep this entry in the tool and tell the owner. |
| `month_closed` | Ask the accountant for an open date and send again with `recordLateOn`, or ask for the month to be reopened. |
| `before_books` | It belongs in the opening balances. |
| `tax_code_missing`, `tax_differs` | Add the rate to Pantry, or correct the bill in the tool. |
| `choose_account` | Send the account the owner chose. |
| `waits_for` | The entry it names is not in the books yet. Clear that one first. |
| `maybe_recorded` | Somebody entered a receipt of this amount for this customer here. Match it to its bank line, or reverse it when it was a mistake, then send again. |
| `number_taken` | Pantry holds a different record with this number. Compare the two. |
| `changed` | The tool changed an entry after it was recorded. Correct it with a credit or a new entry. |
| `not_supported`, `invalid_entry`, `not_open` | Read `message`. Nothing was recorded. |
| `books_changed` | Someone changed the books at the same moment. Send again. |

Pantry never edits or removes a record because of an entry. Correct a mistake in the billing tool and send the correction. To stop a tool, revoke its credential; what it recorded stays.
