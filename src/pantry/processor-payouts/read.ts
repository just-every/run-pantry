// Reads a payout from the three places an agent can have it: Stripe's own
// objects from the agent's connection, a processor's exported CSV, or plain lines.
import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { date, cents, requireThat, text, type Data } from '../core'
import { csvRows } from '../statement-files'
import { arrivalDay, businessDay, instantDay } from '../time-zone'
import { refundIdentity, stripeId } from './refund-identity'
import { payoutLine, plain, type LineType, type Payout, type PayoutLine } from './shape'

/** Stripe's reporting categories and balance transaction types. Anything else is `other` and is named for a decision. */
const TYPES: Record<string, LineType> = {
  charge: 'sale', payment: 'sale', sale: 'sale',
  refund: 'refund', partial_capture_reversal: 'refund', payment_refund: 'refund',
  dispute: 'dispute', dispute_reversal: 'dispute_won', dispute_won: 'dispute_won',
  fee: 'fee', stripe_fee: 'fee', stripe_fx_fee: 'fee', tax_fee: 'fee', tax: 'fee', network_cost: 'fee',
}
const MOVED = ['payout', 'payout_minimum_balance_hold', 'payout_minimum_balance_release']
const lineType = (value: unknown): LineType => TYPES[String(value ?? '').trim().toLowerCase().replaceAll(' ', '_')] ?? 'other'

const COLUMNS: Record<string, string[]> = {
  id: ['balance_transaction_id', 'id', 'transaction_id'], date: ['created_utc', 'created', 'date'], type: ['reporting_category', 'type'],
  gross: ['gross', 'amount'], fee: ['fee', 'fees'], feeTax: ['fee_tax'], net: ['net'], currency: ['currency'], description: ['description'],
  paidAmount: ['customer_facing_amount'], paidCurrency: ['customer_facing_currency'], payout: ['automatic_payout_id', 'payout_id'], arrived: ['automatic_payout_effective_at', 'payout_date'],
}
const REFERENCE = /(^|_)(id|reference|number)$|metadata/

// Metadata can conflict with a refund ID, but cannot supply a missing one.
const sourceRefundRefs = (refs: string[], source: string[]) => refundIdentity(source).refund ? refs : refs.filter(r => !stripeId(r)?.local.startsWith('re_'))

