import { prepareBearerWrite, type ToolContext } from '../../modules/agent-door/index.ts'
import type { Actor, Need } from '../access'
import { requireThat } from '../core'
import { changed, type AuditActor, type Sql } from '../db'

// Only a dispatched Business tool can construct this capability. Neither
// proposal credentials nor a copy of the actor's fields can spend it.
export type Bookkeeper = { kind: 'agent'; id: string; email: string; name: string; delegated: true; business: AuditActor['business'] }
const delegation = new WeakMap<Actor, { need: Need; condition: Sql }>()

export function delegatedCondition(actor: Actor, need: Need) {
  const grant = delegation.get(actor)
  return grant && grant.need === need ? grant.condition : undefined
}

export function requireDelegation(ctx: ToolContext, need: Need) {
  requireThat(ctx.door === 'mcp' && ctx.consent && ctx.person.active && ctx.person.role === 'owner' && need !== 'owner',
    'Active Business delegation required', 403)
}

const delegate = (ctx: ToolContext, seq = -1): Bookkeeper => ({
  kind: 'agent', delegated: true, name: ctx.agent.name, id: ctx.agent.id, email: 'agent:' + ctx.agent.id,
  business: { operation: ctx.operationId, sponsor: ctx.person.id, policySequence: seq, approvers: ctx.approvers.map(p => p.id) },
})

/** Run a command's own checks and planning. Its first write ends the rehearsal, and nothing is kept. */
export async function rehearse(ctx: ToolContext, need: Need, work: (db: D1Database, actor: Bookkeeper) => Promise<unknown>) {
  const end = new Error('Rehearsal ends before the write')
  const stop = async () => { throw end }
  const actor = delegate(ctx)
  delegation.set(actor, { need, condition: { sql: '0', params: [], delegatedBatch: stop } })
  const db = { prepare: (sql: string) => ctx.db.prepare(sql), batch: stop } as unknown as D1Database
  try { await work(db, actor) } catch (error) { if (error !== end) throw error }
}

// Only the run context carries the door's live approval capability.
export function bookkeeper(ctx: ToolContext, need: Need, seq: number, watermark: number): Bookkeeper {
  requireDelegation(ctx, need)
  const actor = delegate(ctx, seq)
  // Pin the signed policy observed before admission, and the books observed
  // before classification. A change in flight invalidates this batch, and so
  // does an owner who takes back the lasting yes this call runs on.
  delegation.set(actor, { need, condition: {
    async delegatedBatch(guard, dependents) {
      const effect = prepareBearerWrite(ctx, guard.sql + ' AND', ...guard.params)
      if (ctx.approvalBatch) return ctx.approvalBatch(effect, dependents)
      // A retired or expired bearer inserts zero rows. Abort before any
      // dependent can run, even for an immediate or retrospective call.
      return ctx.db.batch([effect, ctx.db.prepare(changed().sql), ...dependents])
    },
    sql: `EXISTS (SELECT 1 FROM agent_door_agents a
      JOIN oa_operators o ON o.id=a.sponsor AND o.role='owner' AND o.status='active'
      JOIN bs_settings b ON b.singleton=1 AND b.stopped=0
      JOIN agent_door_state s ON s.id=1 AND s.local_paused=0
      WHERE a.id=? AND a.sponsor=? AND a.revoked=0
      AND json_extract(s.envelope,'$.seq')=? AND json_extract(s.envelope,'$.paused')=0
      AND json_extract(s.envelope,'$.exp')>unixepoch()
      AND NOT EXISTS (SELECT 1 FROM json_each(s.envelope,'$.revoked.consents') WHERE value=?)
      AND NOT EXISTS (SELECT 1 FROM json_each(s.envelope,'$.revoked.agents') WHERE value=a.id))
      AND (SELECT coalesce(max(rowid),0) FROM pt_audit)=?${ctx.standing ? ` AND (${ctx.standing.sql})` : ''}`,
    params: [actor.id, ctx.person.id, seq, ctx.consent, watermark, ...ctx.standing?.values ?? []],
  } })
  return actor
}
