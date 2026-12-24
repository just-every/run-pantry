// The agents a paired Business sent here, with the grants each one held at its
// last call. The Business keeps and changes them. Pantry sees them with a call.
import { must } from './access'
import type { Context } from './context'
import { all } from './db'

export async function businessAgentsView(c: Context) {
  must(c.actor, 'owner')
  const rows = await all(c.db, `SELECT a.id, a.name, a.revoked, d.at, json_extract(d.row, '$.scopes') AS grants FROM agent_door_agents a
    LEFT JOIN agent_door_audit d ON d.sequence = (SELECT max(sequence) FROM agent_door_audit WHERE agent = a.id AND json_array_length(row, '$.scopes') > 0)
    ORDER BY a.revoked, a.name, a.id`)
  return { agents: rows.map(r => ({ id: r.id, name: r.name, removed: r.revoked === 1, lastCall: r.at, grants: (JSON.parse(r.grants ?? '[]') as string[]).sort() })) }
}