/** A row's day. A `created_utc` time is an instant, read on the company's calendar. Any other column already names its day. */
function rowDay(column: string, value: string, timeZone: string) {
  const [, day, time] = column === 'created_utc' && /^(\d{4}-\d{2}-\d{2})[ T]((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)/.exec(value) || []
  return time ? businessDay(timeZone, new Date(`${date(day, 'created_utc')}T${time}Z`)) : value.slice(0, 10)
}

/** The rows of one payout in an exported file. A file that covers several payouts can be sent for each of them unchanged. */
function fileLines(content: string, payoutId: string, timeZone: string) {
  const [head = [], ...rows] = csvRows(content)
  const names = head.map(h => h.trim().toLowerCase().replaceAll(' ', '_')), at = Object.fromEntries(Object.entries(COLUMNS).map(([key, options]) => [key, options.map(o => names.indexOf(o)).find(i => i >= 0) ?? -1]))
  const missing = ['id', 'date', 'type', 'gross', 'net'].filter(key => at[key] < 0)
  if (missing.length) throw new ToolRefusal('file_not_read', `This file has no column Pantry reads as ${missing.join(', ')}.`,
    { next: 'Use Stripe’s itemised payout reconciliation report as CSV, or give the payout’s lines in lines instead. Nothing was recorded.' })
  const cell = (row: string[], key: string) => at[key] < 0 ? '' : (row[at[key]] ?? '').trim()
  const used = new Set([at.id, at.payout]), references = names.flatMap((n, i) => REFERENCE.test(n) && !used.has(i) ? [i] : [])
  const intents = names.flatMap((name, i) => name === 'payment_intent' ? [i] : [])
  const own = rows.filter(row => !cell(row, 'payout') || cell(row, 'payout') === payoutId).filter(row => !MOVED.includes(cell(row, 'type').toLowerCase()))
  requireThat(own.length, 'The file has no lines for this payout')
  const currencies = [...new Set(own.map(row => cell(row, 'currency').toUpperCase()).filter(Boolean))]
  if (currencies.length > 1) throw new ToolRefusal('other_currency', `This payout’s lines are in ${currencies.join(' and ')}. Pantry never adds one currency to another.`, { next: 'Give the lines in the currency the processor settled them in. Nothing was recorded.' })
  return { currency: currencies[0], arrived: cell(own[0], 'arrived').slice(0, 10), lines: own.map((row, i) => {
    const paidCurrency = cell(row, 'paidCurrency').toUpperCase(), type = lineType(cell(row, 'type'))
    const value = (n: number) => (row[n] ?? '').trim(), refs = references.map(value)
    const all = [...refs, ...intents.map(value)]
    const lineRefs = type === 'refund' ? sourceRefundRefs(all, refs.filter((_, j) => !names[references[j]].includes('metadata'))) : all
    return payoutLine({ id: cell(row, 'id'), type, date: rowDay(names[at.date], cell(row, 'date'), timeZone), gross: cell(row, 'gross'), fee: cell(row, 'fee'), feeTax: cell(row, 'feeTax'), net: cell(row, 'net'),
      references: lineRefs, refundHints: all.filter(ref => !lineRefs.includes(ref)),
      metadata: references.filter(i => names[i].includes('metadata') && !documentKey(names[i])).map(value),
      description: cell(row, 'description'), ...(paidCurrency && paidCurrency !== currencies[0] ? { paidCurrency, paidAmount: cell(row, 'paidAmount') } : {}) }, `Row ${i + 2}`)
  }) }
}

const strings = (value: unknown): string[] => typeof value === 'string' ? [value] : []
const documentKey = (key: string) => /invoice|order|credit|sale|refund|payment|reference/i.test(key)
function metadata(s: Data, unlabelled = false) {
  return [s.metadata, s.payment_intent?.metadata, s.charge?.metadata, s.charge?.payment_intent?.metadata]
    .flatMap(fields => Object.entries(fields ?? {}).flatMap(([key, value]) => unlabelled && documentKey(key) ? [] : strings(value)))
}
/** The IDs on a Stripe object that can name a sale, wherever Stripe keeps them. */
export function stripeRefs(source: unknown, refund = false): string[] {
  if (typeof source === 'string') return [source]
  if (!source || typeof source !== 'object') return []
  const s = source as Data
  const parent = s.charge?.payment_intent
  const refs = [s.id, s.payment_intent?.id ?? s.payment_intent, s.charge?.id ?? s.charge, parent?.id ?? parent,
    s.invoice?.number, s.invoice?.id ?? s.invoice, s.charge?.invoice?.number, s.charge?.invoice?.id ?? s.charge?.invoice, ...metadata(s)].flatMap(strings)
  return refund ? sourceRefundRefs(refs, strings(s.id)) : refs
}

/** Stripe's payout object and its balance transactions, as the API returns them. */
function stripePayout(s: Data, timeZone: string): Payout {
  const { payout, transactions } = s
  if (payout.livemode === false) throw new ToolRefusal('test_payout', `Payout ${payout.id} is from Stripe’s test mode. No money moved.`, { next: 'Do not record it. Read the payouts of the live account.' })
  if (payout.status !== undefined && payout.status !== 'paid') throw new ToolRefusal('payout_not_paid', `Payout ${payout.id} is ${payout.status}, not paid.`, { next: 'Record it once Stripe shows it as paid.' })
  const currency = String(payout.currency).toUpperCase(), day = (seconds: unknown) => instantDay(timeZone, Number(seconds))
  requireThat(transactions.every((t: Data) => Number.isSafeInteger(t.amount) && Number.isSafeInteger(t.net) && Number.isSafeInteger(t.fee ?? 0)), 'A Stripe balance transaction has no whole amount')
  const lines = transactions.filter((t: Data) => !MOVED.includes(t.type)).map((t: Data, i: number) => {
    requireThat(String(t.currency).toUpperCase() === currency, `Transaction ${i + 1} is not in the payout’s currency`)
    const details = Array.isArray(t.fee_details) ? t.fee_details : null, category = lineType(t.reporting_category ?? t.type)
    const paid = t.source && typeof t.source === 'object' && t.source.currency && String(t.source.currency).toUpperCase() !== currency ? t.source : null
    const type = category === 'other' ? lineType(t.type) : category
    const references = stripeRefs(t.source, type === 'refund')
    const refundHints = type === 'refund' ? metadata(t.source ?? {}).filter(r => stripeId(r)?.local.startsWith('re_') && !references.includes(r)) : []
    return payoutLine({ id: t.id, type, date: day(t.created), gross: plain(t.amount), fee: plain(t.fee ?? 0), net: plain(t.net),
      ...(details && t.fee ? { feeTax: plain(details.filter((d: Data) => d.type === 'tax').reduce((n: number, d: Data) => n + d.amount, 0)) } : {}),
      description: t.description ?? '', references, refundHints, metadata: metadata(t.source ?? {}, true),
      ...(paid ? { paidCurrency: paid.currency } : {}) }, `Transaction ${i + 1}`)
  })
  return { id: payout.id, provider: 'stripe', arrivalDate: arrivalDay(timeZone, payout.arrival_date), currency, amount: payout.amount, lines }
}

export function readPayout(b: Data, timeZone: string): Payout {
  requireThat([b.stripe, b.file, b.lines].filter(Boolean).length === 1, 'Give the payout as one of stripe, file or lines')
  if (b.stripe) return stripePayout(b.stripe, timeZone)
  const p = b.payout
  requireThat(p, 'Give payout with its ID, provider, arrival date, currency and amount')
  const read = b.file ? fileLines(b.file, p.id, timeZone) : { currency: undefined, arrived: undefined, lines: b.lines.map((l: Data, i: number): PayoutLine => payoutLine(l, `Line ${i + 1}`)) }
  requireThat(!read.currency || read.currency === p.currency, 'The file and the payout name different currencies')
  return { id: p.id, provider: text(p.provider, 'Provider', 40).toLowerCase(), arrivalDate: date(p.arrivalDate, 'Arrival date'), currency: p.currency, amount: cents(p.amount, 'Payout amount', { signed: true }), lines: read.lines }
}
