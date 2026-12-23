import { ToolRefusal } from '../modules/agent-door/index.ts'
import { all } from './db'

/** The one active supplier with this ID or this name, whatever its capitals. */
export async function activeSupplier(db: D1Database, supplier: string): Promise<{ id: string; name: string }> {
  const found = await all<{ id: string; name: string }>(db, `SELECT id, name FROM pt_contacts WHERE kind='vendor' AND active=1 AND erased_at IS NULL
    AND (id=? OR lower(name)=lower(?))`, supplier.trim(), supplier.trim())
  if (found.length === 1) return found[0]
  throw new ToolRefusal('supplier_unavailable', found.length ? 'More than one active supplier has this name.' : 'No active supplier has this name or ID.',
    { next: found.length ? 'Use the ID pantry.contact.record returned, or ask the owner to rename one under Sales & bills.'
      : 'Add a new supplier with pantry.contact.record and use its ID. Without that grant, ask the owner to add it under Sales & bills.' })
}
