// Who is acting and what they may do. Every handler resolves the actor, checks
// the capability it needs, and puts the same check into its write batch as a
// guard, so a role removed or a session revoked mid-request still stops the write.
import { operatorAuth, runtimeBindings, type Bindings } from '../auth.server'
import { Fault, requireThat, sha256 } from './core'
import { guard, one, type AuditActor, type Sql } from './db'
import { delegatedCondition, type Bookkeeper } from './agent-door/authority'
import { standingReadCondition } from './report-delivery/authority'

export type Need = 'read' | 'record' | 'post' | 'lock' | 'reopen' | 'owner'
export type Role = 'owner' | 'bookkeeper' | 'accountant' | 'viewer' | 'sales' | 'payables-clerk' | 'time-only'

export type Person = {
  kind: 'person'; id: string; email: string; name: string; session: string; role: Role
  grants: { post: boolean; lock: boolean; reopen: boolean }; revision?: string
  policy?: { bankAccounts: string[] | null; timePeople: string[]; billLimit: number | null; paymentLimit: number | null; journalLimit: number | null; maskTin: boolean; maskBank: boolean; privacyRevision: string }
}
export type Agent = { kind: 'agent'; id: string; email: string; name: string; tokenHash: string }
export type Integration = { kind: 'integration'; id: string; email: string; name: string; tokenHash: string; scope: string }
export type Actor = Person | Agent | Integration | Bookkeeper

export async function person(request: Request, original: Bindings): Promise<Person> {
  const env = runtimeBindings(original)
  requireThat(new URL(request.url).origin === env.AUTH_ORIGIN, 'Invalid host', 403)
  if (!['GET', 'HEAD'].includes(request.method))
    requireThat(request.headers.get('origin') === env.AUTH_ORIGIN && request.headers.get('sec-fetch-site') !== 'cross-site', 'Invalid origin', 403)
  const session = await operatorAuth(env).getSession(request)
  requireThat(session, 'Sign in required', 401)
  const base = { kind: 'person' as const, id: session.operator.id, email: session.operator.email.toLowerCase(), name: session.operator.displayName, session: session.id }
  if (session.operator.role === 'owner') return { ...base, role: 'owner', grants: { post: true, lock: true, reopen: true } }
  const member = await one(env.DB, 'SELECT m.*, p.mask_tin, p.mask_bank, p.revision AS privacy_revision FROM pt_members m JOIN pt_role_privacy p ON p.role = m.role WHERE m.email = ? AND m.active = 1', base.email)
  requireThat(member, env.AUTH_LOCAL === 'true' && base.email.endsWith('@dev.localhost')
    ? `${base.email} has no role in these books yet. Sign out, sign in as the owner, and add ${base.email} under Settings › People and permissions with the role to try.`
    : 'You have no role in these books; ask the owner to add you', 403)
  return { ...base, name: member.name, role: member.role, revision: member.revision, policy: { bankAccounts: member.bank_accounts === null ? null : JSON.parse(member.bank_accounts), timePeople: JSON.parse(member.time_people), billLimit: member.bill_limit_cents, paymentLimit: member.payment_limit_cents, journalLimit: member.journal_limit_cents, maskTin: !!member.mask_tin, maskBank: !!member.mask_bank, privacyRevision: member.privacy_revision }, grants: { post: !!member.can_post && !['viewer', 'time-only'].includes(member.role), lock: !!member.can_lock && ['bookkeeper', 'accountant'].includes(member.role), reopen: !!member.can_reopen && ['bookkeeper', 'accountant'].includes(member.role) } }
}

export async function agent(request: Request, env: Bindings): Promise<Agent> {
  requireThat(new URL(request.url).origin === runtimeBindings(env).AUTH_ORIGIN, 'Invalid host', 403)
  const header = request.headers.get('authorization') ?? ''
  const token = /^Bearer (pantry_agent_[A-Za-z0-9_-]{32,})$/.exec(header)?.[1]
  requireThat(token, 'Agent token required', 401)
  const tokenHash = await sha256(token)
  const row = await one<{ id: string; name: string }>(env.DB, 'SELECT id, name FROM pt_agents WHERE token_hash = ? AND active = 1', tokenHash)
  requireThat(row, 'Agent token is not active', 401)
  return { kind: 'agent', id: row.id, name: row.name, email: `agent:${row.name}`, tokenHash }
}

export function allowed(actor: Person, need: Need) {
  if (actor.role === 'owner') return true
  if (need === 'read') return true
  if (need === 'owner') return false
  if (actor.role === 'viewer') return false
  if (need === 'record') return true
  if (actor.role === 'time-only') return false
  if ((need === 'lock' || need === 'reopen') && !['bookkeeper', 'accountant'].includes(actor.role)) return false
  return actor.grants[need]
}

export function must(actor: Actor, need: Need) {
  if (actor.kind === 'integration') throw new Fault(403, 'Integration credentials use only the integration API')
  if (actor.kind === 'agent') {
    if (delegatedCondition(actor, need)) return
    throw new Fault(403, 'This credential cannot perform that bookkeeping action')
  }
  if (!allowed(actor, need)) throw new Fault(403, ({ read: 'Viewing', record: 'Recording', post: 'Posting', lock: 'Locking periods', reopen: 'Approving reopening', owner: 'Owner access' } as const)[need] + ' is not part of your role')
}

