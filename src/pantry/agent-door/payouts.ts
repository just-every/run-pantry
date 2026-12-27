// Card payouts explained line by line, and the sales another tool made. The
// agent carries both in one plain shape; Pantry does the matching and posting.
import { LINE_TYPES } from '../processor-payouts/shape'
import { describePayout, LINES_PER_CALL, recordPayout } from '../processor-payouts/record'
import { describeResolution, resolveLine } from '../processor-payouts/resolve'
import { describeSales, RECORDS_PER_CALL, recordSales, SALES_FORMAT } from '../sales-import'
import type { Context } from '../context'
import type { Data } from '../core'
import { balance, day, id, reason, schema, writeTool, type Dispatch } from './tools'

const lineId = { type: 'string', pattern: '^[\\x21-\\x7e]{1,200}$' }
const currency = { type: 'string', pattern: '^[A-Z]{3}$' }
const minor = { type: 'integer', minimum: 0, maximum: 100_000_000_000 }
const short = (maxLength: number, description?: string) => ({ type: 'string', maxLength, ...(description ? { description } : {}) })

const payoutLine = schema({ id: { ...lineId, description: 'The processor’s ID for this line' }, type: { enum: [...LINE_TYPES] }, date: { ...day, description: 'The day of the sale, refund or dispute, not of the payout' },
  gross: { ...balance, description: 'Before fees. Refunds, disputes and other money taken are negative' },
  fee: { ...balance, description: 'What the processor kept, tax included. A fee charged on its own has type fee and only this amount' }, feeTax: { ...balance, description: 'The VAT or GST inside the fee, where the processor shows it' },
  references: { type: 'array', maxItems: 20, items: short(200), description: 'Every number or ID that can name the sale, refund or bill: invoice or order number, payment and refund IDs' },
  description: short(500), paidCurrency: { ...currency, description: 'The customer’s currency, when it was not the payout’s' }, paidAmount: short(40) }, ['id', 'type', 'date'])

const saleLine = schema({ kind: { enum: ['goods', 'shipping', 'other'] }, description: short(500), quantity: { type: 'integer', minimum: 1 },
  gross: { ...minor, description: 'What the shopper paid for the line, tax and discounts included' }, tax: { ...minor, type: ['integer', 'null'], description: 'The tax inside gross, or null when the shop recorded none' }, taxRate: { type: ['string', 'null'], maxLength: 10 } }, ['kind', 'description', 'quantity', 'gross', 'tax', 'taxRate'])
const payment = { type: ['object', 'null'], properties: { provider: short(40), reference: { type: ['string', 'null'], maxLength: 200 } }, additionalProperties: true }
const saleFields = { id, number: { type: 'string', minLength: 1, maxLength: 40 }, date: day, currency, payment, lines: { type: 'array', minItems: 1, maxItems: 100, items: saleLine }, total: minor }
const records = (properties: Data, required: string[]) => ({ type: 'array', maxItems: RECORDS_PER_CALL, items: schema(properties, required) })
const sales = { ...schema({ format: { enum: [SALES_FORMAT] }, unit: { enum: ['minor'] }, seller: short(40), period: { type: 'object', additionalProperties: true },
  sales: records(saleFields, ['id', 'number', 'date', 'currency', 'lines', 'total']),
  refunds: records({ ...saleFields, saleId: id, saleNumber: saleFields.number, reason: short(300) }, ['id', 'number', 'saleNumber', 'date', 'currency', 'lines', 'total']),
  leftOut: { type: 'array', items: { type: 'object', additionalProperties: true } }, next: { type: ['string', 'null'] } }, ['format', 'unit', 'sales', 'refunds']),
description: 'One page of sales exactly as the shop’s tool returned it, such as the whole answer of stall.sales.export. Amounts are whole numbers in the smallest unit.' }

