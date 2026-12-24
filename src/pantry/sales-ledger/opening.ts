// An invoice from before the books start is not booked again. When the opening balances
// hold it, the tool's entry stands for that one, so money that comes later can settle it.
import type { Integration } from '../access'
import type { Context } from '../context'
import { currencyDocument } from '../currency/foreign'
import { one } from '../db'
import { customerFor } from './customers'
import { claimed, customerLink } from './links'
import { Refusal, type Of } from './shape'

const text = (cents: number) => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`

/** The opening invoice with this number. It carries what was still open, so it can be less than the bill, never more. */
export async function openingInvoice(c: Context & { actor: Integration }, source: string, e: Of<'invoice'>, home: string): Promise<string | null> {
  const row = await one(c.db, `SELECT i.id, i.customer_id, i.issue_date, i.total_cents, p.name FROM pt_invoices i JOIN pt_contacts p ON p.id=i.customer_id
    WHERE i.number=? AND i.kind='invoice' AND i.opening=1 AND i.status='issued' AND i.void_date IS NULL AND EXISTS (SELECT 1 FROM pt_cutovers c WHERE c.status='accepted')`, e.number)
  if (!row) return null
  // An invoice moved in with its own currency is compared, and later settled, in that currency.
  const doc = await currencyDocument(c.db, 'invoice', row.id), currency = doc?.currency ?? home, open = doc?.foreign_cents ?? row.total_cents
  if (e.currency !== currency) throw new Refusal('other_currency', `Pantry's opening balances hold ${e.number} in ${currency}, and this entry is in ${e.currency}.`, 'Keep it in the billing tool and tell the owner. The accountant records its money by hand.')
  const named = e.customer.contactId ?? await customerLink(c.db, source, e.customer.id)
  const same = named ? named === row.customer_id : e.customer.name === row.name
  // The bill's number, date and name say whose it is, so another address on it does not.
  if (!same || row.issue_date !== e.date || open > e.total || await claimed(c.db, row.id) || await customerFor(c, source, { ...e.customer, email: '' }) !== row.customer_id)
    throw new Refusal('number_taken', `Pantry's opening balances hold ${e.number}: ${currency} ${text(open)} from ${row.name}, dated ${row.issue_date}. It is not this entry.`, 'Compare the two records, and correct the wrong one. Until then its later payments wait.')
  return row.id
}
