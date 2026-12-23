// The lines of a document the way another product takes them: an amount before
// tax with its tax beside it. Pantry keeps the tax of a bill or journal as a
// line of its own, so it is put back on the cost or sale it belongs to.
import type { Data } from '../core'
import { heldInRetained } from '../opening-splits/documents'
import { net, ownLines } from './common'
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

const itemKey = (doc: Data) => `${doc.credit_date ? 'vendor-credit' : doc.bill_date ? 'bill' : 'invoice'}:${doc.id}`
const retained = (s: Snapshot) => s.accounts.find(a => a.subtype === 'retained')?.id as string | undefined
const inRetained = (s: Snapshot, doc: Data, account: string | null) => Boolean(account) && s.cutovers.length === 1
  && heldInRetained(doc.issue_date ?? doc.bill_date ?? doc.credit_date, s.cutovers[0].cutover_date, s.entity.fiscal_year_start, s.accounts.find(a => a.id === account)?.type)

const ADD = 'Look both up on the original, or add its lines on the Move in page and export again. When the business reports tax on the cash basis, the tax in what was paid on it since the move is in no figure of this package.'
/** The lines of a moved-in item as its split gives them, or why it goes out as one amount. Nothing is worked out from a rate.
 *  The requests, the CSV files and the list of items to complete all follow from this one answer. */
export function openingSplit(s: Snapshot, doc: Data): { lines: DocLine[] } | { why: string } {
  const split = s.splits.get(itemKey(doc)), one = 'so it goes out as one line without tax.'
  if (!split?.lines.length) return { why: `moved in without its tax and its account, ${one} ${ADD}` }
  if (split.open !== (doc.total_cents ?? doc.amount_cents)) return { why: `its amount changed after its lines were given, ${one} Give the lines again on the Move in page and export again.` }
  const unnamed = [...new Set(split.lines.filter(l => l.taxCode === null).map(l => l.taxName))]
  if (unnamed.length) return { why: `its lines are in Pantry, but no tax code is chosen for ${unnamed.map(n => n ? `"${n}"` : 'a line without a tax name').join(' and ')}, ${one} Choose it on the Move in page and export again.` }
  const lines = split.lines.map(l => plain({ description: l.description, amount: l.net, accountId: l.accountId, code: l.taxCode === 'none' ? null : l.taxCode, tax: l.tax }))
  if (s.destination === 'qbo') {
    if (lines.some(l => l.tax && !vatCode(s, l.code))) return { why: `its US sales tax needs a QuickBooks mapping of its own, ${one} The tax is in Pantry under Tax in the invoices and bills that came in open.` }
    // The opening journal has to give up what this document posts, so there must be one such journal and one account it is held in.
    if (s.cutovers.length !== 1) return { why: `its lines are in Pantry, but the books have no single opening entry to take them from, ${one}` }
    if (!retained(s) && lines.some(l => inRetained(s, doc, l.accountId))) return { why: `it is from an earlier year and the books have no retained earnings account, ${one}` }
  }
  return { lines }
}

const reference = (doc: Data) => String(doc.number ?? doc.reference)
export const openingLines = (s: Snapshot, doc: Data) => {
  const split = openingSplit(s, doc)
  return 'lines' in split ? split.lines : [plain({ description: `Open balance of ${reference(doc)}, moved in`, amount: doc.total_cents ?? doc.amount_cents })]
}

export const invoiceLines = (s: Snapshot, doc: Data) => doc.opening ? openingLines(s, doc) : s.invoiceLines.filter(l => l.invoice_id === doc.id)
  .map(l => plain({ description: l.description, quantityMilli: l.quantity_milli, unit: l.unit_cents, amount: l.amount_cents, accountId: l.account_id, itemId: l.item_id, code: vatCode(s, l.tax_code) || l.tax_cents ? l.tax_code : null, tax: l.tax_cents }))

/** Tax the business accounts for itself is not charged by the supplier, so it stays out of the amounts. */
export const billLines = (s: Snapshot, doc: Data) => doc.opening ? openingLines(s, doc) : s.billLines.filter(l => l.bill_id === doc.id && l.tax_role !== 'tax')
  .map(l => plain({ description: l.description, amount: l.amount_cents, accountId: l.account_id, code: l.tax_code ?? null, tax: l.tax_role === 'net' ? l.tax_cents : 0, reverse: l.tax_role === 'reverse' }))

