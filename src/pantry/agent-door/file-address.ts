// The address an agent fetches one file from. It is one fixed path; what it opens
// stands sealed in the header beside it, so no request log holds it and Pantry
// keeps nothing. It names one version of one document by its digest, runs out
// after a few minutes and works only while the agent that read it still has access.
import type { Bindings } from '../../auth.server'
import { tokenRevocationSql } from '../../modules/agent-access-revocation/index.ts'
import type { ToolContext } from '../../modules/agent-door/index.ts'
import { Fault } from '../core'
import { one } from '../db'
import { issuedFile, type FileRef, type IssuedFile } from '../issued-files'
import { seal, unseal } from '../seal'

export const FILE_PATH = '/agent-file'
const PURPOSE = 'agent-file', MINUTES = 5

type Bearer = { business: string; jti: string; exp: number }
type Held = { file: FileRef; day: string; sha256: string; until: number; agent: string; sponsor: string; consent: string; policy: number | null; bearer: Bearer }

/** The claims of the credential this request came in with. The door has already verified it. */
function bearerOf(request: Request): Bearer | null {
  const body = /^Bearer\s+[\w-]+\.([\w-]+)\.[\w-]+$/i.exec(request.headers.get('authorization') ?? '')?.[1]
  if (!body) return null
  const { business, jti, exp } = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))))
  return { business, jti, exp }
}

/**
 * Gives out addresses for this call, or null where the agent itself is not calling: when a person answers a read
 * their policy held, its result is saved. The agent's next call reads again and gets the addresses.
 */
export async function addresses(env: Bindings, request: Request, ctx: ToolContext, day: string) {
  const bearer = bearerOf(request), { consent } = ctx
  if (!bearer || !consent) return null
  const state = await one(ctx.db, "SELECT json_extract(envelope,'$.revision') AS policy FROM agent_door_state WHERE id=1")
  const until = Math.min(Math.floor(ctx.now() / 1000) + MINUTES * 60, bearer.exp)
  const url = env.AUTH_ORIGIN + FILE_PATH
  return {
    expiresAt: new Date(until * 1000).toISOString(),
    async curl({ kind, id, shows, sha256 }: IssuedFile, saveAs: string) {
      const held: Held = { file: { kind, id, shows }, day, sha256, until, agent: ctx.agent.id, sponsor: ctx.person.id, consent, policy: state?.policy ?? null, bearer }
      return `curl -fsS -o "${saveAs}" -H "Authorization: Bearer ${await seal(env.SESSION_SECRET, PURPOSE, JSON.stringify(held))}" "${url}"`
    },
  }
}

/** Whether the agent could still call Pantry now, under the policy it read the document with. */
const stillAllowed = (env: Bindings, { agent, sponsor, consent, policy, bearer }: Held, now: number) => one(env.DB, `SELECT 1 FROM agent_door_agents a
  JOIN oa_operators o ON o.id=a.sponsor AND o.role='owner' AND o.status='active'
  JOIN bs_settings b ON b.singleton=1 AND b.stopped=0
  JOIN agent_door_state s ON s.id=1 AND s.local_paused=0
  WHERE a.id=? AND a.sponsor=? AND a.revoked=0
    AND json_extract(s.envelope,'$.paused')=0 AND json_extract(s.envelope,'$.exp')>? AND json_extract(s.envelope,'$.business')=? AND json_extract(s.envelope,'$.revision') IS ?
    AND NOT EXISTS (SELECT 1 FROM json_each(s.envelope,'$.revoked.consents') WHERE value=?)
    AND NOT EXISTS (SELECT 1 FROM json_each(s.envelope,'$.revoked.agents') WHERE value=a.id)
    AND NOT EXISTS (${tokenRevocationSql})`,
agent, sponsor, now, bearer.business, policy, consent, env.RER_OWNER_CLAIM_ISSUER, env.AUTH_ORIGIN, bearer.business, env.RER_OWNER_CLAIM_INSTALLATION_ID, bearer.jti, bearer.exp)

const PRIVATE = { 'cache-control': 'no-store, no-transform', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow' }
const refusal = (status: number, words: string) => new Response(words + '\n', { status, headers: { ...PRIVATE, 'content-type': 'text/plain; charset=utf-8' } })
const over = () => refusal(401, 'This address does not work, or no longer does. Read the document again for a new one.')

export async function fileResponse(request: Request, env: Bindings): Promise<Response> {
  if (request.method !== 'GET') return refusal(405, 'Fetch the file with GET.')
  const sealed = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
  const opened = sealed && await unseal(env.SESSION_SECRET, PURPOSE, sealed)
  if (!opened) return over()
  const held: Held = JSON.parse(opened), now = Date.now() / 1000
  if (now >= held.until || !await stillAllowed(env, held, now)) return over()
  try {
    const file = await issuedFile(env.DB, env.PANTRY_DOCUMENTS, held.file, held.day)
    if (file.sha256 !== held.sha256) return refusal(409, 'What is left to pay changed since you read this document. Read it again.')
    return new Response(file.bytes, { headers: { ...PRIVATE, 'content-type': 'application/pdf', 'content-length': String(file.bytes.length), 'content-disposition': `attachment; filename="${file.fileName}"`, 'content-security-policy': "default-src 'none'; sandbox" } })
  } catch (error) {
    if (error instanceof Fault) return refusal(error.status, error.message)
    throw error
  }
}
