// What a sending tool needs to know about these books, and the choices it sends back.
import { addDays, type Data } from '../core'
import { all, one } from '../db'
import { clearingLedgers } from '../processor-payouts/accounts'
import { requireEntity } from '../settings'
import { Refusal, type Tax } from './shape'

const ordinary = (type: string) => `SELECT id,code,name FROM pt_accounts WHERE active=1 AND subtype='other' AND type='${type}' ORDER BY code`

/** The first day a tool sends. The opening balances already count everything up to the last day of the old books. */
export async function firstDay(db: D1Database, booksStart: string): Promise<string> {
  const last = (await one(db, 'SELECT MAX(cutover_date) AS day FROM pt_cutovers'))?.day
  return last && last >= booksStart ? addDays(last, 1) : booksStart
}

export async function books(db: D1Database) {
  const [entity, closed, incomeAccounts, bankAccounts, badDebtAccounts, codes] = await Promise.all([requireEntity(db),
    all(db, "SELECT id,start_date,end_date FROM pt_periods WHERE status='locked' ORDER BY start_date"), all(db, ordinary('income')),
    all(db, `SELECT b.id,a.code,b.name,b.account_id IN (${clearingLedgers}) AS clearing FROM pt_bank_accounts b JOIN pt_accounts a ON a.id=b.account_id WHERE a.active=1 AND a.type='asset' ORDER BY a.code,b.name`),
    all(db, ordinary('expense')), all(db, 'SELECT * FROM pt_tax_codes WHERE active=1 ORDER BY name')])
  return { currency: entity.book_currency as string, booksStart: await firstDay(db, entity.books_start), closed, codes,
    choices: { income: incomeAccounts, bank: bankAccounts, badDebts: badDebtAccounts, exchange: [...incomeAccounts, ...badDebtAccounts], fees: badDebtAccounts } }
}
export type Books = Awaited<ReturnType<typeof books>>

export const publicBooks = (b: Books) => ({ shape: 'sales-ledger/1', currency: b.currency, booksStart: b.booksStart, closedMonths: b.closed.map(p => p.id),
  incomeAccounts: b.choices.income, bankAccounts: b.choices.bank.map(({ clearing, ...account }) => clearing ? { ...account, clearing: true } : account), badDebtAccounts: b.choices.badDebts, exchangeAccounts: b.choices.exchange, feeAccounts: b.choices.fees,
  taxCodes: b.codes.map(c => ({ id: c.id, name: c.name, country: c.country ?? 'US', tax: c.tax_name ?? 'sales tax', treatment: c.treatment ?? 'standard', rate: String((c.treatment === 'reverse-charge' ? 0 : c.rate_milli_percent) / 1000), ...(c.state ? { state: c.state } : {}) })) })

const LABEL = { income: 'income account', bank: 'bank account', badDebts: 'bad debts account', exchange: 'account for exchange gains and losses', fees: 'account for bank fees' }

export function choose(b: Books, kind: keyof Books['choices'], chosen: unknown): string {
  const options = b.choices[kind], label = LABEL[kind]
  if (chosen) {
    if (options.some(o => o.id === chosen)) return chosen as string
    throw new Refusal('choose_account', `accounts.${kind} is not an active ${label} in Pantry.`, 'Read GET sales-ledger and send one of its IDs.')
  }
  // An account that clears card payouts is never the choice nobody made.
  const plain = options.filter(o => !o.clearing)
  if (plain.length === 1) return plain[0].id
  throw new Refusal('choose_account', options.length ? `Pantry has ${options.length} accounts that could be the ${label}: ${options.slice(0, 12).map(o => `${o.code} ${o.name}`).join(', ')}.` : `Pantry has no ${label}.`,
    options.length ? `Ask the owner which one, and send its ID as accounts.${kind}.` : `Add one in Pantry first.`)
}

/** Pantry's own active code for a line's tax. Two equal codes report the same tax, so the first by name serves. */
export function taxCode(b: Books, tax: Tax | null, salesTax: unknown): string {
  if (!tax) return 'exempt'
  const rate = `${tax.rate / 1000}%`
  if (tax.country === 'US') {
    const code = b.codes.find(c => c.id === salesTax && !c.country)
    if (!code) throw new Refusal('choose_account', 'This bill carries US sales tax, and accounts.salesTax names no active sales tax code in Pantry.', 'Send the ID of the code for this rate from GET sales-ledger.')
    if (code.jurisdictions || code.rate_milli_percent !== tax.rate) throw new Refusal('tax_code_missing', `The bill charges ${rate} sales tax. ${code.name} in Pantry is not one ${rate} rate.`, 'Add a code with this rate in Pantry, then send again.')
    return code.id
  }
  const code = b.codes.find((c: Data) => c.country === tax.country && c.tax_name === tax.name && c.treatment === tax.treatment && (tax.treatment === 'reverse-charge' || c.rate_milli_percent === tax.rate))
  if (!code) throw new Refusal('tax_code_missing', `Pantry has no active ${tax.country} ${tax.name} code that is ${tax.treatment} at ${rate}.`, 'Add it with pantry.tax.code.record or in Settings, then send again.')
  return code.id
}
