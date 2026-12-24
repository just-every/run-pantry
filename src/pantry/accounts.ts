// Chart of accounts and sales tax codes.
import { authority, who } from './access'
import { list, optionalText, requireThat, text, uid, type Data } from './core'
import { all, audit, changed, guard, one, q, run, type Sql } from './db'
import type { Command, Context } from './context'
import { STATES } from './states'
import { addressKey, JURISDICTIONS, postalKey, type Jurisdiction } from './address-tax'
import { rateMilli, saveVatCode } from './vat'

export const TYPES = ['asset', 'liability', 'equity', 'income', 'expense'] as const
export const SUBTYPES = ['bank', 'receivable', 'payable', 'tax', 'retained', 'other'] as const
const SUBTYPE_TYPE: Record<string, string> = { receivable: 'asset', payable: 'liability', tax: 'liability', retained: 'equity' }

/** A small service-business chart a person can start from and edit. */
export const SERVICE_CHART: [string, string, string, string][] = [
  ['1000', 'Operating checking', 'asset', 'bank'],
  ['1200', 'Accounts receivable', 'asset', 'receivable'],
  ['1500', 'Equipment', 'asset', 'other'],
  ['2000', 'Accounts payable', 'liability', 'payable'],
  ['2100', 'Credit card', 'liability', 'bank'],
  ['2200', 'Sales tax payable', 'liability', 'tax'],
  ['3000', "Owner's equity", 'equity', 'other'],
  ['3900', 'Retained earnings', 'equity', 'retained'],
  ['4000', 'Service revenue', 'income', 'other'],
  ['4900', 'Interest income', 'income', 'other'],
  ['6000', 'Contractors', 'expense', 'other'],
  ['6100', 'Rent', 'expense', 'other'],
  ['6200', 'Software and subscriptions', 'expense', 'other'],
  ['6300', 'Office supplies', 'expense', 'other'],
  ['6400', 'Bank fees', 'expense', 'other'],
  ['6500', 'Professional fees', 'expense', 'other'],
]

export function accountRow(b: Data) {
  const code = text(b.code, 'Account code', 20)
  requireThat(/^[A-Za-z0-9.-]+$/.test(code), 'Account code uses letters, digits, dots or dashes')
  const type = text(b.type, 'Account type')
  requireThat((TYPES as readonly string[]).includes(type), 'Account type is asset, liability, equity, income or expense')
  const subtype = optionalText(b.subtype, 'Account role') || 'other'
  requireThat((SUBTYPES as readonly string[]).includes(subtype), 'Unknown account role')
  // A bank role is an asset (checking, savings) or a liability (a business credit card).
  requireThat(subtype !== 'bank' || type === 'asset' || type === 'liability', 'A bank or card account must be an asset or liability account')
  requireThat(!SUBTYPE_TYPE[subtype] || SUBTYPE_TYPE[subtype] === type, `A ${subtype} account must be a${SUBTYPE_TYPE[subtype] === 'asset' ? 'n' : ''} ${SUBTYPE_TYPE[subtype]} account`)
  return { code, name: text(b.name, 'Account name', 200), type, subtype, description: optionalText(b.description, 'Description', 500), suspense: b.suspense === undefined ? undefined : b.suspense === true || b.suspense === 'true' || b.suspense === 1 ? 1 : 0 }
}

export async function account(db: D1Database, id: string) {
  const row = await one(db, 'SELECT * FROM pt_accounts WHERE id = ?', id)
  requireThat(row, 'Account not found', 404)
  return row
}

export async function controlAccount(db: D1Database, subtype: 'receivable' | 'payable' | 'retained') {
  const row = await one(db, 'SELECT * FROM pt_accounts WHERE subtype = ? AND active = 1', subtype)
  requireThat(row, `Add ${subtype === 'receivable' ? 'an accounts receivable' : subtype === 'payable' ? 'an accounts payable' : 'a retained earnings'} account to the chart first`, 409)
  return row
}

export const accountInsert = (id: string, a: Omit<ReturnType<typeof accountRow>, 'suspense'> & { suspense?: number }): Sql =>
  q('INSERT INTO pt_accounts (id, code, name, type, subtype, description, suspense, active, revision) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)', id, a.code, a.name, a.type, a.subtype, a.description, a.suspense ?? 0, uid())

