import type { Data } from '../core'
import { completeCoverage, dimensionBlock, documentSupported, EXCHANGED, exchanged, journalIds, ownLines, sourceMappings } from './common'
import { amount } from './format'
import { billLines, invoiceLines, journalLines, openingCredit, openingJournal, openingLines, plain, total, usesVat, vatCode, type DocLine } from './lines'
import { block, emptyPlan, mapping, operation, ref, type Snapshot } from './types'

/** Native resources represent document journals once; remaining posted journals use JournalEntry. */
export function qboPlan(s: Snapshot) {
  const plan = emptyPlan(), held = new Set<string>(), vat = usesVat(s)
  sourceMappings(plan, s, 'qbo')
  // The opening journal and the moved-in documents both name this account, for the same amounts on opposite sides, so it ends at zero.
  const opening = () => mapping(plan, 'Account:opening', 'Select the existing QBO account Opening Balance Equity. The opening journal and the moved-in invoices, bills and credits post the same amounts to it on opposite sides, so it ends at zero. An amount whose own account Pantry knows is on that account instead, and in the document only.')
  const account = (id: string | null) => id ? ref(`Account:${id}`) : opening()
  // QBO keeps the sales and purchase rate of a VAT or GST under one tax code. A US company marks lines TAX or NON instead.
  const taxCode = (l: { code: string | null }) => {
    const code = vatCode(s, l.code)
    return code ? mapping(plan, `TaxCode:${code.id}`, `Map ${code.name} to the actual QBO tax code with the same rate that posts to the same tax account.`)
      : mapping(plan, 'TaxCode:none', 'Select the QBO tax code for an amount outside VAT or GST, usually named Out of Scope or No GST.')
  }
  const taxed = (lines: DocLine[]): Data => vat ? { GlobalTaxCalculation: 'TaxExcluded', TxnTaxDetail: { TotalTax: amount(lines.reduce((n, l) => n + l.tax, 0)) } } : {}
  const costs = (lines: DocLine[]) => lines.map(l => ({ DetailType: 'AccountBasedExpenseLineDetail', Description: l.description, Amount: amount(l.amount), AccountBasedExpenseLineDetail: { AccountRef: { value: account(l.accountId) }, ...(vat ? { TaxCodeRef: { value: taxCode(l) } } : {}) } }))
  const path = (resource: string) => `/v3/company/{realmId}/${resource.toLowerCase()}`
  for (const a of s.accounts) {
    if (plan.mappings.some(m => m.key === `Account:${a.id}`)) continue
    const type: Record<string,string> = { asset: 'Other Current Asset', liability: 'Other Current Liability', equity: 'Equity', income: 'Income', expense: 'Expense' }
    operation(plan, 'Account', a.id, path('account'), { Name: a.name, AcctNum: a.code, AccountType: type[a.type], ...(a.type === 'equity' ? { AccountSubType: mapping(plan, `EquityDetail:${a.id}`, `Select the actual non-system QBO equity detail type for ${a.code} ${a.name}; do not create another opening-balance system account.`) } : {}), Description: a.description }, 'Account.Id')
  }
  const names = new Map<string, number>()
  for (const c of s.contacts) names.set(c.name.toLowerCase(), (names.get(c.name.toLowerCase()) ?? 0) + 1)
  for (const c of s.contacts) {
    const type = c.kind === 'customer' ? 'Customer' : 'Vendor', key = `${type}:${c.id}`
    if (names.get(c.name.toLowerCase())! > 1) { mapping(plan, key, `Resolve duplicate QBO display name ${c.name} against the actual destination contact.`); continue }
    operation(plan, type, c.id, path(type), { DisplayName: c.name, ...(c.email ? { PrimaryEmailAddr: { Address: c.email } } : {}), ...(c.phone ? { PrimaryPhone: { FreeFormNumber: c.phone } } : {}), ...(c.export_address ? { BillAddr: { Line1: c.export_address } } : {}) }, `${type}.Id`)
  }
  for (const i of s.items) operation(plan, 'Item', i.id, path('item'), { Name: i.name, Type: i.kind === 'service' ? 'Service' : 'NonInventory', ...(i.sku ? { Sku: i.sku } : {}), Description: i.description, UnitPrice: amount(i.rate_cents), IncomeAccountRef: { value: ref(`Account:${i.income_account_id}`) }, Taxable: i.tax_category === 'taxable' }, 'Item.Id')
  for (const doc of s.invoices) {
    journalIds(s, doc).forEach(id => held.add(id))
    const type = doc.kind === 'credit' ? 'CreditMemo' : 'Invoice', source = `${type}:${doc.id}`
    if (!documentSupported(plan, s, doc, type)) continue
    if (dimensionBlock(plan, source, s.invoiceLines.filter(l => l.invoice_id === doc.id))) continue
    const lines = invoiceLines(s, doc)
    if (lines.some(l => l.tax && !vatCode(s, l.code)) || doc.discount_cents || doc.after_tax_discount_cents) { block(plan, source, 'Tax and discount postings require QBO tax-service and discount-account mappings; no tax or discount amounts were silently changed.'); continue }
    if (total(lines) !== doc.total_cents) { block(plan, source, 'Invoice line total differs from the recorded posted total.'); continue }
    const item = (l: DocLine) => l.itemId ? ref(`Item:${l.itemId}`) : l.accountId ? mapping(plan, `SalesItem:${l.accountId}`, 'Select an existing QBO product or service with this exact income account for source invoice lines without an item; Pantry does not invent one.')
      : mapping(plan, 'SalesItem:opening', 'Select a QBO product or service whose income account is Opening Balance Equity, for moved-in invoices and credits. Use it for lines whose own account Pantry does not know: their sales are in the opening journal.')
    const payload: Data = { DocNumber: doc.number, TxnDate: doc.issue_date, ...(type === 'Invoice' ? { DueDate: doc.due_date } : {}), CustomerRef: { value: ref(`Customer:${doc.customer_id}`) }, PrivateNote: doc.memo, ...taxed(lines), Line: lines.map(l => ({ DetailType: 'SalesItemLineDetail', Description: l.description, Amount: amount(l.amount), SalesItemLineDetail: { ItemRef: { value: item(l) }, Qty: l.quantityMilli / 1000, UnitPrice: amount(l.unit), TaxCodeRef: { value: vat ? taxCode(l) : 'NON' } } })) }
    operation(plan, type, doc.id, path(type), payload, `${type}.Id`, journalIds(s, doc), Boolean(doc.opening))
  }
  for (const doc of s.bills) {
    journalIds(s, doc).forEach(id => held.add(id))
    if (!documentSupported(plan, s, doc, 'Bill')) continue
    if (dimensionBlock(plan, `Bill:${doc.id}`, s.billLines.filter(l => l.bill_id === doc.id))) continue
    const lines = billLines(s, doc)
    if (total(lines) !== doc.total_cents) { block(plan, `Bill:${doc.id}`, 'Bill lines do not equal its posted total.'); continue }
    operation(plan, 'Bill', doc.id, path('bill'), { DocNumber: doc.reference, TxnDate: doc.bill_date, DueDate: doc.due_date, VendorRef: { value: ref(`Vendor:${doc.vendor_id}`) }, PrivateNote: doc.memo, ...taxed(lines), Line: costs(lines) }, 'Bill.Id', journalIds(s, doc), Boolean(doc.opening))
  }
  for (const credit of s.vendorCredits) {
    held.add(credit.journal_id)
    if (dimensionBlock(plan, `VendorCredit:${credit.id}`, ownLines(s, credit.journal_id))) continue
    const movedIn = openingCredit(s, credit), lines = movedIn ? openingLines(s, credit) : [plain({ description: credit.reference, amount: credit.amount_cents, accountId: credit.account_id })]
    operation(plan, 'VendorCredit', credit.id, path('vendorcredit'), { DocNumber: credit.reference, TxnDate: credit.credit_date, VendorRef: { value: ref(`Vendor:${credit.vendor_id}`) }, ...taxed(lines), Line: costs(lines) }, 'VendorCredit.Id', [credit.journal_id], movedIn)
  }
  for (const p of s.payments) {
    held.add(p.journal_id)
    const source = `Payment:${p.id}`, allocations = s.allocations.filter(a => a.source_kind === 'payment' && a.source_id === p.id)
    if (p.reversal_id && s.entries.some(e => e.id === p.reversal_id)) { block(plan, source, 'Payment reversal needs native destination payment deletion or reversal lifecycle replay.'); continue }
    const bank = s.banks.find(b => b.id === p.bank_account_id)!
    if (exchanged(s, p, bank.account_id)) { block(plan, source, EXCHANGED); continue }
    if (p.direction === 'received') operation(plan, 'Payment', p.id, path('payment'), {
      TxnDate: p.payment_date, TotalAmt: amount(p.amount_cents), CustomerRef: { value: ref(`Customer:${p.contact_id}`) }, DepositToAccountRef: { value: ref(`Account:${bank.account_id}`) }, PaymentRefNum: p.reference, PrivateNote: p.memo,
      Line: allocations.map(a => ({ Amount: amount(a.amount_cents), LinkedTxn: [{ TxnId: ref(`Invoice:${a.target_id}`), TxnType: 'Invoice' }] })),
    }, 'Payment.Id', [p.journal_id])
    else {
      if (allocations.reduce((n,a) => n + a.amount_cents, 0) !== p.amount_cents) { block(plan, source, 'Unapplied vendor payment cannot be converted to a BillPayment without inventing a bill.'); continue }
      if (s.accounts.find(a => a.id === bank.account_id)?.type === 'liability') { block(plan, source, 'Card bill payments require explicit QBO CreditCardPayment instrument mapping.'); continue }
      operation(plan, 'BillPayment', p.id, path('billpayment'), { TxnDate: p.payment_date, TotalAmt: amount(p.amount_cents), VendorRef: { value: ref(`Vendor:${p.contact_id}`) }, PayType: 'Check', CheckPayment: { BankAccountRef: { value: ref(`Account:${bank.account_id}`) }, PrintStatus: 'NotSet' }, PrivateNote: p.memo, Line: allocations.map(a => ({ Amount: amount(a.amount_cents), LinkedTxn: [{ TxnId: ref(`Bill:${a.target_id}`), TxnType: 'Bill' }] })) }, 'BillPayment.Id', [p.journal_id])
    }
  }
  for (const a of s.allocations.filter(a => a.source_kind === 'credit')) block(plan, `Allocation:${a.id}`, 'QBO credit application needs an explicit zero-cash credit-to-document linking operation. The original allocation is retained; do not import as a new cash payment.')
  for (const e of s.entries) {
    if (held.has(e.id)) continue
    const movedIn = s.cutovers.some(c => c.opening_entry_id === e.id), own = movedIn ? openingJournal(s, plan, e.id) : ownLines(s, e.id)
    // The moved-in documents can post all of a small company's opening balances. Then they stand for the entry.
    if (!own.length) { plan.operations.find(op => op.opening)?.journalIds.push(e.id); continue }
    if (dimensionBlock(plan, `Journal:${e.id}`, own)) continue
    const owed = (l: Data) => ['receivable','payable'].includes(s.accounts.find(a => a.id === l.account_id)!.subtype)
    if (!movedIn && own.some(l => owed(l) && !l.contact_id)) { block(plan, `Journal:${e.id}`, 'QBO requires a customer or vendor on each A\u002fR or A\u002fP journal line; the source line has none.'); continue }
    const lines = vat ? journalLines(plan, `Journal:${e.id}`, own) : own.map(l => ({ ...l, signed: l.debit_cents - l.credit_cents, code: null, side: 'purchases', tax: 0 }) as Data)
    operation(plan, 'Journal', e.id, path('journalentry'), { TxnDate: e.entry_date, ...(e.number === null ? {} : { DocNumber: String(e.number) }), PrivateNote: e.memo, ...(lines.some(l => l.code) ? { GlobalTaxCalculation: 'TaxExcluded' } : {}), Line: lines.map(l => {
      const c = s.contacts.find(c => c.id === l.contact_id), type = c?.kind === 'customer' ? 'Customer' : 'Vendor'
      return { Description: l.memo, Amount: amount(Math.abs(l.signed)), DetailType: 'JournalEntryLineDetail', JournalEntryLineDetail: { PostingType: l.signed > 0 ? 'Debit' : 'Credit', AccountRef: { value: movedIn && owed(l) ? opening() : account(l.account_id) }, ...(c ? { Entity: { Type: type, EntityRef: { value: ref(`${type}:${c.id}`) } } } : {}), ...(l.code ? { TaxCodeRef: { value: taxCode(l as { code: string }) }, TaxApplicableOn: l.side === 'sales' ? 'Sales' : 'Purchase', TaxAmount: amount(Math.abs(l.tax)) } : {}) } }
    }) }, 'JournalEntry.Id', [e.id], movedIn)
  }
  completeCoverage(plan, s)
  return plan
}
