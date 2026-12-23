import type { Data } from '../core'
import { completeCoverage, dimensionBlock, documentSupported, EXCHANGED, exchanged, journalIds, net, ownLines, sourceMappings } from './common'
import { amount } from './format'
import { billLines, invoiceLines, journalLines, openingCredit, openingLines, plain, total, vatCode, type DocLine, type Side } from './lines'
import { block, emptyPlan, mapping, operation, ref, type Plan, type Snapshot } from './types'

/** Xero has a name of its own for an amount outside GST in Australia, and "No Tax" elsewhere. */
export const xeroUntaxed = (s: Snapshot) => s.entity.book_currency === 'AUD' ? { type: 'BASEXCLUDED', name: 'BAS Excluded' } : { type: 'NONE', name: 'No Tax' }

/** Xero's own tax types for the Australian codes that have one meaning. Every other code is matched by a person. */
const AUSTRALIAN: Record<string, Record<Side, [string, string]>> = {
  standard: { sales: ['OUTPUT', 'GST on Income'], purchases: ['INPUT', 'GST on Expenses'] },
  zero: { sales: ['EXEMPTOUTPUT', 'GST Free Income'], purchases: ['EXEMPTEXPENSES', 'GST Free Expenses'] },
}
const xeroOwn = (code: Data | undefined, side: Side) => code?.country === 'AU' && (code.treatment !== 'standard' || code.rate_milli_percent === 10000) ? AUSTRALIAN[code.treatment]?.[side] : undefined
type Taxed = { code: string | null; tax: number }
/** What a CSV line says: Xero's name where it is known, else the name of the code in Pantry. A US code stays empty, as Xero has no name for it. */
export function xeroTaxName(s: Snapshot, l: Taxed, side: Side) {
  const code = vatCode(s, l.code)
  return code ? xeroOwn(code, side)?.[1] ?? code.name : l.tax ? '' : xeroUntaxed(s).name
}

function taxType(plan: Plan, s: Snapshot, l: Taxed, side: Side) {
  const code = vatCode(s, l.code), own = xeroOwn(code, side)
  if (code) return mapping(plan, `TaxType:${code.id}${side === 'purchases' ? ':purchases' : ''}`, `Map ${code.name} on ${side} to the Xero tax type with the same rate that posts to the same tax account.${own ? ` In Xero for Australia that is normally ${own[0]}, ${own[1]}.` : ''}`)
  return l.tax ? mapping(plan, `TaxType:${l.code}`, 'Map the actual Xero tax type with matching rate and liability account.') : xeroUntaxed(s).type
}

const accountCode = (plan: Plan, s: Snapshot, id: string | null, side: Side) => id
  ? mapping(plan, `AccountCode:${id}`, `Use the actual Xero code for Pantry account ${s.accounts.find(a => a.id === id)?.code}.`)
  : mapping(plan, `AccountCode:opening:${side}`, `Choose the ${side === 'sales' ? 'income account for moved-in invoices and credit notes' : 'cost account for moved-in bills and supplier credits'}. Pantry has no record of the original account. The conversion balances already hold the amounts.`)

/** A document with a tax code on any line states its amounts before tax. One without says nothing about tax. */
function documentLines(plan: Plan, s: Snapshot, lines: DocLine[], side: Side, exclusive = lines.some(l => l.code)) {
  return { LineAmountTypes: exclusive ? 'Exclusive' : 'NoTax', LineItems: lines.map(l => ({
    Description: l.description, Quantity: l.quantityMilli / 1000, UnitAmount: amount(l.unit), LineAmount: amount(l.amount), AccountCode: accountCode(plan, s, l.accountId, side),
    ...(l.itemId ? { ItemCode: mapping(plan, `ItemCode:${l.itemId}`, 'Use the actual Xero item Code returned from item creation or mapping.') } : {}),
    TaxType: taxType(plan, s, l, side), ...(exclusive && !l.reverse ? { TaxAmount: amount(l.tax) } : {}) })) }
}

/** What the books held at the end of the cutover day. Xero counts what the documents from before its conversion date
 *  post and adds only the rest, so the documents and these balances are not counted twice. Null when no single
 *  month end holds the opening balances, as Xero converts at the start of a month only. */
