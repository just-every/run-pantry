import type { Data } from '../core'
import { csv, csvNumber as decimal } from './format'
import { billLines, invoiceLines, journalLines as withTax, openingJournal, toComplete, usesVat, vatCode, type DocLine } from './lines'
import { emptyPlan, type Destination, type Plan, type Snapshot } from './types'
import { conversionBalances, xeroTaxName, xeroUntaxed } from './xero'

export type ExportFile = { name: string; data: string | Uint8Array }

export function recordFiles(s: Snapshot, destination: Destination, plan: Plan): ExportFile[] {
  const account = (id: string) => s.accounts.find(a => a.id === id)!, contact = (id: string) => s.contacts.find(c => c.id === id)!
  const journalIds = new Set(plan.operations.filter(op => /\/(journalentry|ManualJournals)$/.test(op.path)).flatMap(op => op.journalIds))
  // The plan already names a tax line that fits nothing, so the second reading here needs no notes.
  // These files have room for VAT and GST beside an amount. A US sales tax stays a row of its own, or the entry would not balance.
  const openingEntries = new Set(s.cutovers.map(c => c.opening_entry_id)), rowsOf = (id: string) => s.lines.filter(l => l.entry_id === id).map(l => vatCode(s, l.tax_code) ? l : { ...l, tax_code: null })
  const journals = s.entries.filter(e => journalIds.has(e.id)).flatMap(e => withTax(emptyPlan(), '', openingEntries.has(e.id) ? openingJournal(s, plan, e.id) : rowsOf(e.id)).map(l => ({ e, l })))
  const vat = usesVat(s), owed = (id: string) => ['receivable','payable'].includes(account(id).subtype)
  const files: ExportFile[] = [], add = (name: string, rows: unknown[][]) => files.push({ name, data: csv(rows) })
  if (destination === 'qbo') {
    const types: Record<string,string> = { asset:'Other Current Asset', liability:'Other Current Liability', equity:'Equity', income:'Income', expense:'Expense' }
    add('qbo/chart-of-accounts.csv', [['Account Number','Account Name','Account Type'], ...s.accounts.map(a => [a.code,a.name,a.subtype === 'receivable' ? 'Accounts Receivable (A\u002fR)' : a.subtype === 'payable' ? 'Accounts Payable (A\u002fP)' : a.subtype === 'bank' ? a.type === 'liability' ? 'Credit Card' : 'Bank' : types[a.type]])])
    for (const kind of ['customer','vendor']) add(`qbo/${kind}s.csv`, [['Name','Email','Phone','Address'], ...s.contacts.filter(c => c.kind === kind).map(c => [c.name,c.email,c.phone,c.export_address])])
    add('qbo/products-and-services.csv', [['Product\u002fService Name','Sales Description','SKU','Type','Sales Price\u002fRate','Income Account'], ...s.items.map(i => [i.name,i.description,i.sku,i.kind === 'service' ? 'Service' : 'NonInventory',decimal(i.rate_cents),account(i.income_account_id).name])])
    add('qbo/journals.csv', [['Journal No.','Journal Date','Account Name','Description','Debits','Credits','Name',...(vat ? ['Tax Code','Tax Amount'] : [])], ...journals.map(({ e, l }) =>
      [e.number ?? e.id,e.entry_date,openingEntries.has(e.id) && owed(l.account_id) ? 'Opening Balance Equity' : account(l.account_id).name,l.memo || e.memo,l.signed > 0 ? decimal(l.signed) : '',l.signed < 0 ? decimal(-l.signed) : '',l.contact_id ? contact(l.contact_id).name : '',
        ...(vat ? [vatCode(s, l.code)?.name ?? '', l.tax ? decimal(Math.abs(l.tax)) : ''] : [])])])
  } else {
    const types: Record<string,string> = { asset:'Current Asset', liability:'Current Liability', equity:'Equity', income:'Revenue', expense:'Overhead' }
    add('xero/chart-of-accounts.csv', [['Code','Name','Type','Tax Code','Description','Balance'], ...s.accounts.map(a => [a.code,a.name,a.subtype === 'bank' ? a.type === 'liability' ? 'Credit Card' : 'Bank' : types[a.type],xeroUntaxed(s).name,a.subtype === 'bank' ? '' : a.description,''])])
    add('xero/contacts.csv', [['ContactName','EmailAddress','PhoneNumber','POAddressLine1'], ...s.contacts.map(c => [c.name,c.email,c.phone,c.export_address])])
    add('xero/items.csv', [['ItemCode','ItemName','SalesDescription','SalesUnitPrice','SalesAccount','SalesTaxRate'], ...s.items.map(i => [i.sku || i.id,i.name,i.description,decimal(i.rate_cents),account(i.income_account_id).code,!vatCode(s, i.tax_code) && i.tax_category === 'taxable' ? '' : xeroTaxName(s, { code:i.tax_code,tax:0 }, 'sales')])])
    add('xero/journals.csv', [['Narration','Date','Description','AccountCode','TaxRate','Amount','TrackingName1','TrackingOption1','TrackingName2','TrackingOption2'], ...journals.map(({ e, l }) =>
      [e.memo,e.entry_date,l.memo,account(l.account_id).code,xeroTaxName(s, l, l.side),decimal(l.signed),'','','',''])])
    const start = conversionBalances(s)
    if (start) add('xero/conversion-balances.csv', [['AccountCode','AccountName','Debit','Credit'], ...start.rows.map(r => [r.account.code,r.account.name,r.amount > 0 ? decimal(r.amount) : '',r.amount < 0 ? decimal(-r.amount) : ''])])
  }
  // Open-document files preserve original lines and original totals, never prorated made-up invoice lines.
  // Payments and credit allocations are in transport and source files and must be replayed to reach the open amounts.
  const supported = new Set(plan.operations.map(op => op.key)), open = (kind: string, items: Data[], docs: Data[]) => {
    const ids = new Set(items.filter(i => supported.has(`${kind}:${i.id}`)).map(i => i.id))
    return docs.filter(d => ids.has(d.id))
  }
  const invoices = open('Invoice', s.receivables.items, s.invoices).flatMap(i => invoiceLines(s, i).map(l => ({ i, l }))), bills = open('Bill', s.payables.items, s.bills).flatMap(b => billLines(s, b).map(l => ({ b, l })))
  if (destination === 'qbo') {
    // A moved-in document has no item or cost of its own: its other side is Opening Balance Equity.
    const tax = (l: DocLine) => vat ? [vatCode(s, l.code)?.name ?? '',decimal(l.tax)] : [], other = 'Opening Balance Equity'
    add('qbo/open-invoices.csv', [['Invoice No.','Customer','Invoice Date','Due Date','Item (Product\u002fService)','Item Description','Item Quantity','Item Rate','Item Amount',...(vat ? ['Item Tax Code','Item Tax Amount'] : [])], ...invoices.map(({ i, l }) =>
      [i.number,contact(i.customer_id).name,i.issue_date,i.due_date,l.accountId ? s.items.find(i => i.id === l.itemId)?.name ?? '' : other,l.description,decimal(l.quantityMilli,3),decimal(l.unit),decimal(l.amount),...tax(l)])])
    add('qbo/open-bills.csv', [['Bill No.','Supplier','Bill Date','Due Date','Account','Line Description','Line Amount',...(vat ? ['Line Tax Code','Line Tax Amount'] : [])], ...bills.map(({ b, l }) =>
      [b.reference,contact(b.vendor_id).name,b.bill_date,b.due_date,l.accountId ? account(l.accountId).name : other,l.description,decimal(l.amount),...tax(l)])])
  } else {
    const headers = ['ContactName','InvoiceNumber','InvoiceDate','DueDate','Description','Quantity','UnitAmount','AccountCode','TaxType','TaxAmount','Currency'], code = (l: DocLine) => l.accountId ? account(l.accountId).code : ''
    add('xero/open-invoices.csv', [headers, ...invoices.map(({ i, l }) =>
      [contact(i.customer_id).name,i.number,i.issue_date,i.due_date,l.description,decimal(l.quantityMilli,3),decimal(l.unit),code(l),xeroTaxName(s, l, 'sales'),decimal(l.tax),s.entity.book_currency])])
    add('xero/open-bills.csv', [headers, ...bills.map(({ b, l }) =>
      [contact(b.vendor_id).name,b.reference,b.bill_date,b.due_date,l.description,1,decimal(l.amount),code(l),xeroTaxName(s, l, 'purchases'),decimal(l.tax),s.entity.book_currency])])
  }
  const incomplete = toComplete(s)
  if (incomplete.length) add('review/moved-in-items-to-complete.csv', [['Kind','Reference','Contact','Date','Amount open at the move','Source ID','What is missing'], ...incomplete.map(i => [i.kind,i.reference,i.contact,i.date,decimal(i.amount),i.id,i.why])])
  add('review/open-balances.csv', [['Kind','Source ID','Contact','Reference','Original total','Remaining at export'], ...[['invoice',s.receivables],['bill',s.payables]].flatMap(([kind,r]) => (r as Data).items.map((i: Data) => [kind,i.id,i.contact,i.ref,decimal(i.total_cents),decimal(i.open)]))])
  for (const [label,tb] of [['opening',s.opening],['closing',s.closing]] as const) add(`review/${label}-trial-balance.csv`, [['Account code','Account','Debit','Credit'], ...tb.rows.map((r:Data) => [r.code,r.name,decimal(r.debitBalance),decimal(r.creditBalance)]),['','Total',decimal(tb.debit),decimal(tb.credit)]])
  const source = { accounts:s.accounts, contacts:s.contacts, items:s.items, postedEntries:s.entries, postedLines:s.lines, invoices:s.invoices, invoiceLines:s.invoiceLines,
    bills:s.bills, billLines:s.billLines, payments:s.payments, vendorCredits:s.vendorCredits, allocations:s.allocations,
    salesReceipts:s.salesReceipts, salesReceiptLines:s.salesReceiptLines, salesDeposits:s.salesDeposits, salesDepositReceipts:s.salesDepositReceipts, taxCodes:s.taxCodes, openingSplits:[...s.splits.values()] }
  for (const [key,value] of Object.entries(source)) files.push({ name:`source/${key}.json`, data:JSON.stringify(value,null,2) })
  return files
}
