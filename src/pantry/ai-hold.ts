// Whether Pantry's own AI must stand still: the hourly books agent (its questions, its emails and filing under standing
// permissions) and every call to the install's model. It follows the agents: Pause on the Agents page, a pause signed by
// this installation's own Business, and a Stop there. A policy that ran out or never came holds nothing.
// This file alone decides. Its SQL is read by itself and carried by the writes that start or land such work.
import type { Bindings } from '../auth.server'
import { authority, who } from './access'
import type { Command } from './context'
import { Fault, requireThat } from './core'
import { audit, guard, one, run, type Sql } from './db'

export type HeldBy = 'here' | 'business' | 'both' | 'stopped'
type Condition = { sql: string; params: unknown[] }

export const heldWords: Record<HeldBy, string> = {
  here: 'Agents are paused in Pantry, so Pantry’s own AI is paused too. It goes on when the owner resumes agents on the Agents page.',
  business: 'Your Business paused its agents, so Pantry’s own AI is paused too. It goes on when agents are resumed there.',
  both: 'Agents are paused in Pantry and in your Business, so Pantry’s own AI is paused too. It goes on when agents are resumed in both.',
  stopped: 'Your Business stopped its link to Pantry, so Pantry’s own AI stopped too. The owner can let it go on under Questions.',
}

const goOnId = 'books-agent.go-on:'
const installed = new WeakSet<D1Database>()
async function tables(db: D1Database) {
  if (installed.has(db)) return { door: true, business: true }
  const names = (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('agent_door_state', 'bs_settings')").all<{ name: string }>()).results.map(r => r.name)
  if (names.length === 2) installed.add(db)
  return { door: names.includes('agent_door_state'), business: names.includes('bs_settings') }
}

/** Who holds it, or NULL while it may work. A Stop ends the link for good, so no Resume can follow it: the Business's last
 * pause then counts no more, and the owner ends the Stop here (`goOn`), for that Stop alone. */
async function heldSql(env: Bindings): Promise<Condition> {
  const { door, business } = await tables(env.DB)
  return {
    sql: `(SELECT CASE WHEN ended AND NOT going THEN 'stopped' WHEN here AND there AND NOT ended THEN 'both' WHEN here THEN 'here' WHEN there AND NOT ended THEN 'business' END FROM (SELECT
      ${door ? 'EXISTS (SELECT 1 FROM agent_door_state WHERE id = 1 AND local_paused <> 0)' : '0'} AS here,
      ${door ? "EXISTS (SELECT 1 FROM agent_door_state WHERE id = 1 AND json_extract(envelope, '$.paused') IS 1 AND json_extract(envelope, '$.iss') IS ? AND json_extract(envelope, '$.sub') IS ?)" : '0'} AS there,
      ${business ? 'EXISTS (SELECT 1 FROM bs_settings WHERE singleton = 1 AND stopped = 1)' : '0'} AS ended,
      ${business ? `EXISTS (SELECT 1 FROM pt_audit WHERE id = '${goOnId}' || (SELECT token FROM bs_settings WHERE singleton = 1))` : '0'} AS going))`,
    params: door ? [env.RER_OWNER_CLAIM_ISSUER ?? '', env.RER_OWNER_CLAIM_INSTALLATION_ID ?? ''] : [],
  }
}

/** True while the AI may work: a condition for the write that claims its work. */
export async function aiRuns(env: Bindings): Promise<Condition> {
  const held = await heldSql(env)
  return { sql: `${held.sql} IS NULL`, params: held.params }
}
/** The same as a guard: the batch that lands its work rolls back while it is held. */
export async function aiFence(env: Bindings): Promise<Sql> {
  const runs = await aiRuns(env)
  return guard(runs.sql, ...runs.params)
}
export async function heldBy(env: Bindings): Promise<HeldBy | null> {
  const held = await heldSql(env)
  return (await one<{ by: HeldBy | null }>(env.DB, `SELECT ${held.sql} AS by`, ...held.params))!.by
}
/** What pages show about it, or null while it works. */
export async function heldNotice(env: Bindings) {
  const by = await heldBy(env)
  return by && { by, words: heldWords[by] }
}

/** No AI work was started, or what it found was not used. */
export class AiHeld extends Fault { constructor(by: HeldBy) { super(409, heldWords[by]) } }
export async function demandAi(env: Bindings) { const by = await heldBy(env); if (by) throw new AiHeld(by) }
/** A guard refuses without a reason. Says it was the hold where one stands. */
export async function orHeld(env: Bindings, error: unknown): Promise<unknown> {
  if (error instanceof AiHeld || !(error instanceof Fault && error.status === 409)) return error
  const by = await heldBy(env)
  return by ? new AiHeld(by) : error
}

/** The owner's own way on after a Stop. A later Pause holds again. */
export const goOn: Command = { need: 'owner', async run(c) {
  requireThat(c.actor.kind === 'person', 'The owner lets Pantry’s own AI go on', 403)
  requireThat(await heldBy(c.env) === 'stopped', 'Your Business has not stopped Pantry’s own AI', 409)
  const { token } = (await one<{ token: string }>(c.db, 'SELECT token FROM bs_settings WHERE singleton = 1'))!
  const entry = audit(who(c.actor), 'books-agent.go-on', 'books-agent', '1')
  entry.auditEvent!.id = goOnId + token
  await run(c.db, [authority(c.actor, 'owner'), guard('EXISTS (SELECT 1 FROM bs_settings WHERE singleton = 1 AND stopped = 1 AND token = ?)', token), entry])
  return { held: await heldNotice(c.env) }
} }
