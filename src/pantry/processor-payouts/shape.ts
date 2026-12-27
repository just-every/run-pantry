// One payout and the lines inside it, whichever processor sent it. Amounts are
// whole hundredths of the payout's own currency, signed as the processor shows
// them: money for the company is positive, money taken back is negative.
import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { cents, date, requireThat, type Data } from '../core'

export const LINE_TYPES = ['sale', 'refund', 'dispute', 'dispute_won', 'fee', 'other'] as const
export type LineType = typeof LINE_TYPES[number]
export type PayoutLine = {
  id: string; type: LineType; date: string
  /** Before fees. Zero on a fee line. */
  gross: number
  /** What the processor kept, tax included. A returned fee is negative. */
  fee: number
  /** Tax inside the fee, or null when the processor did not say. */
  feeTax: number | null
  /** IDs and numbers that can name the sale, refund or bill. */
  refs: string[]
  /** Free-form processor metadata, used for lookup but not saved as document IDs. */
  metadata?: string[]
  /** Metadata may contradict a later source ID but cannot establish one. */
  refundHints?: string[]
  description: string
  /** What the customer paid, when that was in another currency. */
  paid: { currency: string; amount: string | null } | null
}
export type Payout = { id: string; provider: string; arrivalDate: string; currency: string; amount: number; lines: PayoutLine[] }

export const net = (l: Pick<PayoutLine, 'gross' | 'fee'>) => l.gross - l.fee
export const plain = (n: number) => (n / 100).toFixed(2)
export const sum = <T>(rows: T[], of: (row: T) => number) => rows.reduce((n, row) => n + of(row), 0)

const has = (v: unknown) => v !== undefined && v !== null && v !== ''

/** One line as an agent writes it, or as an exported row reads. */
export function payoutLine(l: Data, label: string): PayoutLine {
  const signed = (v: unknown, name: string) => has(v) ? cents(v, `${label} ${name}`, { signed: true, zero: true }) : 0
  const type = l.type as LineType
  let gross = signed(l.gross, 'gross'), fee = signed(l.fee, 'fee')
  // A fee charged on its own arrives as a negative amount or as the fee itself.
  if (type === 'fee') { fee -= gross; gross = 0 }
  requireThat(!has(l.net) || signed(l.net, 'net') === gross - fee, `${label}: gross less fee is not its net amount`)
  const wrongWay = (type === 'sale' || type === 'dispute_won') && gross < 0 || (type === 'refund' || type === 'dispute') && gross > 0
  requireThat(!wrongWay, `${label}: a ${type} has the wrong sign. Sales and won disputes are positive, refunds and disputes negative`)
  const feeTax = has(l.feeTax) ? signed(l.feeTax, 'fee tax') : null
  requireThat(feeTax === null || Math.abs(feeTax) <= Math.abs(fee), `${label}: the tax is more than its fee`)
  return { id: String(l.id), type, date: date(l.date, `${label} date`), gross, fee, feeTax, refs: [...new Set<string>((l.references ?? []).map((r: unknown) => String(r).trim()).filter(Boolean))],
    metadata: l.metadata?.map((r: string) => r.trim()), refundHints: l.refundHints?.map((r: string) => r.trim()),
    description: String(l.description ?? '').slice(0, 500),
    paid: l.paidCurrency ? { currency: String(l.paidCurrency).toUpperCase(), amount: has(l.paidAmount) ? String(l.paidAmount) : null } : null }
}

/** Words in a processor's description that could be an invoice or bill number. */
export const words = (line: PayoutLine) => line.description.split(/[\s,;()]+/).map(w => w.replace(/^[#:.]+|[:.]+$/g, '')).filter(w => /\d/.test(w))
export const references = (lines: PayoutLine[]) => lines.flatMap(l => [...l.refs, ...words(l)])

/** Refuses by name what no company could book: another currency, lines counted twice, or a sum that is not the payout. */
export function checkPayout(p: Payout, bookCurrency: string) {
  if (p.currency !== bookCurrency) throw new ToolRefusal('other_currency', `This payout is in ${p.currency} and the books are kept in ${bookCurrency}. Pantry never adds one currency to another.`,
    { next: 'Nothing was recorded. If the bank received it in the book currency, give the payout and its lines in that currency as the processor settled them. Otherwise ask the accountant how to record it.' })
  const ids = new Set(p.lines.map(l => l.id))
  requireThat(ids.size === p.lines.length && !ids.has(p.id), 'Two payout lines have the same ID')
  const total = sum(p.lines, net)
  if (total !== p.amount) throw new ToolRefusal('payout_does_not_add_up', `The lines come to ${plain(total)} after fees and the payout is ${plain(p.amount)}, a difference of ${plain(p.amount - total)}.`,
    { next: 'Give every line in the payout once, with refunds, disputes and fees. Leave out the payout’s own line and any line from another payout. Nothing was recorded.' })
  return p
}
