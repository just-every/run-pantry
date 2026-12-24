// Schedules that prepare the same invoice or supplier bill again. Each date
// makes a draft that a person approves or posts. Nothing here issues, sends or pays.
import { activeSupplier } from '../active-supplier'
import type { Command } from '../context'
import { cents, date, requireThat, type Data } from '../core'
import { all, one } from '../db'
import { businessDay } from '../delivery'
import { parseInvoice } from '../invoices'
import { parseBill } from '../payables'
import { recurringCommands } from '../recurring'
import { recurringBillCommands } from '../recurring-bills'
import { savedZone } from '../settings'
import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { bookCurrency } from '../currency/foreign'
import { withoutDrafts } from './drafts'
import { documentLines, sum } from './owner-words'
import { amount, day, description, id, schema, writeTool, type Dispatch } from './tools'

type Line = { description: string; cents: number; quantity: number }
const same = (a: Line[], b: Line[]) => a.length === b.length && a.every((l, i) => l.description === b[i].description && l.cents === b[i].cents && l.quantity === b[i].quantity)
const line = (l: Data): Line => ({ description: String(l.description).trim(), cents: cents(l.rate ?? l.amount, 'Amount'), quantity: Number(l.quantity ?? 1) })

/** The schedules of this customer or supplier that have not ended. */
const schedulesOf = (db: D1Database, kind: 'invoice' | 'bill', contactId: string) => kind === 'invoice'
  ? all(db, "SELECT id, number AS name, lines, every, unit, next_date, status FROM pt_recurring WHERE customer_id = ? AND status <> 'ended' ORDER BY number", contactId)
  : all(db, "SELECT id, name, lines, every, unit, next_date, status FROM pt_recurring_bills WHERE vendor_id = ? AND status <> 'ended' ORDER BY name, id", contactId)
const beforeTax = (row: Data) => (JSON.parse(row.lines) as Data[]).map(line).reduce((sum, l) => sum + Math.round(l.cents * l.quantity), 0)
const rhythm = (every: number, unit: string) => every === 1 ? unit : `${every} ${unit}s`

const save: Command = { need: 'record', async run(c, { kind, total, ...b }) {
  const others = await schedulesOf(c.db, kind, b.customerId ?? b.vendorId)
  const row = await (kind === 'invoice' ? recurringCommands['recurring.save'] : recurringBillCommands['recurring-bill.save']).run(c, b)
  return { ...row, kind, total, others: others.map(o => ({ id: o.id, name: o.name, every: o.every, unit: o.unit, nextDate: o.next_date, status: o.status, beforeTax: beforeTax(o) })) }
} }

