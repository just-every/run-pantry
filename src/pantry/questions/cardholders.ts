import { runtimeBindings, type Bindings } from '../../auth.server'
import { authority, who } from '../access'
import type { Command } from '../context'
import { now, optionalText, requireThat, text, uid } from '../core'
import { all, audit, guard, one, q, run } from '../db'
import { cardholderCharge } from '../receipts/attachments'
import { seal, unseal } from '../seal'
import { attachQuestionReceipt, type Answer } from './answer'
import { OPEN, question, type Question } from './store'

const PURPOSE = 'cardholder-receipt-request'
const encoder = new TextEncoder()
const decoder = new TextDecoder()
export const receiptFileType = /^(application\/pdf|image\/(png|jpeg|webp|gif))$/
export const receiptFileLimit = 1_500_000
export type CardholderCharge = { id: string; email: string; assignment_revision: string; card_name: string; number_last4: string; amount_cents: number }

export function isCardholderReceipt(bytes: Uint8Array, mediaType: string) {
  if (bytes.length === 0 || bytes.length > receiptFileLimit) return false
  switch (mediaType) {
    case 'application/pdf': return decoder.decode(bytes.subarray(0, 5)) === '%PDF-'
    case 'image/jpeg': return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    case 'image/png': return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, i) => bytes[i] === byte)
    case 'image/gif': return /^GIF8[79]a$/.test(decoder.decode(bytes.subarray(0, 6)))
    case 'image/webp': return decoder.decode(bytes.subarray(0, 4)) === 'RIFF' && decoder.decode(bytes.subarray(8, 12)) === 'WEBP'
    default: return false
  }
}

export async function cardholderAssignments(db: D1Database) {
  return all(db, `SELECT b.id, b.name, b.number_last4, h.email, h.consented_by, h.consented_at, h.revision, h.active
    FROM pt_bank_accounts b JOIN pt_accounts a ON a.id = b.account_id
    LEFT JOIN pt_receipt_cardholders h ON h.bank_account_id = b.id
    WHERE a.type = 'liability' AND a.subtype = 'bank' ORDER BY b.name, b.id`)
}

export const saveCardholder: Command = { need: 'owner', async run(c, b) {
  const id = text(b.cardId, 'Card')
  const card = await one(c.db, `SELECT b.id, h.email, h.revision, h.active FROM pt_bank_accounts b JOIN pt_accounts a ON a.id = b.account_id
    LEFT JOIN pt_receipt_cardholders h ON h.bank_account_id = b.id
    WHERE b.id = ? AND a.type = 'liability' AND a.subtype = 'bank'`, id)
  requireThat(card, 'Card account not found', 404)
  const email = optionalText(b.email, 'Cardholder email', 254).toLowerCase()
  if (email) {
    requireThat(/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(email), 'Enter a valid cardholder email')
    requireThat(b.consent === true, 'Confirm the cardholder agreed to receipt requests by email')
  }
  const revision = b.revision || null
  requireThat(card.revision === revision, 'The cardholder assignment changed; reload', 409)
  if ((card.email ?? '') === email && (!email || card.active)) return { cards: await cardholderAssignments(c.db) }
  await run(c.db, [
    authority(c.actor, 'owner'),
    guard('(SELECT revision FROM pt_receipt_cardholders WHERE bank_account_id = ?) IS ?', id, revision),
    email ? q(`INSERT INTO pt_receipt_cardholders (bank_account_id, email, consented_by, consented_at, revision, active)
      VALUES (?, ?, ?, ?, ?, 1) ON CONFLICT(bank_account_id) DO UPDATE SET email = excluded.email,
      consented_by = excluded.consented_by, consented_at = excluded.consented_at, revision = excluded.revision, active = 1`,
    id, email, c.actor.email, now(), uid()) : q('DELETE FROM pt_receipt_cardholders WHERE bank_account_id = ?', id),
    audit(who(c.actor), email ? 'receipt.cardholder-assigned' : 'receipt.cardholder-removed', 'bank-account', id, { email }),
  ])
  return { cards: await cardholderAssignments(c.db) }
} }

export async function currentCardholder(db: D1Database, qn: Question) {
  if (qn.kind !== 'missing-receipt' || qn.subject_kind !== 'journal') return null
  return one<CardholderCharge>(db, `SELECT * FROM (${cardholderCharge}) WHERE id = ?`, qn.subject_id)
}

export const cardholderStillAssigned = `EXISTS (SELECT 1 FROM (${cardholderCharge}) WHERE id = ? AND assignment_revision = ? AND email = ?)`

export async function cardholderReplyKey(env: Bindings, qn: Question, revision: string) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const scope = JSON.stringify([PURPOSE, runtimeBindings(env).AUTH_ORIGIN, qn.id, revision])
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(scope)))
  return Array.from(signature.slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function cardholderUploadLink(env: Bindings, qn: Question, revision: string) {
  const origin = runtimeBindings(env).AUTH_ORIGIN, expires = Date.now() + 30 * 86_400_000
  const token = await seal(env.SESSION_SECRET, `${PURPOSE}:${origin}`, JSON.stringify([qn.id, revision, expires]))
  return `${origin}/receipt-request/${encodeURIComponent(token)}`
}

export async function cardholderUploadRequest(env: Bindings, token: string) {
  const opened = token.length <= 400 && await unseal(env.SESSION_SECRET, `${PURPOSE}:${runtimeBindings(env).AUTH_ORIGIN}`, token)
  requireThat(opened, 'Receipt request not found', 404)
  const [id, revision, expires] = JSON.parse(opened) as [string, string, number]
  requireThat(Date.now() <= expires, 'This receipt link has expired', 410)
  const qn = await question(env.DB, id), card = await currentCardholder(env.DB, qn)
  requireThat(OPEN.includes(qn.status) && card?.assignment_revision === revision && qn.receipt_card_revision === revision,
    'This receipt request is closed', 410)
  return { qn, card }
}

export async function attachCardholderReceipt(db: D1Database, qn: Question, card: CardholderCharge, file: NonNullable<Answer['document']>, via: 'email' | 'app') {
  return attachQuestionReceipt(db, qn, file, '', { audit: { email: card.email, kind: 'person' }, via },
    guard(cardholderStillAssigned, qn.subject_id, card.assignment_revision, card.email))
}
