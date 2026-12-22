// The entries another tool sends. docs/sales-ledger.md is the public contract.
import { date, requireThat, text, type Data } from '../core'

export const SHAPE = 'sales-ledger/1', MAX_RECORD = 20, MAX_CHECK = 5000

/** An entry Pantry did not record, with what to do about it. */
export class Refusal extends Error {
  constructor(public code: string, message: string, public next: string) { super(message) }
}

export type Tax = { amount: number; country: string; name: string; treatment: string; rate: number }
export type Line = { description: string; net: number; tax: Tax | null; parts: number }
export type Applied = { invoice: string; amount: number }
/** What an entry in another currency brings, so that the books never pick a rate. */
export type InBooks = { rate: { value: string; source: string } | null; amount: number | null; fee: number }
type Common = { id: string; date: string; currency: string; books: InBooks | null; customer: { id: string; name: string; email: string; contactId: string | null } }
export type Entry = Common & (
  | { kind: 'invoice'; number: string; due: string; total: number; lines: Line[] }
  | { kind: 'credit'; number: string; invoice: string; total: number; lines: Line[]; reason: string }
  | { kind: 'payment'; amount: number; reference: string; applied: Applied[] }
  | { kind: 'application'; of: string; applied: Applied[] }
  | { kind: 'refund'; of: string; amount: number; reason: string; invoice: string | null }
  | { kind: 'bad_debt'; invoice: string; amount: number; reason: string }
  | { kind: 'recovery'; number: string; invoice: string; amount: number }
  | { kind: 'other'; amount: number; reason: string; number: string | null })
export type Of<K extends Entry['kind']> = Extract<Entry, { kind: K }>

const TREATMENTS = ['standard', 'reduced', 'zero', 'exempt', 'reverse-charge']
const whole = (value: unknown, label: string, { signed = false, zero = false } = {}) => {
  requireThat(Number.isSafeInteger(value) && Math.abs(value as number) <= 100_000_000_000_00, `${label} is a whole number in the smallest unit`)
  const n = value as number
  requireThat(signed || n >= 0, `${label} cannot be below zero`)
  requireThat(zero || n !== 0, `${label} cannot be zero`)
  return n
}
const rows = (value: unknown, label: string, max: number, min = 0): Data[] => {
  requireThat(Array.isArray(value) && value.length >= min && value.length <= max && value.every(r => r && typeof r === 'object'), `${label} is a list of ${min}–${max}`)
  return value as Data[]
}

/** "20" → 20000 thousandths of a percent. */
function rate(value: unknown) {
  const match = /^(\d{1,2})(?:\.(\d{1,3}))?$/.exec(String(value ?? ''))
  requireThat(match, 'A tax rate is a percentage as text, such as 20 or 13.5')
  return Number(match[1]) * 1000 + Number((match[2] ?? '').padEnd(3, '0'))
}

function tax(raw: Data | null | undefined, label: string): Tax | null {
  requireThat(raw !== undefined, `${label} says tax, or null when the company charges none`)
  if (raw === null) return null
  const treatment = text(raw.treatment, `${label} tax treatment`, 20), country = text(raw.country, `${label} tax country`, 2)
  requireThat(TREATMENTS.includes(treatment), `${label} tax treatment is ${TREATMENTS.join(', ')}`)
  const milli = rate(raw.rate), amount = whole(raw.amount, `${label} tax amount`, { zero: true })
  requireThat(['standard', 'reduced'].includes(treatment) || (milli === 0 && amount === 0), `${label}: ${treatment} carries no rate and no tax`)
  return { amount, country, name: text(raw.name, `${label} tax name`, 20), treatment, rate: milli }
}

const lines = (raw: unknown, total: number): Line[] => {
  const parsed = rows(raw, 'Lines', 100, 1).map((l, i) => ({ description: text(l.description, `Line ${i + 1} description`, 500), net: whole(l.net, `Line ${i + 1} net`),
    tax: tax(l.tax, `Line ${i + 1}`), parts: l.parts === undefined ? 1 : whole(l.parts, `Line ${i + 1} parts`) }))
  requireThat(parsed.reduce((n, l) => n + l.net + (l.tax?.amount ?? 0), 0) === total, 'The total is every net and tax amount added up')
  return parsed
}

function applied(raw: unknown, min: number): Applied[] {
  const list = rows(raw, 'Applied', 100, min).map(a => ({ invoice: text(a.invoice, 'Applied invoice', 200), amount: whole(a.amount, 'Applied amount') }))
  requireThat(new Set(list.map(a => a.invoice)).size === list.length, 'Name each invoice once in applied')
  return list
}

function inBooks(raw: Data | null | undefined, kind: unknown): InBooks | null {
  if (raw === undefined || raw === null) return null
  requireThat(typeof raw === 'object' && !Array.isArray(raw), 'books is an object')
  requireThat(['invoice', 'payment', 'refund'].includes(kind as string), 'books belongs on an invoice, payment or refund. A credit and a bad debt take the rate of their invoice')
  const value = raw.rate === undefined || raw.rate === null ? null : text(raw.rate, 'books.rate', 13)
  requireThat(value === null || /^\d{1,4}(\.\d{1,8})?$/.test(value), 'books.rate is the book currency for one foreign unit as text, such as 0.79')
  const rate = value === null ? null : { value, source: text(raw.source, 'books.source', 300) }
  requireThat(kind !== 'invoice' || (rate && raw.amount === undefined && raw.fee === undefined), 'books on an invoice is its rate and source')
  const amount = raw.amount === undefined || raw.amount === null ? null : whole(raw.amount, 'books.amount')
  requireThat(rate || amount, 'books holds the amount the bank moved, or a rate and its source')
  return { rate, amount, fee: raw.fee === undefined || raw.fee === null ? 0 : whole(raw.fee, 'books.fee', { zero: true }) }
}

