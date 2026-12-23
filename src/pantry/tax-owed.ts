// VAT or GST for a period: tax on sales less tax on purchases, with the entries
// behind each figure and a tie to the ledger. Sales use the same contributions
// as the sales tax report. On the cash basis both sides count as they are paid.
// Some countries count sales when paid and purchases when billed, so purchases
// can take their own basis. These are the books' figures, not a tax return.
import { cashLines, reportBasis, sameOnCash, type Basis, type CashLine } from './basis'
import { addDays, date, moneyText, requireThat, type Data } from './core'
import { all, one } from './db'
import { COUNT_LATER } from './journal-tax'
import { movedInPayments } from './moved-in-cash'
import { FEE_BILL } from './processor-payouts/fees'
import { balances, prevDay } from './reports'
import { FROM_ITEM_REFUNDS, FROM_SALES, FROM_SALES_RECEIPTS, figureParts, salesTaxContributions, writeOffCredits, writtenOff } from './sales-tax'

type Side = 'sales' | 'purchases'
type Entry = { side: Side; date: string; record: { kind: string; id: string | null; number: string }; code: string; net: number; tax: number; reverseChargeDue: number }

const FROM_BILL = "EXISTS (SELECT 1 FROM pt_bills b WHERE b.journal_id = COALESCE(e.reverses_id, e.id))"
/** Card processor fees billed from a payout without a tax code. */
const UNCODED_FEES = `pt_bills b JOIN pt_bill_lines l ON l.bill_id = b.id WHERE b.status = 'posted' AND b.memo LIKE '${FEE_BILL}%' AND l.tax_code IS NULL`
const FEE_ACCOUNTS = `SELECT l.account_id FROM ${UNCODED_FEES}`
const TAX_ACCOUNTS = 'SELECT id, code, name FROM pt_accounts WHERE id IN (SELECT account_id FROM pt_tax_codes WHERE country IS NOT NULL) ORDER BY code'
const isWriteOff = 'EXISTS (SELECT 1 FROM pt_invoices w WHERE w.journal_id = e.id AND w.write_off = 1)'

function salesRecord(s: Data): Entry['record'] {
  if (s.kind === 'settled') return { kind: s.line.docKind, id: s.line.docId, number: s.line.docRef }
  if (s.kind === 'sales-receipt') return { kind: 'sales-receipt', id: s.line_id.split(':')[0], number: `SR-${String(s.number).padStart(5, '0')}` }
  if (s.kind === 'journal') return { kind: 'journal', id: s.journal_id, number: String(s.journal_number) }
  if (s.kind === 'item-refund') return { kind: 'refund', id: s.refund_id, number: s.number }
  return { kind: s.number.startsWith('CR-') || s.credit_for ? 'credit' : 'invoice', id: s.id, number: s.number }
}

