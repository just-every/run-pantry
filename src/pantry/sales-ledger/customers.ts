import { authority, who } from '../access'
import { requireThat, uid } from '../core'
import { all, audit, one, q, run } from '../db'
import type { Context } from '../context'
import type { Integration } from '../access'
import { customerLink, customerTaken, linkCustomer } from './links'
import type { Entry } from './shape'

type C = Context & { actor: Integration }

/** The name of a second contact of one name: the tool's own ID tells the two apart. */
export const ownName = (name: string, id: string) => `${name.slice(0, 180)} (${id.slice(-16)})`

/** The contact a tool's new ID means by its name, or a free name for a new one. Two people can share a name: one this
 *  connection already holds under another ID, or a customer whose address differs, is somebody else. A vendor's address
 *  settles nothing: a second vendor would hide a bill entered twice and split the 1099 total. An earlier connection that
 *  used the same ID for the contact settles it (`known`). An inactive one is still returned, and waits for the owner.
 *  `source` is a sales ledger, which never changes an address, so there a contact without one can be the same customer. */
export async function namesake(db: D1Database, credential: string, kind: string, name: string, id: string, email: string, source?: string) {
  const own = ownName(name, id), held = await all(db, 'SELECT * FROM pt_contacts WHERE kind=? AND name IN (?,?)', kind, own, name)
  for (const contact of [own, name].flatMap(n => held.filter(h => h.name === n))) {
    const links = await all(db, 'SELECT credential_id, external_id FROM pt_integration_contacts WHERE contact_id=?', contact.id)
    const taken = links.some(l => l.credential_id === credential && l.external_id !== id) || (source && await customerTaken(db, source, contact.id))
    const known = links.some(l => l.external_id === id), differs = kind === 'customer' && email && email !== contact.email.toLowerCase() && (contact.email || !source)
    if (!taken && (known || !contact.active || !differs)) return { contact, known, name }
  }
  const free = [name, own].find(n => !held.some(h => h.name === n))
  requireThat(free, `Pantry already has another ${name} and another ${own}. Ask the owner to rename one of them, then send this again`, 409)
  return { contact: null, known: false, name: free }
}

/** The Pantry customer for a tool's customer: the one named, the one used before, the same exact name, or a new one. */
export async function customerFor(c: C, source: string, customer: Entry['customer']): Promise<string> {
  const known = await customerLink(c.db, source, customer.id)
  if (known && (!customer.contactId || customer.contactId === known)) return known
  const actor = who(c.actor), link = (id: string) => linkCustomer(actor, source, customer.id, id)
  const named = customer.contactId
    ? await one(c.db, "SELECT id FROM pt_contacts WHERE id=? AND kind='customer'", customer.contactId)
    : await one(c.db, "SELECT c.id FROM pt_contacts c JOIN pt_integration_contacts x ON x.contact_id=c.id WHERE x.credential_id=? AND x.external_id=? AND x.kind='customer'", c.actor.id, customer.id)
  requireThat(named || !customer.contactId, 'contactId names no customer in Pantry')
  const email = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(customer.email) ? customer.email : ''
  const { contact: same, name } = named ? { contact: named, name: customer.name } : await namesake(c.db, c.actor.id, 'customer', customer.name, customer.id, email, source)
  if (same) {
    await run(c.db, [authority(c.actor, 'post'), link(same.id)])
    return same.id
  }
  const id = uid()
  await run(c.db, [authority(c.actor, 'post'),
    q("INSERT INTO pt_contacts (id,kind,name,email,terms_days,external_ref,bank_reference,active,revision) VALUES (?,'customer',?,?,30,?,'',1,?)", id, name, email, `${source}:${customer.id}`, uid()),
    audit(actor, 'contact.create', 'customer', id, { name }), link(id)])
  return id
}
