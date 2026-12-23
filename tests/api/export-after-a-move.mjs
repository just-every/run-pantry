// An Australian company moved in from Xero with invoices, bills and a supplier credit still open, kept one month and
// takes its year back. Xero's file gave the lines of all but one bill, and one old tax name was never matched. The requests of the package are posted here by the rules of the destination and must give
// the balances, open items and GST worked out by hand. The rules come from public documentation, not from a real Xero.
import assert from 'node:assert/strict'
import { door } from './move-in-guards.mjs'

const columns = '*ContactName,*InvoiceNumber,*InvoiceDate,*DueDate,Total,TaxTotal,InvoiceAmountPaid,InvoiceAmountDue,*Description,*Quantity,*UnitAmount,LineAmount,*AccountCode,*TaxType,TaxAmount,Currency,Type,Status'
const row = (who, number, day, [total, net, tax, onLine = tax], account, name, type) => `${who},${number},${day},30/06/2026,${total},${tax},0.00,${total},Work,1,${net},${net},${account},${name},${onLine},AUD,${type},Awaiting Payment`
const files = {
  accounts: '*Code,*Name,*Type,*Tax Code\n090,Bank,Bank,BAS Excluded\n200,Sales,Revenue,GST on Income\n400,Materials,Expense,GST on Expenses\n610,Accounts Receivable,Accounts Receivable,BAS Excluded\n800,Accounts Payable,Accounts Payable,BAS Excluded\n820,GST,GST,BAS Excluded\n960,Retained Earnings,Retained Earnings,BAS Excluded\n',
  contacts: '*ContactName,EmailAddress\nFern Cafe,\nGum Supplies,\n',
  trialBalance: 'Trial Balance\nQuarry Lane Gardens\nAs at 31 May 2026\n\nAccount,Debit,Credit,YTD Debit,YTD Credit\nSales (200),,"3,000.00",,"3,000.00"\nMaterials (400),"1,305.00",,"1,305.00",\nBank (090),"1,500.00",,"1,500.00",\nAccounts Receivable (610),"1,320.00",,"1,320.00",\nAccounts Payable (800),,825.00,,825.00\nGST (820),,100.00,,100.00\nRetained Earnings (960),,200.00,,200.00\nTotal,"4,125.00","4,125.00","4,125.00","4,125.00"\n',
  invoices: `${columns}\n${row('Fern Cafe', 'Q-0', '20/05/2025', ['220.00', '200.00', '20.00'], 200, 'GST on Income', 'Sales invoice')}\n${row('Fern Cafe', 'Q-1', '20/05/2026', ['1100.00', '1000.00', '100.00'], 200, 'GST on Income', 'Sales invoice')}\n`,
  bills: `${columns}\n${row('Gum Supplies', 'GS-0', '19/05/2026', ['330.00', '300.00', '30.00'], 400, 'Old GST', 'Bill')}\n${row('Gum Supplies', 'GS-1', '21/05/2026', ['550.00', '500.00', '50.00', '0'], 400, 'GST on Expenses', 'Bill')}\n${row('Gum Supplies', 'GC-1', '22/05/2026', ['55.00', '50.00', '5.00'], 400, 'GST on Expenses', 'Bill credit note')}\n`,
  bankTransactions: 'Account Transactions\nQuarry Lane Gardens\nFor the period 1 May 2026 to 31 May 2026\n\nDate,Source,Description,Reference,Debit,Credit,Running Balance,Gross,Tax\nBank (090)\nOpening Balance,,,,,,"1,500.00",,\nClosing Balance,,,,,,"1,500.00",,\n',
}
const cents = v => Math.round(Number(v?.$decimal ?? 0) * 100)