export async function taxOwed(db: D1Database, input: Data) {
  const from = date(input.from, 'From'), to = date(input.to, 'To')
  requireThat(from <= to, 'The period ends on or after it starts')
  const sales = await reportBasis(db, input.basis), purchases: Basis = input.purchasesBasis ? await reportBasis(db, input.purchasesBasis) : sales
  const codes = await all(db, 'SELECT t.*, a.code AS account_code FROM pt_tax_codes t JOIN pt_accounts a ON a.id = t.account_id WHERE t.country IS NOT NULL ORDER BY t.country, t.tax_name, t.rate_milli_percent DESC, t.name')
  const known = new Set(codes.map(c => c.id)), entries = new Map<string, Entry>()
  const put = (side: Side, day: string, record: Entry['record'], code: string, figure: 'net' | 'tax' | 'reverseChargeDue', amount: number) => {
    const key = JSON.stringify([side, day, record.kind, record.id, record.number, code])
    const entry = entries.get(key) ?? { side, date: day, record, code, net: 0, tax: 0, reverseChargeDue: 0 }
    entry[figure] += amount
    entries.set(key, entry)
  }

  let salesWithoutCode = 0
  const [taxedSet, taxedMetric] = figureParts('taxable', sales), [owedSet, owedMetric] = figureParts('owed', sales)
  for (const c of await salesTaxContributions(db, from, to)) {
    const taxable = c.set === taxedSet && c.metric === taxedMetric
    if (c.key === 'exempt' && taxable) salesWithoutCode += c.amount
    if (!known.has(c.key)) continue
    if (taxable) put('sales', c.day, salesRecord(c.source), c.key, 'net', c.amount)
    if (c.set === owedSet && c.metric === owedMetric) put('sales', c.day, salesRecord(c.source), c.key, 'tax', c.amount)
  }

  const lines = purchases === 'cash' || sales === 'cash' ? await cashLines(db, from, to) : []
  // Only a supplier's credit that moved in open carries tax by code.
  if (purchases === 'cash') for (const l of lines) {
    if (l.role !== 'expense' || !l.taxCode || !known.has(l.taxCode)) continue
    const record = { kind: l.docKind === 'bill' ? 'bill' : 'vendor-credit', id: l.docId, number: l.docRef }
    if (l.taxRole === 'net' || l.taxRole === 'reverse') put('purchases', l.date, record, l.taxCode, 'net', l.net)
    else put('purchases', l.date, record, l.taxCode, l.taxRole === 'reverse-output' ? 'reverseChargeDue' : 'tax', l.taxRole === 'reverse-output' ? -l.net : l.net)
  } else for (const l of await all(db, `SELECT b.id, b.reference, e.entry_date, e.reverses_id, l.tax_code, l.tax_role, l.amount_cents, l.tax_cents
    FROM pt_journal_entries e JOIN pt_bills b ON b.journal_id = COALESCE(e.reverses_id, e.id) JOIN pt_bill_lines l ON l.bill_id = b.id
    WHERE e.status = 'posted' AND l.tax_code IS NOT NULL AND e.entry_date BETWEEN ? AND ? ORDER BY e.entry_date, b.reference, l.line_no`, from, to)) {
    const sign = l.reverses_id ? -1 : 1, record = { kind: 'bill', id: l.id, number: l.reference }
    if (l.tax_role === 'tax') { put('purchases', l.entry_date, record, l.tax_code, 'tax', sign * l.amount_cents); continue }
    put('purchases', l.entry_date, record, l.tax_code, 'net', sign * l.amount_cents)
    if (l.tax_role === 'reverse') { put('purchases', l.entry_date, record, l.tax_code, 'tax', sign * l.tax_cents); put('purchases', l.entry_date, record, l.tax_code, 'reverseChargeDue', sign * l.tax_cents) }
  }
  // A journal counts on its own date, whichever way the bills count.
  for (const l of await all(db, `SELECT e.id, e.number, e.entry_date, l.tax_code, l.tax_net_cents, l.debit_cents - l.credit_cents AS tax_cents FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id
    WHERE e.status = 'posted' AND l.tax_side = 'purchases' AND e.entry_date BETWEEN ? AND ? ORDER BY e.entry_date, e.number, l.line_no`, from, to)) {
    const record = { kind: 'journal', id: l.id, number: String(l.number) }
    put('purchases', l.entry_date, record, l.tax_code, 'net', Math.sign(l.tax_cents) * l.tax_net_cents)
    put('purchases', l.entry_date, record, l.tax_code, 'tax', l.tax_cents)
  }

  // A bill and its reversal inside the period leave nothing to report on one day.
  const kept = [...entries.values()].filter(e => e.net || e.tax || e.reverseChargeDue).sort((a, b) => a.date.localeCompare(b.date) || a.record.number.localeCompare(b.record.number))
  const sum = (rows: Entry[], figure: 'net' | 'tax' | 'reverseChargeDue') => rows.reduce((n, e) => n + e[figure], 0)
  const byCode = codes.map(c => {
    const sold = kept.filter(e => e.code === c.id && e.side === 'sales'), bought = kept.filter(e => e.code === c.id && e.side === 'purchases')
    return { id: c.id, name: c.retired_name ?? c.name, tax: c.tax_name, country: c.country, treatment: c.treatment, rate_milli_percent: c.treatment === 'reverse-charge' ? c.reverse_rate_milli_percent : c.rate_milli_percent, account: c.account_id,
      sales: { net: sum(sold, 'net'), tax: sum(sold, 'tax') }, purchases: { net: sum(bought, 'net'), tax: sum(bought, 'tax'), reverseChargeDue: sum(bought, 'reverseChargeDue') } }
  })
  const onSales = sum(kept, 'tax') - sum(kept.filter(e => e.side === 'purchases'), 'tax'), reverseChargeDue = sum(kept, 'reverseChargeDue'), onPurchases = sum(kept.filter(e => e.side === 'purchases'), 'tax')
  const gaps = await uncoded(db, from, to), tie = sales === purchases ? await ledger(db, from, to, sales, byCode, lines) : null
  const left = tie ? tie.accounts.map(a => a.otherEntries) : await Promise.all((await all(db, TAX_ACCOUNTS)).map(a => otherEntries(db, a.id, from, to, 'accrual')))
  // On the cash basis the tax inside such a payment belongs to this period. The earlier books know it and these do not, so the money is named and never counted.
  const moved = await movedInPayments(db, from, to, [...(sales === 'cash' ? ['sales'] : []), ...(purchases === 'cash' ? ['purchases'] : [])])
  const uncodedTax = left.map(rows => rows.filter(e => !e.cashBasisOnly)).some(rows => rows.some(e => !e.countsEarlierTax) && rows.reduce((n, e) => n + e.amount, 0) !== 0)
  return {
    from, to, basis: { sales, purchases }, unit: 'minor' as const, taxOnSales: onSales, reverseChargeDue, taxOnPurchases: onPurchases, owed: onSales + reverseChargeDue - onPurchases,
    codes: byCode, entries: kept, withoutCode: { sales: salesWithoutCode, ...gaps }, movedIn: moved,
    ledger: tie,
    restsOn: [
      sales === 'cash' ? 'Sales and credits count when they are settled.' : 'Sales and credits count on their issue date.',
      purchases === 'cash' ? 'Purchases count when their bill is paid.' : 'Purchases count on their bill date.',
      'Only posted invoices, credits, sales receipts, refunds, bills and journal lines with a tax code count. A journal line counts on its entry date. Drafts, bills waiting for the owner and bank entries do not.',
      ...(uncodedTax ? ['Some entries on the tax account have no tax code and are left out. Money paid to or from the tax office belongs there. Tax on a sale or purchase does not.'] : []),
      ...(gaps.processorFees ? ['Some card processor fees have no VAT or GST code, so no tax inside them is reclaimed. The processor’s tax invoice says whether there is any.'] : []),
      ...(salesWithoutCode ? ['Sales marked exempt without a VAT or GST code are outside these figures. See withoutCode.'] : []),
      ...(gaps.bills.length || gaps.otherExpenses ? ['Some purchases carry no VAT or GST code, so no tax is reclaimed on them. See withoutCode.'] : []),
      ...(moved && (moved.received || moved.paid || moved.creditsUsed || moved.refunded) ? [`The tax inside ${[moved.received && `${moneyText(moved.received)} received on invoices`, moved.paid && `${moneyText(moved.paid)} paid on bills`, moved.creditsUsed && `${moneyText(moved.creditsUsed)} of credits used`, moved.refunded && `${moneyText(moved.refunded)} of credits paid back`].filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' and $1')} that came in from the earlier books is not in these figures, because nobody has said yet what those items are made of. Give their amounts before tax, tax and accounts from the earlier books and it counts here. See movedIn.`] : []),
      'Bad debts, partial recovery, thresholds, rounding rules and return boxes are not worked out.',
      'These are figures from the books, not a tax return. The owner or accountant decides what to file.',
    ],
    next: [
      ...(uncodedTax ? [`Entries on the tax account without a tax code are left out of owed. ${tie ? 'Read each one in ledger otherEntries.' : 'Read the period with one basis for both sides to see them in ledger otherEntries.'} Leave money paid to or from the tax office. For tax on a sale or purchase that no later journal has counted, ${COUNT_LATER}`] : []),
      ...(gaps.processorFees ? [`${(gaps.processorFees / 100).toFixed(2)} of card processor fees have no tax code. Check the processor’s tax invoice, or ask the owner for it. If it charges tax the company may reclaim and no later journal has claimed it, post one journal: debit the tax account with taxCode, taxSide purchases and taxNet, and credit the same amount to the fee expense account. Give fees.taxCode with the next payout.`] : []),
    ],
  }
}