const sessionLive = "EXISTS (SELECT 1 FROM oa_sessions se JOIN oa_operators o ON o.id = se.operator_id WHERE se.id = ? AND o.id = ? AND o.version = se.operator_version AND o.status = 'active' AND se.revoked_at IS NULL AND se.expires_at > unixepoch() * 1000"

/** The capability check as a scalar SQL condition, for guards and the import kit's fences. */
export function authorityCondition(actor: Actor, need: Need): Sql {
  const standing = standingReadCondition(actor, need)
  if (standing) return standing
  if (actor.kind === 'integration') return {
    sql: `EXISTS (SELECT 1 FROM pt_integrations i WHERE i.id = ? AND i.token_hash = ? AND i.revoked_at IS NULL AND EXISTS (SELECT 1 FROM json_each(i.scopes) WHERE value = ?)${need === 'post' ? " AND EXISTS (SELECT 1 FROM json_each(i.scopes) WHERE value = 'post')" : ''})`,
    params: [actor.id, actor.tokenHash, actor.scope],
  }
  if (actor.kind === 'agent' && 'delegated' in actor) return delegatedCondition(actor, need) ?? { sql: '0', params: [] }
  if (actor.kind === 'agent') return { sql: 'EXISTS (SELECT 1 FROM pt_agents WHERE id = ? AND token_hash = ? AND active = 1)', params: [actor.id, actor.tokenHash] }
  if (actor.role === 'owner') return { sql: `${sessionLive} AND o.role = 'owner')`, params: [actor.session, actor.id] }
  if (need === 'owner') return { sql: '0', params: [] }
  const grant = need === 'post' ? 'AND m.can_post = 1' : need === 'lock' ? 'AND m.can_lock = 1' : need === 'reopen' ? 'AND m.can_reopen = 1' : ''
  const role = need === 'read' ? '' : need === 'record' ? "AND m.role <> 'viewer'" : need === 'post' ? "AND m.role NOT IN ('viewer','time-only')" : "AND m.role IN ('bookkeeper','accountant')"
  return { sql: `${sessionLive}) AND EXISTS (SELECT 1 FROM pt_members m WHERE m.email = ? AND m.active = 1 AND m.role = ? AND m.revision = ? ${role} ${grant} AND EXISTS (SELECT 1 FROM pt_role_privacy p WHERE p.role = m.role AND p.revision = ?))`, params: [actor.session, actor.id, actor.email, actor.role, actor.revision ?? '', actor.policy?.privacyRevision ?? ''] }
}

/** The capability check evaluated inside the write batch. */
export function authority(actor: Actor, need: Need): Sql {
  const c = authorityCondition(actor, need)
  if (c.delegatedBatch) return { ...c, sql: `INSERT INTO pt_guard(ok) SELECT 1 WHERE ${c.sql}` }
  return guard(c.sql, ...c.params)
}

export const who = (actor: Actor | AuditActor): AuditActor => ({
  email: actor.email, kind: actor.kind, ...('business' in actor && actor.business ? { business: actor.business } : {}),
})

/** Pantry itself, acting in due work or on a provider's confirmation; `role` names the job. */
export const pantry = (role: 'checks' | 'reminders' | 'recurring' | 'auto-match' | 'stripe' | 'gusto' | 'customer'): AuditActor => ({ email: `pantry:${role}`, kind: 'system' })

/** Who the owner is now: the active owner operator, else the install's configured owner email. */
export async function ownerEmail(db: D1Database, env: Bindings) {
  const row = await one<{ email: string }>(db, "SELECT lower(email) AS email FROM oa_operators WHERE role = 'owner' AND status = 'active' ORDER BY created_at LIMIT 1")
  return (row?.email ?? String(runtimeBindings(env).OWNER_EMAIL ?? '')).trim().toLowerCase()
}

/** Tax identity is a deliberate, fresh native-session disclosure. */
export async function tinAuthority(c: { actor: Actor; request: Request; env: Bindings }) {
  const actor = c.actor
  requireThat(actor.kind === 'person' && ['owner', 'accountant'].includes(actor.role) && !actor.policy?.maskTin, 'Only the owner or an unmasked accountant may reveal tax identity', 403)
  try { await operatorAuth(runtimeBindings(c.env)).requireStepUp(c.request, 'export') }
  catch { throw new Fault(403, 'Confirm your sign-in before revealing tax identity') }
  const fresh = await one(c.env.DB, "SELECT 1 FROM oa_step_up_challenges WHERE session_id=? AND operator_id=? AND action='export' AND consumed_at>=? AND expires_at>?", actor.session, actor.id, Date.now()-300000, Date.now())
  requireThat(fresh, 'Confirm your sign-in before revealing tax identity', 403)
  return [authority(actor, 'read'), guard(`EXISTS (SELECT 1 FROM oa_step_up_challenges c JOIN oa_sessions s ON s.id=c.session_id JOIN oa_operators o ON o.id=s.operator_id
    WHERE c.session_id=? AND c.operator_id=? AND c.operator_version=o.version AND c.action='export' AND c.consumed_at IS NOT NULL AND c.consumed_at>=? AND c.expires_at>?)`, actor.session, actor.id, Date.now()-300000, Date.now())]
}
