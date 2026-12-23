// The lines of a document the way another product takes them: an amount before
// tax with its tax beside it. Pantry keeps the tax of a bill or journal as a
// line of its own, so it is put back on the cost or sale it belongs to.
import type { Data } from '../core'
import { net } from './common'
import type { Plan, Snapshot } from './types'

export type Side = 'sales' | 'purchases'
/** `accountId` null is an account Pantry does not know. `code` null says nothing about tax. */
export type DocLine = {
  description: string; quantityMilli: number; unit: number; amount: number
  accountId: string | null; itemId: string | null; code: string | null; tax: number; reverse: boolean
}
export const plain = (l: Partial<DocLine> & { amount: number }): DocLine =>
  ({ description: '', quantityMilli: 1000, unit: l.amount, accountId: null, itemId: null, code: null, tax: 0, reverse: false, ...l })

/** A VAT or GST code. A code without a country is a US state sales tax. */
export const vatCode = (s: Snapshot, id: string | null | undefined): Data | undefined => s.taxCodes.find(t => t.id === id && t.country)
export const usesVat = (s: Snapshot) => s.taxCodes.some(t => t.country)

/** The net, tax, tax code and account of a moved-in item, or null when Pantry does not have them.
 *  A move keeps only the amount still open, so there is nothing to read yet and nothing is worked out from a rate.
 *  Once a move stores the split, return its lines here. The requests, the CSV files and the list of
 *  items without a split all follow from this one answer. */
export function openingSplit(_s: Snapshot, _doc: Data): DocLine[] | null {
  return null
}

const reference = (doc: Data) => String(doc.number ?? doc.reference)
export const openingLines = (s: Snapshot, doc: Data) =>
  openingSplit(s, doc) ?? [plain({ description: `Open balance of ${reference(doc)}, moved in`, amount: doc.total_cents ?? doc.amount_cents })]

export const invoiceLines = (s: Snapshot, doc: Data) => doc.opening ? openingLines(s, doc) : s.invoiceLines.filter(l => l.invoice_id === doc.id)
  .map(l => plain({ description: l.description, quantityMilli: l.quantity_milli, unit: l.unit_cents, amount: l.amount_cents, accountId: l.account_id, itemId: l.item_id, code: vatCode(s, l.tax_code) || l.tax_cents ? l.tax_code : null, tax: l.tax_cents }))

/** Tax the business accounts for itself is not charged by the supplier, so it stays out of the amounts. */
export const billLines = (s: Snapshot, doc: Data) => doc.opening ? openingLines(s, doc) : s.billLines.filter(l => l.bill_id === doc.id && l.tax_role !== 'tax')
  .map(l => plain({ description: l.description, amount: l.amount_cents, accountId: l.account_id, code: l.tax_code ?? null, tax: l.tax_role === 'net' ? l.tax_cents : 0, reverse: l.tax_role === 'reverse' }))

export const total = (lines: DocLine[]) => lines.reduce((n, l) => n + l.amount + l.tax, 0)

/** The opening vendor credits. Their own entry moves an amount within payables, so its lines name no cost. */
export const openingCredit = (s: Snapshot, credit: Data) => s.accounts.find(a => a.id === credit.account_id)?.subtype === 'payable'

/** Moved-in documents whose tax and account Pantry does not know. */
export function withoutSplit(s: Snapshot) {
  const row = (kind: string, doc: Data, contact: string, date: string) => ({ id: doc.id as string, kind, reference: reference(doc), contact: s.contacts.find(c => c.id === contact)?.name ?? '', date, amount: (doc.total_cents ?? doc.amount_cents) as number })
  return [...s.invoices.filter(d => d.opening && !openingSplit(s, d)).map(d => row(d.kind === 'credit' ? 'Credit note' : 'Invoice', d, d.customer_id, d.issue_date)),
    ...s.bills.filter(d => d.opening && d.status !== 'void' && !openingSplit(s, d)).map(d => row('Bill', d, d.vendor_id, d.bill_date)),
    ...s.vendorCredits.filter(d => openingCredit(s, d) && !openingSplit(s, d)).map(d => row('Supplier credit', d, d.vendor_id, d.credit_date))]
}

export type JournalLine = Data & { signed: number; code: string | null; side: Side; tax: number }
/** Put the tax lines of a journal back on the amounts they were charged on. The entry says the amount before
 *  tax, not which lines make it up: a tax line that fits no line, or more than one, stays as it is and is named. */
export function journalLines(plan: Plan, source: string, lines: Data[]): JournalLine[] {
  const out = new Map<Data, JournalLine>(lines.map(l => [l, { ...l, signed: net(l), code: null, side: 'purchases' as Side, tax: 0 }]))
  for (const t of lines.filter(l => l.tax_code)) {
    const tax = net(t), before = Math.sign(tax) * t.tax_net_cents
    const free = [...out.values()].filter(l => !l.tax_code && !l.code && Math.sign(l.signed) === Math.sign(tax))
    const exact = free.filter(l => l.signed === before)
    const fits = exact.length === 1 ? exact : exact.length === 0 && free.reduce((n, l) => n + l.signed, 0) === before ? free : []
    if (!fits.length) {
      plan.notes.push({ source, reason: 'The tax of this entry is a separate line, because it fits no single line of the entry or more than one. Give it its tax type by hand.' })
      continue
    }
    let left = tax, base = before
    for (const l of fits) {
      const share = l.signed === base ? left : Math.round(left * l.signed / base)
      l.code = t.tax_code; l.side = t.tax_side; l.tax = share
      left -= share; base -= l.signed
    }
    out.delete(t)
  }
  return [...out.values()]
}