export const total = (lines: DocLine[]) => lines.reduce((n, l) => n + l.amount + l.tax, 0)

/** The opening vendor credits. Their own entry moves an amount within payables, so its lines name no cost. */
export const openingCredit = (s: Snapshot, credit: Data) => s.accounts.find(a => a.id === credit.account_id)?.subtype === 'payable'

const movedIn = (s: Snapshot): { doc: Data; kind: string; contact: string; date: string; sign: 1 | -1; control: 'receivable' | 'payable' }[] => [
  ...s.invoices.filter(d => d.opening).map(doc => ({ doc, kind: doc.kind === 'credit' ? 'Credit note' : 'Invoice', contact: doc.customer_id, date: doc.issue_date, sign: doc.kind === 'credit' ? 1 as const : -1 as const, control: 'receivable' as const })),
  ...s.bills.filter(d => d.opening && d.status !== 'void').map(doc => ({ doc, kind: 'Bill', contact: doc.vendor_id, date: doc.bill_date, sign: 1 as const, control: 'payable' as const })),
  ...s.vendorCredits.filter(d => openingCredit(s, d)).map(doc => ({ doc, kind: 'Supplier credit', contact: doc.vendor_id, date: doc.credit_date, sign: -1 as const, control: 'payable' as const })),
]

/** Moved-in documents of which Pantry does not know everything, each with what is missing. */
export const toComplete = (s: Snapshot) => movedIn(s).flatMap(({ doc, kind, contact, date }) => {
  const split = openingSplit(s, doc), lost = 'lines' in split ? split.lines.filter(l => !l.accountId).map(l => l.description) : []
  const why = 'why' in split ? split.why : lost.length ? `goes out with its tax, but Pantry does not know the account of ${lost.join('; ')}. Look it up on the original, or give it on the Move in page and export again.` : null
  return why ? [{ id: doc.id as string, kind, reference: reference(doc), contact: s.contacts.find(c => c.id === contact)?.name ?? '', date, amount: (doc.total_cents ?? doc.amount_cents) as number, why }] : []
})

/** The moved-in documents that go out with tax the earlier returns counted already, or may have. A cash-basis return at the destination counts it when they are paid. */
export function taxCountedBefore(s: Snapshot) {
  const said = (when: string | null) => movedIn(s).filter(({ doc }) => { const split = openingSplit(s, doc); return 'lines' in split && split.lines.some(l => l.tax) && s.splits.get(itemKey(doc))!.earlierReturns === when }).map(({ doc }) => reference(doc))
  return s.entity.tax_method === 'accrual' ? { counted: [], unknown: [] } : { counted: said('when-invoiced'), unknown: said(null) }
}

/** The opening entry as a journal beside the moved-in documents. What such a document posts itself, to its own accounts and as
 *  tax, leaves the journal, and the receivables or payables line gives way by the same amount: nothing is in the books twice. */
export function openingJournal(s: Snapshot, plan: Plan, entry: string): Data[] {
  const lines = ownLines(s, entry).map(l => ({ ...l })), sent = new Set(plan.operations.filter(op => op.opening).map(op => op.key.slice(op.key.indexOf(':') + 1)))
  const take = (accountId: string, amount: number) => {
    let line = lines.find(l => l.account_id === accountId)
    if (!line) lines.push(line = { entry_id: entry, account_id: accountId, contact_id: null, memo: '', debit_cents: 0, credit_cents: 0 })
    const left = net(line) - amount
    line.debit_cents = Math.max(left, 0); line.credit_cents = Math.max(-left, 0)
  }
  for (const { doc, sign, control } of movedIn(s)) {
    const split = openingSplit(s, doc)
    if (!('lines' in split) || !sent.has(doc.id)) continue
    let moved = 0
    for (const l of split.lines) {
      // Income and costs of an earlier year were closed to retained earnings before the move, so the journal holds them there.
      if (l.accountId) { take(inRetained(s, doc, l.accountId) ? retained(s)! : l.accountId, sign * l.amount); moved += sign * l.amount }
      if (l.tax) { take(vatCode(s, l.code)!.account_id, sign * l.tax); moved += sign * l.tax }
    }
    take(s.accounts.find(a => a.subtype === control)!.id, -moved)
  }
  return lines.filter(l => net(l))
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
