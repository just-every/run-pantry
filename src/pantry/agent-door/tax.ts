// VAT and GST: the codes a company uses, and what a period owes. The figures
// come from the books. Nothing here files a return or decides one is right.
import { accountCommands } from '../accounts'
import type { Command } from '../context'
import { all, one } from '../db'
import { requireEntity } from '../settings'
import { taxOwed } from '../tax-owed'
import { parseTaxCode, TAX_NAMES, TREATMENTS } from '../vat'
import type { Data } from '../core'
import { day, id, readTool, schema, writeTool, type Dispatch } from './tools'

const same = (db: D1Database, p: Data) => one(db, `SELECT id FROM pt_tax_codes WHERE active = 1 AND name = ? AND country = ? AND tax_name = ? AND treatment = ?
  AND rate_milli_percent = ? AND reverse_rate_milli_percent = ? AND account_id = ?`, p.name, p.country, p.taxName, p.treatment, p.rate, p.reverseRate, p.accountId)
const recordCode: Command = { need: 'post', async run(c, b) {
  const found = await same(c.db, await parseTaxCode(c.db, b))
  return found ? { id: found.id, existing: true } : { id: (await accountCommands['tax-code.save'].run(c, b)).id, existing: false }
} }
const recordScopes: Record<string, string[]> = { invoice: ['invoices:read'], credit: ['invoices:read'], bill: ['bills:record', 'bills:read'], journal: ['journals:read'] }

export function taxTools(dispatch: Dispatch) {
  return [
    writeTool(dispatch, {
      name: 'tax.code.record', scope: 'tax-codes:record', clause: 'PAN-04', title: 'Add a VAT or GST rate',
      description: 'Add one VAT or GST code the owner or accountant confirmed, for sales and purchases. Treatment is standard, reduced, zero, exempt or reverse-charge. Leave rate out for zero and exempt. For reverse-charge give the rate the company accounts for itself on purchases; a sale with that code charges nothing. Add a code for each rate and treatment used. The same code again returns the saved one. A rate never changes: record a new code for a new rate. The owner sets up US state sales tax.',
      input: schema({ name: { type: 'string', minLength: 1, maxLength: 100 }, country: { type: 'string', pattern: '^[A-Z]{2}$', description: 'Two-letter country, such as IE or AU' },
        taxName: { enum: [...TAX_NAMES], description: 'For Canada give GST, also for HST: a rate above 5% is printed as HST' }, treatment: { enum: [...TREATMENTS] }, rate: { type: 'string', pattern: '^[0-9]{1,2}(\\.[0-9]{1,3})?$', description: 'Percentage, such as 23 or 13.5' },
        accountId: { ...id, description: 'Account with subtype tax. Leave out when the chart has only one' } }, ['name', 'country', 'taxName', 'treatment']),
      command: recordCode, receipt: row => row,
      async inspect(db, b) {
        const p = await parseTaxCode(db, b)
        return { count: 1, source: p.accountId, description: 'Add the tax code ' + p.name, facts: [`${p.taxName} in ${p.country}, ${p.treatment}, ${(p.rate || p.reverseRate) / 1000}%`] }
      },
    }),
    readTool({
      name: 'tax.inspect', scope: 'tax:read', clause: 'PAN-12', title: 'Read the VAT or GST owed for a period',
      description: 'Read tax on sales less tax on purchases for inclusive dates, by code, with the entries behind each figure and a tie to the ledger. Amounts are book currency minor units. owed is taxOnSales plus reverseChargeDue less taxOnPurchases; below zero the tax office owes the company. basis is the company’s declared one unless given, and accrual where none is declared. Give purchasesBasis only where the scheme counts purchases differently from sales. A journal line counts when it carries a tax code. ledger otherEntries lists what moved the tax account without one, and is left out of owed. withoutCode.processorFees is card fees billed without a code, so any tax inside them was not reclaimed. movedIn is money and credits on items brought in from earlier books whose tax is not in owed yet: pantry.move_in.items shows what each still waits for. An entry with cashBasisOnly in otherEntries is tax still held in the opening balances, or tax on a bad debt. Read withoutCode, movedIn, restsOn and any next before you report. Not a tax return: never call it correct or filed.',
      input: schema({ from: day, to: day, basis: { enum: ['cash', 'accrual'] }, purchasesBasis: { enum: ['cash', 'accrual'] } }, ['from', 'to']),
    }, async (b, { db, scopes }) => {
      const entity = await requireEntity(db), report = await taxOwed(db, b), codes = await all(db, 'SELECT id FROM pt_tax_codes WHERE country IS NOT NULL AND active = 1')
      const shown = (kind: string, recordId: string | null) => recordId && recordScopes[kind]?.some(scope => scopes.includes(scope)) ? { id: recordId } : {}
      const entries = report.entries.map(({ record, ...e }) => ({ ...e, record: { kind: record.kind, number: record.number, ...shown(record.kind, record.id) } }))
      const bills = report.withoutCode.bills.map(({ id: billId, ...row }) => ({ ...row, ...shown('bill', billId) }))
      const ledger = report.ledger && { ...report.ledger, accounts: report.ledger.accounts.map(a => ({ ...a, otherEntries: a.otherEntries.map(({ id: entryId, ...e }) => ({ ...e, ...(scopes.includes('journals:read') ? { id: entryId } : {}) })) })) }
      // The number names the record. Who it is with belongs to the grants that read invoices and bills.
      const movedIn = report.movedIn && { ...report.movedIn, items: report.movedIn.items.map(({ id: itemId, party: _with, ...item }) => ({ ...item, ...shown(item.kind, itemId) })) }
      const { from, to, next: steps, ...figures } = report
      const assumed = entity.tax_method === 'undeclared' && !b.basis
      const next = [...(assumed ? ['The company has declared no tax basis, so these figures are on the accrual basis. Ask the owner or accountant which basis the VAT or GST is paid on, and read again with basis cash if that is it. The two can differ in amount and in sign.'] : []), ...(codes.length ? [] : ['No VAT or GST code is set up. Record the company’s rates with pantry.tax.code.record.']), ...steps].join(' ')
      return { result: { from, to, currency: entity.book_currency, declaredBasis: entity.tax_method, ...figures, entries, withoutCode: { ...report.withoutCode, bills }, movedIn, ledger,
        ...(next ? { next } : {}) }, count: 1 + entries.length }
    }),
  ]
}
