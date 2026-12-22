import { authority, who } from '../access'
import { requireThat, uid } from '../core'
import { audit, one, q, run } from '../db'
import type { Context } from '../context'
import type { Integration } from '../access'
import { customerLink, customerTaken, linkCustomer } from './links'
import type { Entry } from './shape'

type C = Context & { actor: Integration }

/** The Pantry customer for a tool's customer: the one named, the one used before, the same exact name, or a new one. */
export async function customerFor(c: C, source: string, customer: Entry['customer']): Promise<string> {
  const known = await customerLink(c.db, source, customer.id)
  if (known && (!customer.contactId || customer.contactId === known)) return known
  const actor = who(c.actor), link = (id: string) => linkCustomer(actor, source, customer.id, id)
  const named = customer.contactId
    ? await one(c.db, "SELECT id FROM pt_contacts WHERE id=? AND kind='customer'", customer.contactId)
    : await one(c.db, "SELECT c.id FROM pt_contacts c JOIN pt_integration_contacts x ON x.contact_id=c.id WHERE x.credential_id=? AND x.external_id=? AND x.kind='customer'", c.actor.id, customer.id)
  requireThat(named || !customer.contactId, 'contactId names no customer in Pantry')
  const same = named ?? await one(c.db, "SELECT id FROM pt_contacts WHERE kind='customer' AND name=?", customer.name)
  // Two customers of the tool can share a name. They stay two customers here.
  if (same && (named || !await customerTaken(c.db, source, same.id))) {
    await run(c.db, [authority(c.actor, 'post'), link(same.id)])
    return same.id
  }
  const id = uid(), name = same ? `${customer.name.slice(0, 180)} (${customer.id.slice(-16)})` : customer.name
  const email = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(customer.email) ? customer.email : ''
  await run(c.db, [authority(c.actor, 'post'),
    q("INSERT INTO pt_contacts (id,kind,name,email,terms_days,external_ref,bank_reference,active,revision) VALUES (?,'customer',?,?,30,?,'',1,?)", id, name, email, `${source}:${customer.id}`, uid()),
    audit(actor, 'contact.create', 'customer', id, { name }), link(id)])
  return id
}