export function parseEntry(raw: Data): Entry {
  requireThat(raw && typeof raw === 'object' && !Array.isArray(raw), 'An entry is an object')
  const c = raw.customer
  requireThat(c && typeof c === 'object', 'Name the customer')
  const common = { id: entryId(raw), date: date(raw.date, 'Date'), currency: text(raw.currency, 'Currency', 3), books: inBooks(raw.books, raw.kind),
    customer: { id: text(c.id, 'Customer ID', 200), name: text(c.name, 'Customer name', 200), email: typeof c.email === 'string' ? c.email.trim().toLowerCase() : '', contactId: c.contactId ? text(c.contactId, 'Contact', 200) : null } }
  requireThat(/^[A-Z]{3}$/.test(common.currency), 'Currency is three capital letters')
  const reason = () => text(raw.reason, 'Reason', 500), number = () => text(raw.number, 'Number', 40), invoice = () => text(raw.invoice, 'Invoice entry', 200)
  switch (raw.kind) {
    case 'invoice': { const total = whole(raw.total, 'Total'); return { ...common, kind: 'invoice', number: number(), due: date(raw.due, 'Due date'), total, lines: lines(raw.lines, total) } }
    case 'credit': { const total = whole(raw.total, 'Total'); return { ...common, kind: 'credit', number: number(), invoice: invoice(), total, lines: lines(raw.lines, total), reason: reason() } }
    case 'payment': {
      const amount = whole(raw.amount, 'Amount'), list = applied(raw.applied, 0)
      requireThat(list.reduce((n, a) => n + a.amount, 0) <= amount, 'More is applied than was paid')
      return { ...common, kind: 'payment', amount, reference: text(raw.reference, 'Reference', 80), applied: list }
    }
    case 'application': return { ...common, kind: 'application', of: text(raw.of, 'Payment or credit entry', 200), applied: applied(raw.applied, 1) }
    case 'refund': return { ...common, kind: 'refund', of: text(raw.of, 'Payment or credit entry', 200), amount: whole(raw.amount, 'Amount'), reason: reason(), invoice: raw.invoice ? invoice() : null }
    case 'bad_debt': return { ...common, kind: 'bad_debt', invoice: invoice(), amount: whole(raw.amount, 'Amount'), reason: reason() }
    case 'recovery': return { ...common, kind: 'recovery', number: number(), invoice: invoice(), amount: whole(raw.amount, 'Amount') }
    case 'other': return { ...common, kind: 'other', amount: whole(raw.amount, 'Amount', { signed: true, zero: true }), reason: reason(), number: raw.number ? number() : null }
  }
  requireThat(false, 'Kind is invoice, credit, payment, application, refund, bad_debt, recovery or other')
}

export const entryId = (raw: Data) => text(raw?.id, 'Entry ID', 200)

export function source(b: Data) {
  requireThat(b.shape === SHAPE, `Send shape ${SHAPE}`)
  requireThat(typeof b.source === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(b.source), 'Source is lower-case letters, digits and hyphens')
  return b.source
}

/** The entry whose rate this one takes. A payment and a refund bring their own. */
export const follows = (e: Entry) => e.kind === 'credit' || e.kind === 'bad_debt' || e.kind === 'recovery' ? e.invoice : e.kind === 'application' ? e.of : null

/** What an entry does to what the customer owes. */
export function owes(e: Entry) {
  switch (e.kind) {
    case 'invoice': return e.total
    case 'credit': return -e.total
    case 'payment': case 'bad_debt': return -e.amount
    case 'refund': case 'recovery': case 'other': return e.amount
    case 'application': return 0
  }
}

/** The figures that may not differ once recorded. Wording, due dates and names may. */
export function facts(e: Entry): string {
  const base = [e.kind, e.date, e.currency, e.customer.id]
  const sorted = (list: Applied[]) => list.map(a => [a.invoice, a.amount]).sort((a, b) => String(a[0]) < String(b[0]) ? -1 : 1)
  // Only an entry that brings them has these, so what was recorded before still compares equal.
  const books = e.books ? [[e.books.rate && Number(e.books.rate.value), e.books.amount, e.books.fee]] : []
  switch (e.kind) {
    case 'invoice': case 'credit':
      return JSON.stringify([...base, e.number, e.kind === 'credit' ? e.invoice : null, e.total,
        e.lines.map(l => JSON.stringify([l.net, l.tax && [l.tax.amount, l.tax.country, l.tax.name, l.tax.treatment, l.tax.rate]])).sort(), ...books])
    case 'payment': return JSON.stringify([...base, e.amount, sorted(e.applied), ...books])
    case 'application': return JSON.stringify([...base, e.of, sorted(e.applied)])
    case 'refund': return JSON.stringify([...base, e.of, e.amount, ...books])
    case 'bad_debt': return JSON.stringify([...base, e.invoice, e.amount])
    case 'recovery': return JSON.stringify([...base, e.number, e.invoice, e.amount])
    case 'other': return JSON.stringify([...base, e.amount])
  }
}