const saveAccount: Command = { need: 'record', async run(c, b) {
  const a = accountRow(b), id = b.id ? text(b.id, 'Account') : uid()
  const statements: Sql[] = [authority(c.actor, 'record')]
  if (b.id) {
    const current = await account(c.db, id)
    requireThat(current.revision === b.revision, 'Account changed; reload', 409)
    const used = await one(c.db, 'SELECT 1 FROM pt_journal_lines WHERE account_id = ? LIMIT 1', id)
    requireThat(!used || (current.type === a.type && current.subtype === a.subtype), 'An account with postings keeps its type and role; add a new account instead', 409)
    const active = b.active === false || b.active === 'false' ? 0 : 1
    statements.push(q('UPDATE pt_accounts SET code = ?, name = ?, type = ?, subtype = ?, description = ?, suspense = ?, active = ?, revision = ? WHERE id = ? AND revision = ?', a.code, a.name, a.type, a.subtype, a.description, a.suspense ?? current.suspense, active, uid(), id, b.revision), changed())
  } else statements.push(accountInsert(id, a))
  statements.push(audit(who(c.actor), b.id ? 'account.update' : 'account.create', 'account', id, a))
  await run(c.db, statements)
  return account(c.db, id)
} }

const startChart: Command = { need: 'record', async run(c) {
  const existing = await one(c.db, 'SELECT COUNT(*) AS n FROM pt_accounts')
  requireThat(Number(existing?.n) === 0, 'The chart already has accounts', 409)
  await run(c.db, [authority(c.actor, 'record'), q('INSERT INTO pt_guard SELECT CASE WHEN (SELECT COUNT(*) FROM pt_accounts) = 0 THEN 1 ELSE 0 END'),
    ...SERVICE_CHART.map(([code, name, type, subtype]) => accountInsert(uid(), { code, name, type, subtype, description: '' })),
    audit(who(c.actor), 'chart.start', 'chart', 'service-business', { accounts: SERVICE_CHART.length })])
  return { accounts: await all(c.db, 'SELECT * FROM pt_accounts ORDER BY code') }
} }

/** Address rule edits replace the rate code, preserving its original posting and reporting identity. */
async function saveAddressCode(c: Context, b: Data, current: Data | null, name: string, state: string) {
  requireThat(!current || current.jurisdictions && current.active, 'Choose a current address tax code', 409)
  // Free the active code's unique name, keeping its original label for historical reads.
  const retire = current ? [q('UPDATE pt_tax_codes SET active = 0, retired_name = name, name = ?, revision = ? WHERE id = ? AND revision = ? AND active = 1',
    `Retired address rate ${uid()}`, uid(), current.id, b.revision), changed()] : []
  if (b.retire === true) {
    requireThat(current, 'Choose an address tax code to retire')
    await run(c.db, [authority(c.actor, 'post'), ...retire, audit(who(c.actor), 'tax-code.retire', 'tax-code', current.id, {})])
    return (await one(c.db, 'SELECT * FROM pt_tax_codes WHERE id = ?', current.id))!
  }
  requireThat(b.addressRule && typeof b.addressRule === 'object', 'Enter the address this rate matches')
  const city = addressKey(text(b.addressRule.city, 'Match city', 100))
  const postal = postalKey(text(b.addressRule.postalCode, 'Match ZIP code', 10))
  requireThat(postal, 'Enter a five-digit ZIP code, optionally with a four-digit extension')
  const street = addressKey(optionalText(b.addressRule.street, 'Match street', 200))
  const parts = list<Data>(b.jurisdictions, 'Jurisdictions', JURISDICTIONS.length)
  const jurisdictions: Jurisdiction[] = JURISDICTIONS.flatMap(kind => parts.filter(p => p?.kind === kind).map(p => ({
    kind, name: kind === 'state' ? state : text(p.name, `${kind} jurisdiction name`, 100), rateMilliPercent: rateMilli(p.rate),
  })))
  requireThat(jurisdictions.length === parts.length && new Set(jurisdictions.map(p => p.kind)).size === parts.length
    && jurisdictions.some(p => p.kind === 'state'), 'Enter a state rate and at most one county, city and district rate')
  const rate = jurisdictions.reduce((sum, part) => sum + part.rateMilliPercent, 0)
  requireThat(rate <= 30000, 'The combined jurisdiction rate must be 30% or less')
  const liability = await account(c.db, current?.account_id ?? text(b.accountId, 'Sales tax account'))
  requireThat(liability.subtype === 'tax' && liability.active, 'Choose an active sales tax liability account')
  const id = uid()
  await run(c.db, [authority(c.actor, 'post'), ...retire,
    q('INSERT INTO pt_tax_codes (id, name, rate_milli_percent, account_id, state, active, revision, address_city, address_postal, address_street, jurisdictions) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)',
      id, name, rate, liability.id, state, uid(), city, postal, street, JSON.stringify(jurisdictions)),
    audit(who(c.actor), current ? 'tax-code.replace' : 'tax-code.create', 'tax-code', id, { name, state, jurisdictions, replaces: current?.id })])
  return (await one(c.db, 'SELECT * FROM pt_tax_codes WHERE id = ?', id))!
}

