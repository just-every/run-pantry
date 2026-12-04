import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'
import type { Bindings } from '../auth.server'
import { workspaceCurrency } from '../money'
import declaration from '../first-run.json'
import { Fault, now, uid } from './core'
import { audit, guard, one, q, run } from './db'

export const firstRunContent = (declaration as { content?: FirstRunContent }).content

export function accountingPrefill() {
  if (!firstRunContent) return null
  const { name, currency } = firstRunContent
  const requestedCurrency = typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : null
  const supported = requestedCurrency !== null && workspaceCurrency(requestedCurrency)
  return {
    name: typeof name === 'string' ? name : undefined,
    currency: supported ? requestedCurrency : null,
    unsupportedCurrency: supported ? null : requestedCurrency,
  }
}

function billingEmail(content: FirstRunContent) {
  const email = content.billingEmail
  return typeof email === 'string' && email.length <= 254 && /^[\w.!+%\-]+@[a-z\d-]+(?:\.[a-z\d-]+)+$/i.test(email) ? email.toLowerCase() : ''
}

export async function publicBillingEmail(db: D1Database) {
  if (!firstRunContent) return ''
  const email = billingEmail(firstRunContent)
  // An owner can remove the public address by clearing or replacing reply-to.
  // A replacement is private until explicitly supplied as company contact.
  return email && await one(db, 'SELECT 1 FROM pt_sending WHERE id = 1 AND reply_to = ?', email) ? email : ''
}

export function companyTimeZone(content = firstRunContent) {
  if (typeof content?.timeZone === 'string') {
    return new Intl.DateTimeFormat('en-US', { timeZone: content.timeZone }).resolvedOptions().timeZone
  }
}

const eligible = "revision = 'initial' AND NOT EXISTS (SELECT 1 FROM pt_entity WHERE id = 1)"

export async function applyFirstRun({ DB: db }: Bindings, content: FirstRunContent) {
  const actor = { email: 'pantry:installer', kind: 'system' as const }
  const current = await one<{ eligible: number; reply_to: string; time_zone: string }>(
    db, `SELECT (${eligible}) AS eligible, reply_to, time_zone FROM pt_sending WHERE id = 1`,
  )
  if (!current) throw new Error('Pantry invoice sending settings are missing')
  if (!current.eligible) return

  const replyTo = current.reply_to || billingEmail(content)
  const timeZone = companyTimeZone(content) ?? current.time_zone
  if (replyTo === current.reply_to && timeZone === current.time_zone) return

  const revision = uid()
  try {
    await run(db, [
      guard(`EXISTS (SELECT 1 FROM pt_sending WHERE id = 1 AND ${eligible})`),
      q('UPDATE pt_sending SET time_zone = ?, reply_to = ?, revision = ?, updated_by = ?, updated_at = ? WHERE id = 1', timeZone, replyTo, revision, actor.email, now()),
      audit(actor, 'sending.first-run', 'sending', '1', {
        revision, before: { timeZone: current.time_zone, replyTo: current.reply_to }, after: { timeZone, replyTo },
      }),
    ])
  } catch (error) {
    // Another isolate or the owner may have saved settings or opened the books.
    if (!(error instanceof Fault) || error.message !== 'The books or your access changed while you worked; reload and try again' ||
      !await one(db, `SELECT 1 FROM pt_sending WHERE id = 1 AND NOT (${eligible})`)) throw error
  }
}
