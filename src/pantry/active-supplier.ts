import { ToolRefusal } from '../modules/agent-door/index.ts'
import { requireThat } from './core'
import { all } from './db'

/** The one active supplier with this ID or this name, whatever its capitals. One nobody added, one the owner retired and a name two share each need another step. */
export async function activeSupplier(db: D1Database, supplier: string): Promise<{ id: string; name: string }> {
  const given = supplier.trim(), known = await all<{ id: string; name: string; active: number }>(db, `SELECT id, name, active FROM pt_contacts WHERE kind='vendor' AND erased_at IS NULL
    AND (id=?1 OR lower(name)=lower(?1))`, given), found = known.filter(s => s.active)
  if (found.length === 1) return found[0]
  requireThat(found.length || !known.length, 'Vendor is inactive', 409)
  throw new ToolRefusal('supplier_unavailable', found.length ? `More than one active supplier has the name “${given}”.` : `No supplier in the books has the name or ID “${given}”.`,
    { next: found.length ? 'Nothing was recorded. Use the ID pantry.contact.record returned, or ask the owner to rename one under Sales & bills.'
      : 'Nothing was recorded. Add a new supplier with pantry.contact.record and use its ID. Without that grant, ask the owner to add it under Sales & bills.' })
}
