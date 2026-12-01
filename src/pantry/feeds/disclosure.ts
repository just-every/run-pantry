import { authority, who } from '../access'
import type { Context } from '../context'
import { requireThat, sha256, uid } from '../core'
import { PLAID_DISCLOSURE } from '../data-services'
import { audit, q, run } from '../db'

const reviewMessage = 'Review and confirm the current Plaid connection disclosure before continuing.'

export const disclosureVersion = (environment: string) => sha256(JSON.stringify({ environment, ...PLAID_DISCLOSURE }))

export async function recordPlaidDisclosure(c: Context, submittedVersion: unknown, environment: string, purpose: 'connect' | 'relink' | 'statements') {
  const version = await disclosureVersion(environment)
  requireThat(submittedVersion === version, reviewMessage, 409)
  const id = uid()
  await run(c.db, [authority(c.actor, 'owner'),
    audit(who(c.actor), 'feed.disclosure-confirmed', 'connection-disclosure', id, {
      disclosureVersion: version, environment, purpose, disclosure: PLAID_DISCLOSURE,
    })])
  return { id, version, expiresAt: Date.now() + 30 * 60 * 1000 }
}

export async function allowPlaidCompletion(c: Context, confirmation: { id: string; version: string; expiresAt: number }, relinkItemId: string) {
  requireThat(c.actor.kind === 'person', reviewMessage, 409)
  await run(c.db, [authority(c.actor, 'owner'),
    q('DELETE FROM pt_plaid_link_confirmations WHERE expires_at <= ?', Date.now()),
    q('INSERT INTO pt_plaid_link_confirmations (id, owner_id, session_id, relink_item_id, disclosure_version, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      confirmation.id, c.actor.id, c.actor.session, relinkItemId, confirmation.version, confirmation.expiresAt)])
}

export async function consumePlaidConfirmation(c: Context, id: unknown, environment: string, relinkItemId = '') {
  requireThat(c.actor.kind === 'person' && typeof id === 'string' && id.length === 36, reviewMessage, 409)
  const version = await disclosureVersion(environment)
  // Claim before calling Plaid. A public token may be spent even when the response is lost.
  const [, consumed] = await run(c.db, [authority(c.actor, 'owner'),
    q('DELETE FROM pt_plaid_link_confirmations WHERE id = ? AND owner_id = ? AND session_id = ? AND relink_item_id = ? AND disclosure_version = ? AND expires_at > ?',
      id, c.actor.id, c.actor.session, relinkItemId, version, Date.now())])
  requireThat(consumed.meta.changes === 1, reviewMessage, 409)
  return id
}