export function recurringTools(dispatch: Dispatch) {
  return [
    writeTool(dispatch, {
      name: 'recurring.record', scope: 'recurring:record', clause: 'INVOICE-005', title: 'Schedule a repeating invoice or bill as drafts',
      description: 'Set up an invoice to a customer or a bill from a supplier that repeats every few weeks, months or years, such as one listed before a move. Only for work that is billed again and again: one job, or an invoice somebody wants to see first, is a draft from pantry.invoice.draft, and a schedule for it would bill the customer every time. ' + withoutDrafts + ' Give customerId for an invoice or supplier for a bill, never both. On each date Pantry prepares a draft. A person approves the invoice, or checks and posts the bill, in Sales & bills: nothing is issued, sent, posted or paid by itself. The first date is today or later. Record what was due earlier with pantry.invoice.issue or pantry.bill.record. First make sure the old product no longer bills it. A person changes, pauses or ends a schedule in Sales & bills: an invoice’s under Recurring, a bill’s under Bills, in Recurring bills.',
      input: schema({ customerId: id, supplier: { ...id, description: 'Supplier name in Pantry, or the ID from pantry.contact.record' },
        name: { type: 'string', minLength: 1, maxLength: 60, description: 'For a bill: what it is, such as Studio rent. Each draft’s reference is this name and its date' },
        firstDate: { ...day, description: 'The date of the first draft. A month-end date stays at the month end' }, lastDate: day,
        every: { type: 'integer', minimum: 1, maximum: 12, description: 'Every 1 to 12 units. 1 when left out' }, unit: { enum: ['week', 'month', 'year'] },
        termsDays: { type: 'integer', minimum: 0, maximum: 365, description: 'Days until each is due. The contact’s own terms apply when left out' },
        memo: { type: 'string', maxLength: 1000 },
        lines: { type: 'array', minItems: 1, maxItems: 100, items: schema({ description, accountId: id,
          amount: { ...amount, description: 'Before tax. For an invoice with a quantity, the price of one' },
          quantity: { type: 'string', pattern: '^[0-9]{1,9}(\\.[0-9]{1,3})?$', description: 'Invoices only' },
          taxCode: { ...id, description: 'A tax code ID from pantry.books.inspect. An invoice line needs one, or exempt where the owner says no sales tax applies. On a bill, only for VAT or GST the company reclaims' } },
        ['description', 'accountId', 'amount']) } }, ['firstDate', 'unit', 'lines']),
      command: save, steps: [[/^Choose a sales tax code or exemption/, 'Give each invoice line a taxCode from pantry.books.inspect, or exempt where the owner says no sales tax applies.']],
      receipt: row => ({ id: row.id, kind: row.kind, name: row.number ?? row.name, nextDate: row.next_date, total: row.total, creates: 'drafts',
        ...(row.others.length ? { alsoRepeats: row.others } : {}),
        next: (row.kind === 'invoice' ? 'On each date a draft invoice waits for a person’s approval in Sales & bills.' : 'On each date a draft bill waits in Sales & bills for a person to check and post it.')
          + (row.others.length ? ' This contact has the schedules in alsoRepeats too. If the new one replaces one of them, ask a person to end the old one before its next date.' : '') }),
      async inspect(db, { customerId, supplier, name, firstDate, lastDate, every = 1, unit, ...b }) {
        requireThat(!customerId !== !supplier, 'Give customerId for an invoice or supplier for a bill, not both')
        const start = date(firstDate, 'First date'), kind = customerId ? 'invoice' : 'bill'
        if (start < businessDay(await savedZone(db))) throw new ToolRefusal('date_passed', 'The first date has already passed.', { next: 'Nothing was scheduled. Record what was already due with pantry.invoice.issue or pantry.bill.record, or with pantry.invoice.draft where the owner reads it first. Then give the next date from today on, if it does repeat.' })
        const common = { ...b, startDate: start, endDate: lastDate, every, unit }
        let body: Data, who: string, contactId: string, total: number
        if (kind === 'invoice') {
          requireThat(!name, 'Only a bill takes a name. Pantry numbers the recurring invoice itself')
          const lines = b.lines.map(({ amount: rate, ...l }: Data) => ({ ...l, rate })), p = await parseInvoice(db, { customerId, issueDate: start, lines, memo: b.memo })
          contactId = p.customer.id; who = p.customer.name; total = p.total
          body = { ...common, customerId, lines, mode: 'draft' }
        } else {
          requireThat(name, 'Give the bill a name, such as Studio rent')
          requireThat(!b.lines.some((l: Data) => l.quantity !== undefined), 'A bill line takes the whole amount, without a quantity')
          const vendor = await activeSupplier(db, supplier), p = await parseBill(db, { vendorId: vendor.id, billDate: start, reference: name, lines: b.lines, memo: b.memo })
          contactId = vendor.id; who = vendor.name; total = p.total
          body = { ...common, vendorId: vendor.id, name }
        }
        const wanted = body.lines.map(line), others = await schedulesOf(db, kind, contactId), held = others.find(o => same((JSON.parse(o.lines) as Data[]).map(line), wanted))
        if (held) throw new ToolRefusal('already_recorded', 'A schedule already prepares these lines for this contact.', { next: `Do not add it again. It is ${held.id}, in Sales & bills under ${kind === 'invoice' ? 'Recurring' : 'Bills, in Recurring bills'}. If a second equal one is agreed, say so in a line’s description.` })
        const contact = (await one(db, 'SELECT revision FROM pt_contacts WHERE id = ?', contactId))!, book = await bookCurrency(db)
        return { count: b.lines.length, source: [contact.revision, total], body: { ...body, kind, total },
          description: `Prepare a draft ${kind} every ${rhythm(every, unit)} from ${start}`, party: who,
          facts: [`Each: ${sum(total, book)}`, lastDate && 'Until ' + lastDate, name && 'Name: ' + name, ...await documentLines(db, b.lines, book), b.memo && 'Memo: ' + b.memo,
            ...others.map(o => `Already repeats for them: ${o.name} every ${rhythm(o.every, o.unit)}, ${sum(beforeTax(o), book)} before tax${o.status === 'paused' ? ', paused' : ''}`),
            kind === 'invoice' ? 'A person approves each one before it goes out' : 'A person checks and posts each one'] }
      },
    }),
  ]
}