/** A saved rate and posting account stay with their code. Legacy names and states can be corrected. */
const saveTaxCode: Command = { need: 'post', async run(c, b) {
  const current = b.id ? await one(c.db, 'SELECT * FROM pt_tax_codes WHERE id = ?', text(b.id, 'Tax code')) : null
  requireThat(!b.id || current, 'Tax code not found', 404)
  requireThat(!current || current.revision === b.revision, 'Tax code changed; reload', 409)
  // VAT and GST belong to a country and never to a US state.
  if (current ? current.country : b.country) return saveVatCode(c, b, current)
  requireThat(!b.country, 'A state sales tax code stays with its state; add a new code for VAT or GST')
  const name = text(b.name ?? (b.retire === true ? current?.name : undefined), 'Tax code name', 100)
  // A code is in the business's own state unless another state is chosen.
  const state = (optionalText(b.state, 'State', 2) || (b.retire === true ? current?.state : null) || (await one(c.db, 'SELECT state FROM pt_entity WHERE id = 1'))?.state || '').toUpperCase()
  requireThat(STATES.includes(state), 'Choose the state this tax is collected for (two-letter code), or a country for VAT or GST')
  if (current?.jurisdictions || b.addressRule !== undefined || b.jurisdictions !== undefined || b.retire === true) return saveAddressCode(c, b, current, name, state)
  if (current) {
    // A new state resets the early-payment treatment to undecided (INVOICE-012); issued offers keep their snapshots.
    const reset = state !== current.state && current.early_treatment !== 'undecided'
    // Reports read the state from the code, so one that counts tax in a locked month keeps its state.
    const closed = `NOT EXISTS (SELECT 1 FROM (SELECT entry_id, tax_code FROM pt_journal_lines
        UNION ALL SELECT i.journal_id, l.tax_code FROM pt_invoice_lines l JOIN pt_invoices i ON i.id = l.invoice_id
        UNION ALL SELECT r.journal_id, l.tax_code FROM pt_sales_receipt_lines l JOIN pt_sales_receipts r ON r.id = l.receipt_id) used
      JOIN pt_journal_entries e ON e.id = used.entry_id AND e.status = 'posted' JOIN pt_periods p ON p.status = 'locked' AND e.entry_date BETWEEN p.start_date AND p.end_date
      WHERE used.tax_code = ?)`
    requireThat(state === current.state || await one(c.db, `SELECT 1 WHERE ${closed}`, current.id), `This code counts tax for ${current.state} in a locked month. Add a new code for ${state}`, 409)
    await run(c.db, [authority(c.actor, 'post'), ...(state === current.state ? [] : [guard(closed, current.id)]),q("UPDATE pt_tax_codes SET name = ?, state = ?, revision = ?, early_treatment = CASE WHEN ? THEN 'undecided' ELSE early_treatment END, early_treatment_revision = CASE WHEN ? THEN NULL ELSE early_treatment_revision END WHERE id = ? AND revision = ?",
      name, state, uid(), state !== current.state ? 1 : 0, state !== current.state ? 1 : 0, current.id, b.revision), changed(),
      audit(who(c.actor), 'tax-code.update', 'tax-code', current.id, { name, state, ...(reset ? { earlyTreatment: { before: current.early_treatment, after: 'undecided' } } : {}) })])
    return (await one(c.db, 'SELECT * FROM pt_tax_codes WHERE id = ?', current.id))!
  }
  const milli = rateMilli(b.rate)
  const liability = await account(c.db, text(b.accountId, 'Sales tax account'))
  requireThat(liability.subtype === 'tax', 'Choose a sales tax liability account')
  const id = uid()
  await run(c.db, [authority(c.actor, 'post'), q('INSERT INTO pt_tax_codes (id, name, rate_milli_percent, account_id, state, active, revision) VALUES (?, ?, ?, ?, ?, 1, ?)', id, name, milli, liability.id, state, uid()),
    audit(who(c.actor), 'tax-code.create', 'tax-code', id, { name, rate: String(b.rate).trim(), state })])
  return (await one(c.db, 'SELECT * FROM pt_tax_codes WHERE id = ?', id))!
} }

export const accountCommands: Record<string, Command> = {
  'account.save': saveAccount,
  'chart.start': startChart,
  'tax-code.save': saveTaxCode,
}