export function payoutTools(dispatch: Dispatch) {
  const context = (db: D1Database, actorId: string): Context => ({ db, env: dispatch.env, request: dispatch.request, actor: { kind: 'agent', id: actorId, email: 'agent:' + actorId, name: actorId, tokenHash: '' } })
  return [
    writeTool(dispatch, {
      name: 'sales.record', scope: 'sales:record', clause: 'PAN-04', title: 'Record a shop’s sales and refunds',
      description: `Take up to ${RECORDS_PER_CALL} sales and refunds from a shop’s tool as they are. Each sale becomes an issued invoice with its own number, its goods and postage on the accounts you name, and the tax the shop charged. Each refund becomes a credit against its sale. Nothing is sent and no money is recorded here: the money comes from pantry.payout.record, or from Pantry’s own Stripe connection once booking is on, which finds the invoice by the payment ID in the export. Leave out sales paid in cash into a tin that is not under banks in pantry.books.inspect: no receipt can settle them, so book them with pantry.journal.record. A line with a tax rate takes the active code with that rate. Give taxCodes.other for lines without one: the zero-rated or exempt code, or the code whose tax the prices already include. Ask the owner which. Returns recorded, existing and refused with the reason for each. remaining counts records left for the next call, after long orders or sales Pantry had already booked from Stripe: send the same page again with a new idempotency_key until it is 0. Nothing is recorded twice.`,
      input: schema({ customerId: { ...id, description: 'One customer that stands for the shop’s buyers, from pantry.contact.record' }, sales,
        accounts: { ...schema({ goods: id, shipping: id, other: id }, ['goods']), description: 'Income account IDs. Shipping and other use goods when left out' },
        taxCodes: schema({ rates: { type: 'array', maxItems: 20, items: schema({ rate: { type: 'string', pattern: '^[0-9]{1,2}(\\.[0-9]{1,3})?$' }, taxCode: id }), description: 'Only when two codes share a rate' }, other: { ...id, description: 'Code ID from pantry.books.inspect, or exempt' } }, []) },
      ['customerId', 'sales', 'accounts']),
      financial: true, command: recordSales, receipt: row => row,
      inspect: (db, b, ctx) => describeSales(context(db, ctx.agent.id), b),
    }),
    writeTool(dispatch, {
      name: 'payout.record', scope: 'payouts:record', clause: 'PAN-08', title: 'Explain and book a card payout',
      description: `Book one payout from a card processor with the lines inside it. Give one of stripe, file or lines; with file or lines also give payout. Pantry matches each line by its references to the invoice, credit or bill it belongs to and records the receipt, refund or payment. A receipt or refund the books already hold, from a billing tool or Pantry’s own Stripe connection, is taken as it is and never booked again. It moves disputed money to its own account, books the fees as the processor’s bill with their tax, and records the money reaching the bank against its statement line when that is there. A line it cannot match waits in the processor’s clearing account with what is missing and holds up nothing. The lines must add up to the payout to the cent, in the book currency. Issue the sales and credits first. For a Stripe shop refund, keep the refund ID (re_…) and the original payment ID (pi_…) together. If they disagree or the credit is missing, check the original sale and import the missing refund with pantry.sales.record. Never choose a credit by amount alone. Do not send a payout made only of charges from before the books start: the opening balance holds them with their fees taken off, so post what arrived with pantry.journal.record against that account. Reuse the same key to recover a lost reply. To try waiting lines again, send the same payout with a new idempotency_key: nothing is booked twice. state unfinished means more than ${LINES_PER_CALL} lines: send it again the same way until it is booked.`,
      input: schema({ bankAccountId: { ...id, description: 'The bank account the payout landed in' },
        payout: schema({ id: lineId, provider: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$', description: 'Such as stripe, square or paypal' }, arrivalDate: day, currency, amount: { ...balance, description: 'What reached the bank. Negative when the processor took money' } }),
        stripe: { ...schema({ payout: { type: 'object', additionalProperties: true, required: ['id', 'amount', 'currency', 'arrival_date'], properties: { id: lineId, amount: { type: 'integer' }, currency: short(3), arrival_date: { type: 'integer' } } },
          transactions: { type: 'array', minItems: 1, maxItems: 500, items: { type: 'object', additionalProperties: true, required: ['id', 'amount', 'net', 'currency', 'created', 'type'], properties: { id: lineId, created: { type: 'integer' }, currency: short(3), type: short(100) } } } }),
        description: 'Stripe’s payout object and every balance transaction listed for that payout, as your Stripe connection returns them. Expand data.source so charges and refunds carry their payment IDs and metadata.' },
        file: { type: 'string', minLength: 1, maxLength: 1_000_000, description: 'The CSV text of Stripe’s itemised payout reconciliation report, unedited. A file covering several payouts can be sent for each.' },
        lines: { type: 'array', minItems: 1, maxItems: 500, items: payoutLine, description: 'The lines of any other processor, with decimal amounts' },
        fees: { ...schema({ supplier: { ...id, description: 'The processor as a supplier in the books: its name there or its ID from pantry.contact.record, which adds it the first time' }, accountId: { ...id, description: 'Expense account for fees' }, taxCode: { ...id, description: 'VAT or GST code of the fees: the code ID for the rate inside them, or for reverse charge. Leave it out when they carry no tax' } }, ['supplier', 'accountId']), description: 'Needed when the payout has fees. Without it they wait.' } }, ['bankAccountId']),
      financial: true, command: recordPayout, receipt: row => row, inspect: describePayout,
    }),
    writeTool(dispatch, {
      name: 'payout.resolve', scope: 'payouts:record', clause: 'PAN-08', title: 'Settle one waiting payout line',
      description: 'Settle a waiting payout line, or a dispute the company lost, that a reference could not. For a refund, verify the original sale and processor refund ID first. Leave conflicting references waiting. Name the invoiceId of money received, the creditId of money sent back or disputed, or the billId of money the processor took, or only an accountId for money with no record, such as a processor adjustment. When the books already hold this money, give the receiptId or refundId the line names instead: it is taken as it is and nothing is booked twice. With a record and an accountId, the record settles in full and the difference goes to the account. For an invoice made in another currency first record the receipt with pantry.receipt.record, amount being the line’s gross with foreignAmount, then give its receiptId. For a lost dispute, credit the sale with pantry.credit.issue so its tax comes back, then give the creditId; or give an expense accountId. When a billing tool such as Nectar made the bill, the credit and the money back are recorded there and sent here instead: give the creditId Pantry holds it under, which pantry.investigation.inspect lists beside the invoice. A dispute that is won needs nothing: its line returns in a later payout. Use a record when tax is involved, because an account entry carries none.',
      input: schema({ lineId, invoiceId: id, creditId: id, billId: id, receiptId: id, refundId: id, accountId: id, date: { ...day, description: 'Only to book it later than the line’s own date' }, reason }, ['lineId', 'reason']),
      financial: true, command: resolveLine, receipt: row => row, inspect: describeResolution,
    }),
  ]
}
