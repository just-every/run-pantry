import { date, monthBounds, type Data } from '../core'
import { cashFlow } from '../cash-flow'
import { booksCurrent } from '../dashboard'
import { all } from '../db'
import { figureDetail } from '../drilldown'
import { openBalance } from '../invoices'
import { movedInCash } from '../moved-in-cash'
import { requireEntity, savedZone } from '../settings'
import { businessDay } from '../time-zone'
import { findIssues, RECORDED } from '../questions/checks'
import { agentSettings } from '../questions/store'
import { creditRefunds, depositFees } from '../deposit-evidence'
import { link, scopes, statementEvidence } from './invoice-evidence'
import { payablesAging, receivablesAging } from './aging'
import { balances } from './balances'
import { cardSalesNotice } from './card-sales'
import { notCoveredNotice } from './costs'
import { invoicePrints } from './invoice-prints'
import { missingGrants } from './read-grants'
import { day, id, month, readTool, schema } from './tools'

export const investigationTools = [
  readTool({
    name: 'investigation.inspect', scope: 'investigations:read', clause: 'PAN-18', title: 'Investigate open items',
    description: 'Run the native discrepancy checks as of a date. List masked findings, and by grant the month’s issued invoices and credits (invoices:read) and posted bills with open balances and missing documents (bills:read or bills:record). pantry://bill/ID reads one of those bills. A finding with alreadyRecorded true is a bank line whose money is already in the books: match the two with pantry.match.record and never record it again. An invoice with sent false gets no payment reminders; pantry://invoice/ID says what to do. One with voidedOn is cancelled: nothing is owed on it and it was no sale. notCovered appears only when costs or statements are known to be missing from the month, with counts, amounts and what to do. No contact, changes or model calls.',
    input: schema({ period: month, asOf: day }),
  }, async (b, { db, scopes: granted }) => {
    const { start, end } = monthBounds(b.period)
    const findings = await findIssues(db, await agentSettings(db), date(b.asOf))
    const issues = findings.filter(i => i.period === b.period && i.recordDate <= b.asOf).map(i => {
      const key = i.subjectKind as keyof typeof scopes
      const links = Object.hasOwn(scopes, key) && granted.includes(scopes[key]) ? [link(key, i.subjectId)] : []
      return { kind: i.kind, date: i.recordDate, amount: i.amount, ...(i.facts[RECORDED] ? { alreadyRecorded: true } : {}), links }
    })
    const sales = granted.includes(scopes.invoice) ? await all(db, `SELECT id,kind,number,issue_date,total_cents,credit_for,sent_at IS NOT NULL AS sent,void_date
      FROM pt_invoices WHERE status='issued' AND issue_date BETWEEN ? AND ? AND early_reversal_id IS NULL
      ORDER BY issue_date,number`, start, end < b.asOf ? end : b.asOf) : []
    const seesBills = granted.includes(scopes.bill) || granted.includes('bills:record')
    const bills = seesBills ? await all(db, `SELECT b.id,b.bill_date,b.due_date,b.total_cents,
      (b.opening = 1 OR b.evidence_waived IS NOT NULL OR EXISTS (SELECT 1 FROM pt_documents d WHERE d.linked_kind='bill' AND d.linked_id=b.id)) AS documented
      FROM pt_bills b WHERE b.status='posted' AND b.bill_date BETWEEN ? AND ? ORDER BY b.bill_date,b.id`, start, end < b.asOf ? end : b.asOf) : []
    for (const row of sales) {
      row.sent = row.sent === 1
      if (row.void_date && row.void_date <= b.asOf) row.voidedOn = row.void_date
      delete row.void_date
    }
    for (const row of bills) {
      row.documented = row.documented === 1
      row.open_cents = await openBalance(db, 'bill', row.id, row.total_cents, b.asOf)
    }
    return { result: { issues, sales, ...(seesBills ? { bills } : {}),
      ...(b.asOf >= start ? await notCoveredNotice(db, start, end < b.asOf ? end : b.asOf) : {}),
      ...missingGrants(granted, ['invoice', 'bank-line', 'journal', 'payment', 'statement', ...(seesBills ? [] : ['bill' as const])]) }, count: issues.length + sales.length + bills.length }
  }),
  readTool({
    name: 'statement.inspect', scope: 'statements:read', clause: 'PAN-09', title: 'Inspect reconciliation evidence',
    description: 'Inspect balances and blockers by statement ID. Lines, postings and the undo chain require bank-lines:read, journals:read and reconciliations:read respectively.',
    input: schema({ id }),
  }, async (b, { db, scopes }) => {
    const result = await statementEvidence(db, b.id, scopes)
    return { result: { ...result, ...missingGrants(scopes, ['bank-line', 'journal', 'reconciliation']) }, count: 1 + result.lines.length + result.postings.length }
  }),
  readTool({
    name: 'books.inspect', scope: 'books:inspect', clause: 'PAN-15', title: 'Find accounting records',
    description: 'List the chart, sales tax, VAT and GST codes, masked bank accounts and statement IDs for investigation. pantry.balances.inspect gives every account’s balance in one call. today is the date in the company’s own timeZone, which due and overdue follow. cardSalesNotInBooks appears only when Stripe sales, refunds or disputes wait to be booked: amounts are minor units, and next says what to do. cardSalesBookedTwice appears only when a recorded entry repeats one Pantry booked from Stripe. invoicePrints says which of the company’s own details its invoices show. No routing numbers or customer data.',
    input: schema({}),
  }, async (_, { db }) => {
    const accounts = await all(db, 'SELECT id,code,name,type,subtype FROM pt_accounts WHERE active=1 ORDER BY code')
    const banks = await all(db, 'SELECT id,account_id,name,number_last4 FROM pt_bank_accounts ORDER BY name,id')
    const statements = await all(db, 'SELECT id,bank_account_id,start_date,end_date FROM pt_statements ORDER BY end_date,id')
    const taxCodes = await all(db, 'SELECT id,name,state,rate_milli_percent,country,tax_name,treatment,reverse_rate_milli_percent,account_id FROM pt_tax_codes WHERE active=1 ORDER BY name,id')
    const timeZone = await savedZone(db)
    return { result: { timeZone, today: businessDay(timeZone), accounts, banks, statements, taxCodes, ...await invoicePrints(db, taxCodes), ...await cardSalesNotice(db) }, count: accounts.length + banks.length + statements.length + taxCodes.length }
  }),
  readTool({
    name: 'cash_flow.inspect', scope: 'cash-flow:read', clause: 'REPORT-003', title: 'Explain the change in cash',
    description: 'Read posted indirect cash flow for inclusive dates in book currency minor units. Check booksStart and cash accounts. currentThrough and currentSource describe the dashboard as of to. Neither they nor a ledger tie establish interval coverage or bank settlement.',
    input: schema({ from: day, to: day }),
  }, async (b, { db }) => {
    const entity = await requireEntity(db)
    const report = await cashFlow(db, date(b.from), date(b.to))
    const { currentThrough, currentSource } = await booksCurrent(db, report.to)
    // Keep the native tie separate from evidence of reconciliation or close.
    return { count: 1, result: {
      from: report.from, to: report.to, openingDate: report.openingDate,
      method: report.method, basis: report.basis, currency: entity.book_currency, unit: 'minor',
      opening: report.opening, totalOperating: report.totalOperating, totalInvesting: report.totalInvesting,
      totalFinancing: report.totalFinancing, netChange: report.netChange, closing: report.closing,
      balanceSheetChange: report.balanceSheetChange, ties: report.ties,
      booksStart: entity.books_start, predatesBooks: report.from < entity.books_start,
      hasCashAccounts: report.cashAccounts.length > 0,
      currentThrough, currentSource, currentScope: 'dashboard', bankSettlement: 'unverified',
    } }
  }),
  receivablesAging,
  payablesAging,
  balances,
  readTool({
    name: 'report.inspect', scope: 'reports:inspect', clause: 'PAN-12', title: 'Trace a posted figure',
    description: 'Read a cash or accrual profit-and-loss or balance-sheet figure and its posted sources. Use net-income, assets or a ledger account ID. notCovered appears beside a profit-and-loss figure only when something is known to be missing from it: statement lines not in the books, accounts without a statement, a month of sales without costs, or a monthly cost that stopped. Say so wherever you give the profit, and follow its next. Links require the corresponding record grant. For the balance of every account use pantry.balances.inspect, one call for the whole chart.',
    input: schema({ report: { enum: ['profit-and-loss', 'balance-sheet'] }, line: id, from: day, to: day, basis: { enum: ['cash', 'accrual'] } }),
  }, async (b, { db, scopes: granted }) => {
    const entity = await requireEntity(db)
    const detail = await figureDetail(db, { report: b.report, line: b.line, from: date(b.from), to: date(b.to), basis: b.basis }, entity.fiscal_year_start)
    const refunds = granted.includes(scopes.refund) ? await creditRefunds(db) : []
    const invoices = granted.includes(scopes.invoice) ? new Map((await all(db, 'SELECT id,coalesce(credit_for,id) AS invoice FROM pt_invoices')).map(i => [i.id, i.invoice])) : new Map()
    const fees = granted.includes(scopes.fee) ? new Set((await depositFees(db)).map(f => f.id)) : new Set()
    const rows = detail.rows.map((r: Data) => {
      const links = []
      const by = r.settlement?.by
      const invoice = r.record.kind === 'invoice' && invoices.get(r.record.id)
      if (invoice) links.push(link('invoice', invoice))
      if (granted.includes(scopes.payment) && by?.kind === 'payment') links.push(link('payment', by.id))
      for (const refund of refunds) {
        if (by ? by.kind === 'entry' && by.id === refund.journal_id : r.record.kind === 'invoice' && r.record.id === refund.credit_id)
          links.push(link('refund', refund.id))
      }
      if (fees.has(r.entry.id)) links.push(link('fee', r.entry.id))
      if (granted.includes(scopes.journal)) links.push(link('journal', r.entry.id))
      if (granted.includes(scopes['bank-line'])) for (const line of r.bank) links.push(link('bank-line', line.id))
      return { date: r.date, amount: r.amount, account: r.account.code, links }
    })
    const movedIn = b.report === 'profit-and-loss' && b.basis === 'cash' ? await movedInCash(db, b.from, b.to) : null
    return { result: { figure: detail.figure, total: detail.total, ties: detail.ties, currency: entity.book_currency,
      ...(movedIn ? { movedInPayments: { ...movedIn, next: 'Money in these dates for invoices and bills moved in open. This figure leaves it out until those items count. pantry.move_in.items shows what each still waits for. Until then say so wherever you give a cash profit.' } } : {}),
      ...(b.report === 'profit-and-loss' ? await notCoveredNotice(db, b.from, b.to) : {}), rows,
      ...missingGrants(granted, ['journal', 'bank-line', 'invoice', 'payment', 'refund', 'fee']) }, count: rows.length }
  }),
]
