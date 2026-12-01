import { authority, who } from './access'
import { ADDRESS_REGIONS, ENTITY_TYPES, TAX_PROFILES } from './book-region'
import type { Command } from './context'
import { date, now, optionalText, requireThat, text, uid } from './core'
import { audit, changed, guard, one, q, run, type Sql } from './db'

export async function entity(db: D1Database) {
  return one(db, 'SELECT * FROM pt_entity WHERE id = 1')
}

export async function requireEntity(db: D1Database) {
  const row = await entity(db)
  requireThat(row, 'Set up the business first', 409)
  return row
}

const fields = [
  'legal_name', 'entity_type', 'state', 'address_country', 'currency', 'tax_profile', 'fiscal_year_start',
  'tax_method', 'policies', 'books_start', 'revision', 'updated_by', 'updated_at',
] as const

export async function bookTaxProfile(db: D1Database): Promise<string> {
  return (await one<{ tax_profile: string }>(db, 'SELECT tax_profile FROM pt_entity WHERE id = 1'))?.tax_profile ?? 'us-sales-tax'
}

export const taxProfileFence = (profile: string) =>
  guard("COALESCE((SELECT tax_profile FROM pt_entity WHERE id = 1), 'us-sales-tax') = ?", profile)

export const saveEntity: Command = { need: 'owner', async run(c, b) {
  const current = await entity(c.db)
  if (current) requireThat(b.revision === current.revision, 'Business settings changed; reload', 409)
  if (!current && b.addressCountry !== undefined) {
    requireThat(b.currency != null && b.taxProfile != null, 'Choose a book currency and a tax profile for regional setup')
  }
  const entityType = text(b.entityType, 'Entity type')
  requireThat(Object.hasOwn(ENTITY_TYPES, entityType), 'Choose an entity type')
  const country = text(b.addressCountry ?? current?.address_country ?? 'US', 'Business address country')
  requireThat(country === 'US' || country === 'AU', 'Choose a supported business address country')
  const state = text(b.state, 'Business address region')
  requireThat(ADDRESS_REGIONS[country].includes(state), 'Choose a region for the business address country')
  const currency = text(b.currency ?? current?.currency ?? 'USD', 'Book currency')
  requireThat(currency === 'USD' || currency === 'AUD', 'Choose a supported book currency')
  const taxProfile = text(b.taxProfile ?? current?.tax_profile ?? 'us-sales-tax', 'Tax profile')
  requireThat(Object.hasOwn(TAX_PROFILES, taxProfile), 'Choose a supported tax profile')
  const fiscalYearStart = Number(b.fiscalYearStart)
  requireThat(Number.isInteger(fiscalYearStart) && fiscalYearStart >= 1 && fiscalYearStart <= 12, 'Fiscal year start must be a month (1–12)')
  const taxMethod = text(b.taxMethod, 'Tax accounting method')
  requireThat(['cash', 'accrual', 'undeclared'].includes(taxMethod), 'Tax method is cash, accrual or undeclared (decided with your accountant)')
  const booksStart = date(b.booksStart, 'Books start date')
  const legalName = text(b.legalName, 'Legal name', 200)
  const after = {
    id: 1, legal_name: legalName, entity_type: entityType, state, address_country: country, currency, tax_profile: taxProfile,
    fiscal_year_start: fiscalYearStart, book_basis: 'accrual', tax_method: taxMethod, books_start: booksStart,
    policies: optionalText(b.policies, 'Book and report policies', 5000), revision: uid(), updated_by: c.actor.email, updated_at: now(),
  }
  const checks: Sql[] = []
  async function keepWhenUsed(query: string, message: string) {
    requireThat(!await one(c.db, `${query} LIMIT 1`), message, 409)
    checks.push(guard(`NOT EXISTS (${query})`))
  }
  if ((current?.currency ?? 'USD') !== currency) {
    await keepWhenUsed('SELECT 1 FROM pt_accounts UNION ALL SELECT 1 FROM pt_feed_items UNION ALL SELECT 1 FROM pt_receipts', 'Book currency cannot change after accounts, bank connections or receipts exist')
  }
  if ((current?.tax_profile ?? 'us-sales-tax') !== taxProfile) {
    await keepWhenUsed('SELECT 1 FROM pt_tax_codes UNION ALL SELECT 1 FROM pt_invoices', 'Tax profile cannot change once tax codes or invoices have been recorded')
  }
  if (current && current.books_start !== booksStart) {
    await keepWhenUsed("SELECT 1 FROM pt_journal_entries WHERE status = 'posted'", 'Books start cannot move once entries are posted')
  }
  const values = fields.map(field => after[field])
  await run(c.db, [authority(c.actor, 'owner'), ...checks,
    current
      ? q(`UPDATE pt_entity SET ${fields.map(field => `${field} = ?`).join(', ')} WHERE id = 1 AND revision = ?`, ...values, current.revision)
      : q(`INSERT INTO pt_entity (id, ${fields.join(', ')}) VALUES (1, ${fields.map(() => '?').join(', ')})`, ...values),
    changed(),
    audit(who(c.actor), current ? 'entity.update' : 'entity.create', 'entity', '1', { legalName, entityType, state, addressCountry: country, currency, taxProfile, fiscalYearStart, taxMethod, before: current, after })])
  return (await entity(c.db))!
} }