/** Purchases posted in the period without a code, by the date they were entered. */
async function uncoded(db: D1Database, from: string, to: string) {
  const bills = await all(db, `SELECT b.id, b.reference AS number, b.bill_date AS date, SUM(l.amount_cents) AS amount FROM pt_bills b JOIN pt_bill_lines l ON l.bill_id = b.id JOIN pt_accounts a ON a.id = l.account_id
    WHERE b.status = 'posted' AND b.opening = 0 AND b.bill_date BETWEEN ? AND ? AND l.tax_code IS NULL AND a.subtype <> 'tax'
    GROUP BY b.id ORDER BY b.bill_date, b.reference`, from, to)
  const expenses = Number((await one(db, `SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0) AS n FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id JOIN pt_accounts a ON a.id = l.account_id
    WHERE e.status = 'posted' AND e.entry_date BETWEEN ? AND ? AND a.type = 'expense' AND NOT ${FROM_BILL}`, from, to))?.n ?? 0)
  // A journal that claims its own tax has said what its cost belongs to. One that takes the tax out of a billed cost leaves none.
  const claims = await all(db, `SELECT SUM(CASE WHEN a.type = 'expense' THEN l.debit_cents - l.credit_cents ELSE 0 END) AS cost,
      SUM(CASE WHEN l.tax_side = 'purchases' THEN l.tax_net_cents * (CASE WHEN l.debit_cents > 0 THEN 1 ELSE -1 END) ELSE 0 END) AS net,
      SUM(CASE WHEN l.tax_side = 'purchases' THEN l.debit_cents - l.credit_cents ELSE 0 END) AS tax,
      MAX(a.id IN (${FEE_ACCOUNTS})) AS fees
    FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id JOIN pt_accounts a ON a.id = l.account_id
    WHERE e.status = 'posted' AND e.entry_date BETWEEN ? AND ? AND EXISTS (SELECT 1 FROM pt_journal_lines x WHERE x.entry_id = e.id AND x.tax_side = 'purchases')
    GROUP BY e.id`, from, to)
  const left = (c: Data) => Math.sign(c.cost) === Math.sign(c.net) && Math.abs(c.cost) > Math.abs(c.net) ? c.cost - c.net : 0
  const otherExpenses = expenses + claims.reduce((n, c) => n - c.cost + left(c), 0)
  const fees = Number((await one(db, `SELECT COALESCE(SUM(l.amount_cents), 0) AS n FROM ${UNCODED_FEES} AND b.bill_date BETWEEN ? AND ?`, from, to))?.n ?? 0)
  const claimed = claims.filter(c => c.fees && Math.sign(c.cost) === -Math.sign(c.net)).reduce((n, c) => n + c.net + c.tax, 0)
  const waiting = Number((await one(db, "SELECT COUNT(*) AS n FROM pt_bills WHERE status = 'draft' AND bill_date BETWEEN ? AND ?", from, to))?.n ?? 0)
  return { bills, processorFees: Math.max(0, fees - claimed), otherExpenses, waitingBills: waiting }
}