export async function exportAfterAMove(t) {
  const { h, read, write, untilDone } = await door(t, { legalName: 'Quarry Lane Gardens', entityType: 'other', state: undefined, currency: 'AUD', fiscalYearStart: 7, booksStart: '2026-06-01' })
  const move = { source: 'xero', files, stop: [], banks: [{ account: 'Bank', institution: 'Synthetic Bank', last4: '4411', statementBalance: '1500.00' }] }
  const preview = await read('move_in.preview', move)
  assert.equal(preview.ready, true, JSON.stringify([preview.problem, preview.checks?.filter(c => !c.ok), preview.refused]))
  await untilDone('move_in.continue', 'completed', (await write('move_in.stage', { ...move, fingerprint: preview.fingerprint })).id)
  const [cut] = (await h.view('move-in')).cutovers
  await h.command('move-in.accept', { id: cut.id, revision: cut.revision })
  const { accounts, banks } = await read('books.inspect'), acct = Object.fromEntries(accounts.map(a => [a.code, a.id])), bankAccountId = banks[0].id
  const id = async (table, column, value) => (await h.db.prepare(`SELECT id FROM ${table} WHERE ${column} = ?`).bind(value).first()).id
  const gst = (await write('tax.code.record', { name: 'GST 10%', country: 'AU', taxName: 'GST', treatment: 'standard', rate: '10', accountId: acct[820] })).id
  await write('move_in.split', { taxNames: ['GST on Income', 'GST on Expenses'].map(name => ({ name, taxCode: gst })), earlierReturns: 'when-invoiced' })

  // June: 600.00 of the old invoice comes in, the credit goes to the old bill, and a sale, a bill and a card-shop purchase carry GST.
  await write('receipt.record', { bankAccountId, date: '2026-06-05', amount: '600', reference: 'FERN', invoiceId: await id('pt_invoices', 'number', 'Q-1') })
  await write('credit.apply', { kind: 'supplier', creditId: await id('pt_vendor_credits', 'reference', 'GC-1'), targetId: await id('pt_bills', 'reference', 'GS-1'), amount: '55', date: '2026-06-06' })
  await write('invoice.issue', { customerId: await id('pt_contacts', 'name', 'Fern Cafe'), issueDate: '2026-06-10', dueDate: '2026-07-10', lines: [{ description: 'Hedge', rate: '200', accountId: acct[200], taxCode: gst }] })
  const bill = await write('bill.record', { supplier: 'Gum Supplies', reference: 'GS-2', billDate: '2026-06-12', dueDate: '2026-07-12', lines: [{ description: 'Mulch', accountId: acct[400], amount: '300', taxCode: gst }, { description: 'Levy', accountId: acct[400], amount: '40' }] })
  await write('bill.no_document', { billId: bill.id, reason: 'Synthetic bill' })
  const shop = await write('journal.record', { date: '2026-06-20', memo: 'Gloves', lines: [{ accountId: acct[400], debit: '100' }, { accountId: acct[820], debit: '10', taxCode: gst, taxSide: 'purchases', taxNet: '100' }, { accountId: acct['090'], credit: '110' }] })
  const { id: statementId } = await write('statement.import', { bankAccountId, fileName: 'june.csv', confirmLast4: '4411', start: '2026-06-01', end: '2026-06-30', opening: '1500', closing: '1990', content: 'Date,Description,Amount\n2026-06-05,FERN,600.00\n2026-06-20,GLOVES,-110.00\n' })
  // The purchase has no payment record whose words the bank line could name, so it is matched by hand.
  await write('match.record', { statementId })
  const { id: spent } = await h.db.prepare('SELECT id FROM pt_journal_lines WHERE entry_id = ? AND account_id = ?').bind(shop.id, acct['090']).first()
  await write('match.record', { bankLineIds: [await id('pt_bank_lines', 'amount_cents', -11000)], journalLineIds: [spent] })
  await write('reconciliation.complete', { statementId })
  await write('close.prepare', { period: '2026-06' })
  for (const task of (await read('close.inspect', { period: '2026-06' })).tasks) await write('close.task', { id: task.id, revision: task.revision, done: true, note: 'Checked' })
  await write('period.lock', { period: '2026-06' })

  // By hand, debit positive. Bank 1,500 + 600 - 110. Sales 3,000 + 200. Materials 1,305 + 340 + 100. GST 100 + 20 - 30 - 10.
  const byHand = { '090': 199000, 200: -320000, 400: 174500, 610: 94000, 800: -119500, 820: -8000, 960: -20000 }, openByHand = { 'Q-0': 22000, 'Q-1': 50000, 'INV-0001': 22000, 'GS-0': 33000, 'GS-1': 49500, 'GS-2': 37000 }
  await h.db.prepare("UPDATE pt_entity SET tax_method = 'cash'").run()
  const books = async destination => (await h.view(`portability/export?destination=${destination}&year=2026&format=json`))
  const code = Object.fromEntries(accounts.map(a => [a.id, a.code])), account = ref => code[ref.$ref.split(':')[1]] ?? 'equity'
  const check = (label, sums, open) => {
    assert.deepEqual(Object.fromEntries(Object.entries(sums).filter(([, n]) => n)), byHand, label)
    assert.deepEqual(Object.fromEntries(Object.values(open).filter(o => o.left).map(o => [o.number, o.left])), openByHand, label)
  }

  const xero = await books('xero'), sums = {}, open = {}
  const post = (day, to, n) => { if (day >= '2026-06-01') sums[to] = (sums[to] ?? 0) + n }
  assert.deepEqual([xero.manifest.blockers, xero.manifest.ledgerCoverage.unrepresentedEntries, xero.manifest.status], [[], [], 'requires-destination-mapping-and-verification'])
  for (const { key, path, payload } of xero.transport.operations) {
    const [root, value] = Object.entries(payload)[0], d = value[0]
    if (key.startsWith('ConversionBalances')) {
      assert.deepEqual(value, { Month: 6, Year: 2026 })
      for (const b of payload.ConversionBalances) post('2026-06-01', account(b.AccountCode), cents(b.Balance))
    } else if (['Invoices', 'CreditNotes', 'BankTransactions'].includes(root)) {
      const sales = d.Type.startsWith('ACCREC'), sign = sales || d.Type === 'ACCPAYCREDIT' ? 1 : -1, all = d.LineItems.reduce((n, l) => n + cents(l.LineAmount) + cents(l.TaxAmount), 0)
      for (const l of d.LineItems) { post(d.Date, account(l.AccountCode), -sign * cents(l.LineAmount)); post(d.Date, '820', -sign * cents(l.TaxAmount)) }
      post(d.Date, root === 'BankTransactions' ? '090' : sales ? '610' : '800', sign * all)
      if (root !== 'BankTransactions') open[key] = { number: d.InvoiceNumber ?? d.CreditNoteNumber, left: all, sign }
    } else if (root === 'Payments') {
      const paid = open[d.Invoice.InvoiceID.$ref]
      paid.left -= cents(d.Amount); post(d.Date, '090', paid.sign * cents(d.Amount)); post(d.Date, paid.sign > 0 ? '610' : '800', -paid.sign * cents(d.Amount))
    } else if (root === 'Allocations') for (const k of [/\{ref:([^}]+)\}/.exec(path)[1], d.Invoice.InvoiceID.$ref]) open[k].left -= cents(d.Amount)
  }
  check('Xero', sums, open)
  // GST sits beside the amount it was charged on, with its type on that line, for the moved-in items too. What Pantry does not know is named, not worked out.
  const lines = number => xero.transport.operations.map(op => op.payload.Invoices?.[0]).find(i => i?.InvoiceNumber === number).LineItems.map(l => [l.TaxType.$ref ?? l.TaxType, cents(l.LineAmount), cents(l.TaxAmount)])
  assert.deepEqual(lines('GS-2'), [[`TaxType:${gst}:purchases`, 30000, 3000], ['BASEXCLUDED', 4000, 0]])
  assert.deepEqual([lines('Q-1'), lines('GS-1'), lines('GS-0')], [[[`TaxType:${gst}`, 100000, 10000]], [['BASEXCLUDED', 55000, 0]], [['BASEXCLUDED', 33000, 0]]])
  assert.deepEqual(xero.manifest.notes.map(n => /^(.+?, [\d.]+: (?:moved in without its tax|its lines are in Pantry, but no tax code is chosen for "Old GST")|The returns of the earlier books already counted the tax in [^.]+)/.exec(n.reason)?.[1]).filter(Boolean),
    ['Bill GS-0 of Gum Supplies, 330.00: its lines are in Pantry, but no tax code is chosen for "Old GST"', 'Bill GS-1 of Gum Supplies, 550.00: moved in without its tax', 'The returns of the earlier books already counted the tax in Q-0, Q-1, GC-1'])

  // QuickBooks takes the opening entry as a journal and adds every document to it. What a document posts itself is not in the journal, and
  // the other side of the rest ends at zero. It moves the sale of an earlier year to retained earnings by itself.
  const qbo = await books('qbo'), total = {}, owed = {}, add = (to, n) => { total[to] = (total[to] ?? 0) + n }
  assert.deepEqual(qbo.manifest.blockers.map(b => b.source.split(':')[0]), ['Allocation'], 'only a credit put against a bill needs a person')
  for (const { key, payload: d } of qbo.transport.operations) {
    const kind = key.split(':')[0], sales = kind === 'Invoice', sign = sales || kind === 'VendorCredit' ? 1 : -1
    if (kind === 'Journal') for (const { Amount, JournalEntryLineDetail: x } of d.Line) { const s = x.PostingType === 'Debit' ? 1 : -1; add(account(x.AccountRef.value), s * cents(Amount)); add('820', s * cents(x.TaxAmount)) }
    else if (kind === 'Payment') { add('090', cents(d.TotalAmt)); add('610', -cents(d.TotalAmt)); owed[d.Line[0].LinkedTxn[0].TxnId.$ref].left -= cents(d.TotalAmt) }
    else if (['Invoice', 'Bill', 'VendorCredit'].includes(kind)) {
      const tax = cents(d.TxnTaxDetail.TotalTax), all = d.Line.reduce((n, l) => n + cents(l.Amount), tax)
      for (const l of d.Line) { const to = account(l.SalesItemLineDetail?.ItemRef.value ?? l.AccountBasedExpenseLineDetail.AccountRef.value); add(d.TxnDate < '2025-07-01' && to === '200' ? '960' : to, -sign * cents(l.Amount)) }
      add('820', -sign * tax); add(sales ? '610' : '800', sign * all); owed[key] = { number: d.DocNumber, left: all }
    }
  }
  for (const o of Object.values(owed)) if (['GS-1', 'GC-1'].includes(o.number)) o.left -= 5500
  check('QuickBooks', total, owed)

  // The days before the books start count in locked June, the opening day too. So a tax name matched now waits for the owner, and June's cash figures stay.
  const june = async () => (await h.view('reports/trial-balance?to=2026-06-30&basis=cash')).rows.map(r => [r.code, r.debit - r.credit]), before = await june()
  const late = await write('move_in.split', { taxNames: [{ name: 'Old GST', taxCode: gst }] })
  assert.deepEqual([late.counting, late.waitingForOwner, late.touches.map(t => [t.number, t.days]), await june()], [0, 1, [['GS-0', ['2026-05-31']]], before])
}
