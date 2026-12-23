// An open item in another currency arrives with four facts from the old books:
// the currency, what is still open in it, the rate the old books hold it at and
// where that rate comes from. Together they must give the row's book amount.
import { cents, requireThat, text, type Data } from '../core'
import { foreignCurrency, noteFor, rateValue, withNote } from '../currency/foreign'
import { homeAmount } from '../currency/worksheets'
import type { ForeignOpen } from './target-foreign'

export const FOREIGN_FIELDS = ['currency', 'foreignOpen', 'rate', 'rateSource'] as const

export function foreignRow(x: Data, open: number, day: string, home: string): { foreign?: ForeignOpen } {
  const given = FOREIGN_FIELDS.filter(f => x[f])
  // A row that only repeats the book currency is an ordinary row.
  if (!given.length || (given.length === 1 && x.currency === home)) return {}
  requireThat(given.length === FOREIGN_FIELDS.length, `An item in another currency needs ${FOREIGN_FIELDS.join(', ')}. Missing: ${FOREIGN_FIELDS.filter(f => !x[f]).join(', ')}`)
  const currency = String(x.currency).toUpperCase()
  requireThat(foreignCurrency(currency, home), `${currency} is not a supported currency other than ${home}`)
  const signed = String(x.foreignOpen), foreign_cents = cents(signed.replace(/^-/, ''), 'Open amount in the other currency')
  requireThat(signed.startsWith('-') === open < 0, 'open and foreignOpen have different signs')
  const rate = rateValue(x.rate, home), value = homeAmount(foreign_cents, rate)
  requireThat(Math.abs(value - Math.abs(open)) <= 1, `foreignOpen at this rate is ${home} ${(value / 100).toFixed(2)}, not the open amount. rate is ${home} for one ${currency}`)
  return { foreign: { currency, foreign_cents, rate, source: text(x.rateSource, 'Rate source', 300), day } }
}

/** The invoice or bill says in its own memo what it was written in. */
export const foreignMemo = (memo: string, f: ForeignOpen, home: string) =>
  withNote(memo, noteFor({ currency: f.currency, foreign: f.foreign_cents, home, rate: { value: f.rate, source: f.source } } as Parameters<typeof noteFor>[0]))