/** An entry that takes tax off its account and puts it back with a code, so tax posted without one counts. */
const COUNTS_EARLIER = `(SELECT SUM(x.credit_cents - x.debit_cents) = 0 AND COUNT(x.tax_code) > 0 FROM pt_journal_lines x WHERE x.entry_id = e.id AND x.account_id = l.account_id)`

/** Posted entries on a tax account that the figures leave out. A journal line with a code is in the figures. */
async function otherEntries(db: D1Database, account: string, from: string, to: string, basis: Basis): Promise<Data[]> {
  const counted = basis === 'cash' ? `(NOT ${sameOnCash()} OR ${FROM_ITEM_REFUNDS} OR ${FROM_SALES_RECEIPTS})` : `((${FROM_SALES} AND NOT ${isWriteOff}) OR ${FROM_SALES_RECEIPTS})`
  // A bill's own tax lines are in the figures. Money billed straight to the account, such as the tax office's own bill, is not.
  const rows = await all(db, `SELECT e.id, e.number, e.entry_date AS date, SUM(l.credit_cents - l.debit_cents)
      + COALESCE((SELECT SUM(CASE WHEN e.reverses_id IS NULL THEN bl.amount_cents ELSE -bl.amount_cents END) FROM pt_bills b JOIN pt_bill_lines bl ON bl.bill_id = b.id
        WHERE b.journal_id = COALESCE(e.reverses_id, e.id) AND bl.tax_role = 'tax' AND bl.account_id = ?), 0) AS amount, ${COUNTS_EARLIER} AS countsEarlierTax
    FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id
    WHERE e.status = 'posted' AND l.account_id = ? AND e.entry_date BETWEEN ? AND ? AND NOT ${counted}
      AND NOT EXISTS (SELECT 1 FROM pt_tax_codes t WHERE t.id = l.tax_code AND t.country IS NOT NULL)
    GROUP BY e.id ORDER BY e.entry_date, e.number`, account, account, from, to)
  return rows.filter(e => e.amount !== 0).map(({ countsEarlierTax, ...e }) => ({ ...e, ...(countsEarlierTax ? { countsEarlierTax: true } : {}) }))
}

