// Fees become the processor's own bill, one for each month they were charged in,
// paid out of clearing. A bill keeps the tax inside a fee with its rate, so the
// VAT or GST report counts it. A fee Pantry cannot bill waits by name.
import { billRules } from '../bill-approval'
import { sourceDocument } from '../contacts'
import type { Context } from '../context'
import { period, requireThat, scale, type Data } from '../core'
import { all, one, type Sql } from '../db'
import { billWrites } from '../payables'
import { purchaseCodes, ROUNDING } from '../vat'
import type { Clearing } from './accounts'
import { clearingPayment, type Calendar } from './post'
import { plain, sum, type Payout, type PayoutLine } from './shape'

export type FeeGroup = { id: string; type: 'fees'; date: string; gross: number; fee: number; month: string; lines: PayoutLine[] }
/** How the memo of a payout's fee bill starts. */
export const FEE_BILL = 'Fees taken from payout '
export const feeLineId = (payoutId: string, month: string) => `fees:${payoutId}:${month}`

/** Fees by the month they were charged in, less those Pantry's own Stripe connection booked. A month left with a returned fee joins the payout's own month. */
export function feeGroups(p: Payout, days: Calendar, own: Map<string, number>): FeeGroup[] {
  const groups = new Map<string, FeeGroup>()
  const put = (day: string, lines: PayoutLine[]) => {
    const month = period(day), held = groups.get(month) ?? { id: feeLineId(p.id, month), type: 'fees' as const, date: day, gross: 0, fee: 0, month, lines: [] }
    groups.set(month, { ...held, date: held.date > day ? held.date : day, gross: held.gross - sum(lines, l => l.fee), lines: [...held.lines, ...lines] })
  }
  for (const line of p.lines) {
    const fee = line.fee - (own.get(line.id) ?? 0)
    if (fee) put(line.date, [{ ...line, fee }])
  }
  for (const [month, group] of [...groups]) if (group.gross > 0 && month !== period(p.arrivalDate)) { groups.delete(month); put(p.arrivalDate, group.lines) }
  return [...groups.values()].filter(g => g.gross !== 0).map(g => ({ ...g, date: days.on(g.date) })).sort((a, b) => a.id < b.id ? -1 : 1)
}

/** What the fee bill says: the cost before tax with its code, and any fee the processor charged no tax on. */
function costs(total: number, lines: PayoutLine[], code: Data | null): { net: number; tax: number; taxCode?: string }[] | string {
  const known = lines.some(l => l.feeTax !== null), tax = sum(lines, l => l.feeTax ?? 0)
  if (!code) return tax ? `The fees include ${plain(tax)} of tax. Missing: the VAT or GST code for it in fees.taxCode.` : [{ net: total, tax: 0 }]
  if (!code.rate_milli_percent) return tax ? `The fees include ${plain(tax)} of tax and ${code.name} charges none. Choose the code with the processor’s rate.` : [{ net: total, tax: 0, taxCode: code.id }]
  if (!known) { const inside = scale(total, code.rate_milli_percent, 100000 + code.rate_milli_percent); return [{ net: total - inside, tax: inside, taxCode: code.id }] }
  const taxed = lines.filter(l => l.feeTax), net = sum(taxed, l => l.fee - l.feeTax!), rest = total - net - tax
  if (tax < 0 || net < 0 || rest < 0) return 'Returned fees are more than the taxed or untaxed fees left in this month. Settle them with pantry.payout.resolve.'
  if (Math.abs(tax - scale(net, code.rate_milli_percent, 100000)) > ROUNDING + taxed.length) return `The fees include ${plain(tax)} of tax on ${plain(net)}, which is not ${code.name}. Choose the code with the processor’s rate.`
  return [...(net ? [{ net, tax, taxCode: code.id as string }] : []), ...(rest ? [{ net: rest, tax: 0 }] : [])]
}

/** The processor's own record of each fee, kept with the bill as its document. */
const evidence = (p: Payout, g: FeeGroup) => ['payout,line,date,fee,tax in fee', ...g.lines.map(l => [p.id, l.id, l.date, plain(l.fee), l.feeTax === null ? '' : plain(l.feeTax)].map(v => /[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v).join(','))].join('\n') + '\n'

export async function feeAnswer(db: D1Database, fees: Data | undefined): Promise<{ supplierId: string; name: string; accountId: string; code: Data | null } | null> {
  if (!fees) return null
  const found = await all(db, "SELECT id, name FROM pt_contacts WHERE kind = 'vendor' AND active = 1 AND erased_at IS NULL AND (id = ?1 OR lower(name) = lower(?1))", String(fees.supplier).trim())
  requireThat(found.length === 1, 'Vendor is inactive or unknown: name the processor as an active supplier', 409)
  const code = fees.taxCode ? (await purchaseCodes(db)).get(fees.taxCode) : null
  requireThat(!fees.taxCode || code, 'Fees: choose an active VAT or GST code. Purchases do not take US sales tax codes')
  return { supplierId: found[0].id, name: found[0].name, accountId: fees.accountId, code: code ?? null }
}

/** One month's fee bill, paid from clearing, or the reason it waits. */
export async function postFees(c: Context, clearing: Clearing, p: Payout, g: FeeGroup, answer: Awaited<ReturnType<typeof feeAnswer>>): Promise<{ entryId: string; statements: Sql[] } | string> {
  if (!answer) return `Missing: the processor as a supplier and an expense account. Give them in fees and record this payout again.`
  if (g.gross > 0) return `The processor returned ${plain(g.gross)} more in fees than it charged. Settle it to the fee account with pantry.payout.resolve.`
  const total = -g.gross, lines = costs(total, g.lines, answer.code)
  if (typeof lines === 'string') return lines
  const reference = `${p.id} ${g.month}`.slice(-80)
  const held = await one(c.db, "SELECT COUNT(*) AS n FROM pt_bills WHERE vendor_id = ? AND (reference = ? OR reference LIKE ? || ' v%')", answer.supplierId, reference, reference)
  const bill = { vendorId: answer.supplierId, reference: held!.n ? `${reference} v${held!.n + 1}` : reference, billDate: g.date, dueDate: g.date, memo: FEE_BILL + p.id, post: true,
    lines: lines.map(l => ({ accountId: answer.accountId, amount: plain(l.net), description: `Processing fees from payout ${p.id}`, ...(l.taxCode ? { taxCode: l.taxCode } : {}), ...(l.tax ? { tax: plain(l.tax) } : {}) })) }
  const rules = await billRules(c.db, { total, vendorId: answer.supplierId, lines: bill.lines })
  if (rules.ownerRequired) return `The company’s bill rules reserve this ${plain(total)} bill for the owner. Record it with pantry.bill.record, and after approval give its billId to pantry.payout.resolve.`
  const written = await billWrites(c, bill, ROUNDING + g.lines.length)
  const paid = await clearingPayment(c, clearing, { direction: 'paid', contactId: answer.supplierId, day: g.date, amount: total, reference: g.id, memo: `Fees in payout ${p.id}`, allocations: [], newBill: written.id })
  const document = await sourceDocument(c, { name: `${p.id}-${g.month}-fees.csv`.replace(/[^\w.-]+/g, '_'), mediaType: 'text/csv', base64: btoa(evidence(p, g)) }, 'bill', written.id, { vendor: answer.name, invoiceNumber: bill.reference, date: null, total: null })
  return { entryId: paid.entryId, statements: [...written.statements, ...paid.statements, ...document] }
}
