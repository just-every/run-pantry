// The customers and vendors as one plain table, for an owner who takes the
// books elsewhere. Internal notes and tax numbers are not in it.
import { all } from './db'
import { csv } from './portability/format'

export async function contactListCsv(db: D1Database) {
  const contacts = await all(db, 'SELECT kind, name, email, phone, address, terms_days, active FROM pt_contacts WHERE erased_at IS NULL ORDER BY kind, name COLLATE NOCASE, id')
  const body = csv([['Kind', 'Name', 'Email', 'Phone', 'Address', 'Terms days', 'Active'],
    ...contacts.map(c => [c.kind, c.name, c.email, c.phone, c.address, c.terms_days, c.active ? 'yes' : 'no'])])
  return new Response(body, { headers: {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': 'attachment; filename="pantry-customers-and-vendors.csv"',
    'cache-control': 'no-store',
  } })
}