/** What the books already count for the same tax near a journal's date: a bill, sale, receipt or other journal
 *  with the same code, amount before tax and tax. Two equal purchases are real, so this informs and refuses nothing. */
export async function countedAlready(db: D1Database, journalId: string) {
  const lines = await all(db, `SELECT e.entry_date, l.tax_code, l.tax_side, SUM(l.tax_net_cents * (CASE WHEN l.debit_cents > 0 THEN 1 ELSE -1 END)) AS net, SUM(l.debit_cents - l.credit_cents) AS tax, ${COUNTS_EARLIER} AS earlier
    FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id WHERE e.id = ? AND l.tax_code IS NOT NULL GROUP BY l.tax_code, l.tax_side`, journalId)
  if (!lines.length) return []
  // Less than a month, so a cost that repeats every month is not named. A journal that counts earlier tax is compared with every other journal.
  const day = lines[0].entry_date, always = lines.some(l => l.earlier), near = { from: addDays(day, -27), to: addDays(day, 27) }
  const { entries } = await taxOwed(db, always ? { from: '1900-01-01', to: '9999-12-31', basis: 'accrual' } : { ...near, basis: 'accrual' })
  const records = new Map<string, Entry>()
  const undone = new Set((await all(db, 'SELECT id FROM pt_journal_entries WHERE reverses_id IS NOT NULL OR reversed_by_id IS NOT NULL')).map(e => e.id))
  for (const e of entries) {
    if (e.record.id === journalId || undone.has(e.record.id) || (e.date < near.from || e.date > near.to) && e.record.kind !== 'journal') continue
    const key = JSON.stringify([e.side, e.code, e.record.kind, e.record.id]), held = records.get(key)
    records.set(key, held ? { ...held, net: held.net + e.net, tax: held.tax + e.tax } : e)
  }
  return [...records.values()].filter(e => lines.some(l => {
    const sign = l.tax_side === 'purchases' ? 1 : -1
    return l.tax_side === e.side && l.tax_code === e.code && sign * l.tax === e.tax && sign * l.net === e.net
  })).map(e => ({ kind: e.record.kind, id: e.record.id, number: e.record.number, date: e.date }))
}

/** Each tax account over the period: what the figures above moved, and every other entry on it, such as a payment to the tax office. */
async function ledger(db: D1Database, from: string, to: string, basis: Basis, codes: Data[], settled: CashLine[]) {
  const accounts = await all(db, TAX_ACCOUNTS), writeOffs = await writeOffCredits(db)
  // What the cash basis moves on a tax account outside the figures: money billed straight to it, the tax of a bad debt, and the tax of a moved-in item set aside until it is paid.
  const outside = (l: CashLine) => l.role === 'set-aside' || (l.role === 'expense' && !l.taxRole) || (l.role === 'tax' && writtenOff(l, writeOffs))
  const opening = new Map((await balances(db, prevDay(from), undefined, basis)).map(b => [b.id, -b.net])), closing = new Map((await balances(db, to, undefined, basis)).map(b => [b.id, -b.net]))
  const rows = []
  for (const a of accounts) {
    const figures = codes.filter(c => c.account === a.id).reduce((n, c) => n + c.sales.tax + c.purchases.reverseChargeDue - c.purchases.tax, 0)
    const others = await otherEntries(db, a.id, from, to, basis)
    if (basis === 'cash') for (const l of settled) if (l.accountId === a.id && outside(l)) others.push({ id: l.docJournalId, number: null, date: l.date, amount: -l.net,
      ...(l.role === 'expense' ? {} : { cashBasisOnly: l.role === 'tax' ? `Tax in ${l.docRef}, which was written off and is not owed` : `Tax in ${l.docRef}, held in the opening balance until the item is settled` }) })
    const open = opening.get(a.id) ?? 0, close = closing.get(a.id) ?? 0, other = others.reduce((n, e) => n + e.amount, 0)
    rows.push({ id: a.id, code: a.code, name: a.name, opening: open, figures, other, closing: close, ties: open + figures + other === close, otherEntries: others })
  }
  return { accounts: rows, ties: rows.every(r => r.ties) }
}