export function conversionBalances(s: Snapshot) {
  const days = [...new Set(s.cutovers.map(c => c.cutover_date as string))]
  if (days.length !== 1) return null
  const first = new Date(`${days[0]}T00:00:00Z`)
  first.setUTCDate(first.getUTCDate() + 1)
  if (first.getUTCDate() !== 1) return null
  const before = new Set(s.entries.filter(e => e.entry_date <= days[0]).map(e => e.id)), sums = new Map<string, number>()
  for (const l of s.lines) if (before.has(l.entry_id)) sums.set(l.account_id, (sums.get(l.account_id) ?? 0) + net(l))
  return { day: days[0], month: first.getUTCMonth() + 1, year: first.getUTCFullYear(), entries: s.cutovers.map(c => c.opening_entry_id as string),
    rows: s.accounts.filter(a => sums.get(a.id)).map(a => ({ account: a, amount: sums.get(a.id)! })) }
}

export function xeroPlan(s: Snapshot) {
  const plan = emptyPlan(), held = new Set<string>()
  sourceMappings(plan, s, 'xero')
  const path = (resource: string) => `/api.xro/2.0/${resource}`
  for (const a of s.accounts) {
    if (plan.mappings.some(m => m.key === `Account:${a.id}`)) continue
    const type: Record<string,string> = { asset: 'CURRENT', liability: 'CURRLIAB', equity: 'EQUITY', income: 'REVENUE', expense: 'OVERHEADS' }
    if (a.code.length > 10 || a.name.length > 150) { mapping(plan, `Account:${a.id}`, `Map ${a.code} ${a.name}: source code or name exceeds Xero's field length.`); continue }
    operation(plan, 'Account', a.id, path('Accounts'), { Accounts: [{ Code: a.code, Name: a.name, Type: type[a.type], Description: a.description, TaxType: xeroUntaxed(s).type }] }, 'Accounts.0.AccountID')
  }
  const names = new Map<string, number>()
  for (const c of s.contacts) names.set(c.name.toLowerCase(), (names.get(c.name.toLowerCase()) ?? 0) + 1)
  for (const c of s.contacts) {
    if (names.get(c.name.toLowerCase())! > 1) { mapping(plan, `Contact:${c.id}`, `Resolve the customer or vendor named ${c.name} to the correct existing Xero contact; do not create duplicate names.`); continue }
    operation(plan, 'Contact', c.id, path('Contacts'), { Contacts: [{ Name: c.name, ContactNumber: c.id, ...(c.email ? { EmailAddress: c.email } : {}), ...(c.phone ? { Phones: [{ PhoneType: 'DEFAULT', PhoneNumber: c.phone }] } : {}), ...(c.export_address ? { Addresses: [{ AddressType: 'POBOX', AddressLine1: c.export_address }] } : {}) }] }, 'Contacts.0.ContactID')
  }
  for (const i of s.items) {
    const code = i.sku || i.id
    if (code.length > 30 || i.name.length > 50) { mapping(plan, `ItemCode:${i.id}`, `Map source item ${i.name}: its code or name exceeds Xero's item limit.`); continue }
    const taxed = !vatCode(s, i.tax_code) && i.tax_category === 'taxable'
    operation(plan, 'Item', i.id, path('Items'), { Items: [{ Code: code, Name: i.name, Description: i.description, IsSold: true, IsPurchased: false, IsTrackedAsInventory: false, SalesDetails: { UnitPrice: amount(i.rate_cents), AccountCode: accountCode(plan, s, i.income_account_id, 'sales'), TaxType: taxed ? mapping(plan, `TaxType:${i.tax_code ?? i.id}`, 'Map the actual Xero sales-tax type with the same rate and liability account as this item.') : taxType(plan, s, { code: i.tax_code, tax: 0 }, 'sales') } }] }, 'Items.0.ItemID')
  }
  const start = conversionBalances(s)
  for (const c of s.cutovers) held.add(c.opening_entry_id)
  if (start) operation(plan, 'ConversionBalances', start.day, path('Setup'), { ConversionDate: { Month: start.month, Year: start.year },
    ConversionBalances: start.rows.map(r => ({ AccountCode: accountCode(plan, s, r.account.id, 'sales'), Balance: amount(r.amount) })) }, 'ImportSummary.Organisation.Present', start.entries, true)
  else for (const c of s.cutovers) block(plan, `Journal:${c.opening_entry_id}`, `Xero takes conversion balances for the start of one month. The opening balances of ${c.cutover_date} are not at the end of a month, or there is more than one set of them. Enter them by hand in Xero under Conversion balances.`)
  for (const doc of s.invoices) {
    journalIds(s, doc).forEach(id => held.add(id))
    const credit = doc.kind === 'credit', resource = credit ? 'CreditNotes' : 'Invoices', type = credit ? 'CreditNote' : 'Invoice'
    if (!documentSupported(plan, s, doc, type)) continue
    if (dimensionBlock(plan, `${type}:${doc.id}`, s.invoiceLines.filter(l => l.invoice_id === doc.id))) continue
    if (doc.discount_cents || doc.after_tax_discount_cents) { block(plan, `${type}:${doc.id}`, 'Discounts post to a separate source account. A destination discount-line mapping is required to preserve that account and tax treatment.'); continue }
    const lines = invoiceLines(s, doc)
    if (total(lines) !== doc.total_cents) { block(plan, `${type}:${doc.id}`, 'Invoice lines and tax do not equal the posted total.'); continue }
    operation(plan, type, doc.id, path(resource), { [resource]: [{ Type: credit ? 'ACCRECCREDIT' : 'ACCREC', Contact: { ContactID: ref(`Contact:${doc.customer_id}`) }, Date: doc.issue_date, ...(credit ? { CreditNoteNumber: doc.number } : { InvoiceNumber: doc.number, DueDate: doc.due_date }), Reference: doc.memo, Status: 'AUTHORISED', CurrencyCode: s.entity.book_currency, ...documentLines(plan, s, lines, 'sales', !doc.opening || lines.some(l => l.code)) }] }, `${resource}.0.${credit ? 'CreditNoteID' : 'InvoiceID'}`, journalIds(s, doc), Boolean(doc.opening))
  }
  for (const doc of s.bills) {
    journalIds(s, doc).forEach(id => held.add(id))
    if (!documentSupported(plan, s, doc, 'Bill')) continue
    if (dimensionBlock(plan, `Bill:${doc.id}`, s.billLines.filter(l => l.bill_id === doc.id))) continue
    const lines = billLines(s, doc)
    if (total(lines) !== doc.total_cents) { block(plan, `Bill:${doc.id}`, 'Bill lines do not equal its posted total.'); continue }
    operation(plan, 'Bill', doc.id, path('Invoices'), { Invoices: [{ Type: 'ACCPAY', Contact: { ContactID: ref(`Contact:${doc.vendor_id}`) }, Date: doc.bill_date, DueDate: doc.due_date, InvoiceNumber: doc.reference, Reference: doc.memo, Status: 'AUTHORISED', CurrencyCode: s.entity.book_currency, ...documentLines(plan, s, lines, 'purchases') }] }, 'Invoices.0.InvoiceID', journalIds(s, doc), Boolean(doc.opening))
  }
  for (const credit of s.vendorCredits) {
    held.add(credit.journal_id)
    if (dimensionBlock(plan, `VendorCredit:${credit.id}`, ownLines(s, credit.journal_id))) continue
    const opening = openingCredit(s, credit), lines = opening ? openingLines(s, credit) : [plain({ description: credit.reference, amount: credit.amount_cents, accountId: credit.account_id })]
    operation(plan, 'VendorCredit', credit.id, path('CreditNotes'), { CreditNotes: [{ Type: 'ACCPAYCREDIT', Contact: { ContactID: ref(`Contact:${credit.vendor_id}`) }, Date: credit.credit_date, CreditNoteNumber: credit.reference, Status: 'AUTHORISED', ...documentLines(plan, s, lines, 'purchases') }] }, 'CreditNotes.0.CreditNoteID', [credit.journal_id], opening)
  }
  for (const p of s.payments) {
    held.add(p.journal_id)
    const allocations = s.allocations.filter(a => a.source_kind === 'payment' && a.source_id === p.id), bank = s.banks.find(b => b.id === p.bank_account_id)!
    if (p.reversal_id && s.entries.some(e => e.id === p.reversal_id)) { block(plan, `Payment:${p.id}`, 'Reversed payments need native payment reversal lifecycle replay; source and reversal are both retained.'); continue }
    if (exchanged(s, p, bank.account_id)) { block(plan, `Payment:${p.id}`, EXCHANGED); continue }
    if (allocations.reduce((n,a) => n + a.amount_cents, 0) !== p.amount_cents) { block(plan, `Payment:${p.id}`, 'Unapplied payment requires a destination overpayment or prepayment resource and actual allocation lineage. No cash receipt or bill was invented.'); continue }
    for (const [index,a] of allocations.entries()) operation(plan, 'Payment', `${p.id}:${a.id}`, path('Payments'), { Payments: [{ Invoice: { InvoiceID: ref(`${a.target_kind === 'bill' ? 'Bill' : 'Invoice'}:${a.target_id}`) }, Account: { AccountID: ref(`Account:${bank.account_id}`) }, Date: p.payment_date, Amount: amount(a.amount_cents), Reference: p.reference }] }, 'Payments.0.PaymentID', index === 0 ? [p.journal_id] : [])
  }
  for (const a of s.allocations.filter(a => a.source_kind === 'credit')) {
    const type = a.target_kind === 'bill' ? 'VendorCredit' : 'CreditNote'
    operation(plan, 'Allocation', a.id, path(`CreditNotes/{ref:${type}:${a.source_id}}/Allocations`), { Allocations: [{ Invoice: { InvoiceID: ref(`${a.target_kind === 'bill' ? 'Bill' : 'Invoice'}:${a.target_id}`) }, Amount: amount(a.amount_cents), Date: a.allocation_date }] }, 'Allocations.0.AllocationID')
  }
  for (const e of s.entries) {
    if (held.has(e.id)) continue
    const own = ownLines(s, e.id), bankLines = own.filter(l => s.accounts.find(a => a.id === l.account_id)?.subtype === 'bank')
    if (dimensionBlock(plan, `Journal:${e.id}`, own)) continue
    if (bankLines.length === 2 && own.length === 2 && net(bankLines[0]) === -net(bankLines[1])) {
      const from = bankLines.find(l => net(l) < 0)!, to = bankLines.find(l => net(l) > 0)!
      operation(plan, 'Journal', e.id, path('BankTransfers'), { BankTransfers: [{ FromBankAccount: { AccountID: ref(`Account:${from.account_id}`) }, ToBankAccount: { AccountID: ref(`Account:${to.account_id}`) }, Date: e.entry_date, Amount: amount(net(to)) }] }, 'BankTransfers.0.BankTransferID', [e.id])
      continue
    }
    if (own.some(l => ['receivable','payable','retained'].includes(s.accounts.find(a => a.id === l.account_id)!.subtype))) {
      block(plan, `Journal:${e.id}`, 'Xero prohibits manual journals to A\u002fR, A\u002fP and retained earnings. This source entry needs native document or conversion lifecycle mapping; it was not rewritten to a clearing account.')
      continue
    }
    if (bankLines.length === 1) {
      const bank = bankLines[0], receive = net(bank) > 0, sign = receive ? -1 : 1
      if (own.some(l => l !== bank && net(l) * sign <= 0)) { block(plan, `Journal:${e.id}`, 'Mixed-sign bank split needs explicit destination resource mapping.'); continue }
      const contactIds = [...new Set(own.map(l => l.contact_id).filter(Boolean))]
      if (contactIds.length > 1) { block(plan, `Journal:${e.id}`, 'Bank journal contains multiple contacts; native transaction splitting needs explicit mapping.'); continue }
      const lines = journalLines(plan, `Journal:${e.id}`, own.filter(l => l !== bank)), side = lines.find(l => l.code)?.side ?? 'purchases'
      if (lines.some(l => l.code && l.side !== side)) { block(plan, `Journal:${e.id}`, 'Bank journal has tax on sales and on purchases. Enter it by hand in two parts.'); continue }
      operation(plan, 'Journal', e.id, path('BankTransactions'), { BankTransactions: [{ Type: receive ? 'RECEIVE' : 'SPEND', BankAccount: { AccountID: ref(`Account:${bank.account_id}`) }, Contact: { ContactID: contactIds.length ? ref(`Contact:${contactIds[0]}`) : mapping(plan, `BankContact:${e.id}`, 'Select the real counterparty for this source bank transaction; the source has no contact and none is invented.') }, Date: e.entry_date, Reference: e.memo, Status: 'AUTHORISED',
        ...documentLines(plan, s, lines.map(l => plain({ description: l.memo ?? '', amount: l.signed * sign, accountId: l.account_id, code: l.code, tax: l.tax * sign })), side) }] }, 'BankTransactions.0.BankTransactionID', [e.id])
    } else if (bankLines.length) block(plan, `Journal:${e.id}`, 'Journal has multiple bank accounts and other splits; native bank-resource mapping is required.')
    else {
      const lines = journalLines(plan, `Journal:${e.id}`, own), taxed = lines.some(l => l.code)
      operation(plan, 'Journal', e.id, path('ManualJournals'), { ManualJournals: [{ Narration: e.memo, Date: e.entry_date, Status: 'POSTED', LineAmountTypes: taxed ? 'Exclusive' : 'NoTax', ShowOnCashBasisReports: true, JournalLines: lines.map(l => ({ Description: l.memo, LineAmount: amount(l.signed), AccountCode: accountCode(plan, s, l.account_id, l.side), TaxType: taxType(plan, s, l, l.side), ...(taxed ? { TaxAmount: amount(l.tax) } : {}) })) }] }, 'ManualJournals.0.ManualJournalID', [e.id])
    }
  }
  completeCoverage(plan, s)
  return plan
}
