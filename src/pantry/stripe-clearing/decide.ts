// A person, or an agent allowed to post, says whether an entry somebody typed
// records the same money as a Stripe item. The books then hold it once.
import type { Bindings } from '../../auth.server'
import { authority, who, type Actor } from '../access'
import { ledgerBankAuthority } from '../access-policy/banks'
import type { Command } from '../context'
import { requireThat, text, type Data } from '../core'
import { audit, changed, guard, one, q, run, type Sql } from '../db'
import { syncPayouts } from '../payouts'
import { stripeSettings } from '../stripe'
import { stripeCall, unseal } from '../stripe-api'
import { lookalikes, named } from './lookalikes'
import { postItem } from './posting'
import { isPayout } from './provider'
import { followBooked } from './recorded'
import { standFor } from './stand-for'

const mustLook = (found: Data[], id: string) =>
  requireThat(found.some(e => e.id === id), 'That entry does not look like this Stripe item; choose one Pantry named', 409)

const separateAudit =(actor: Actor, item: Data, entries: string[]) => audit(who(actor), 'stripe.item-separate', 'stripe-item', item.id, { separateFrom: entries })

async function bookSeparate(env: Bindings, db: D1Database, actor: Actor, s: Data, item: Data, entries: string[], undo: Sql[]) {
  const key = await unseal(env, s.key_sealed), bt = await stripeCall(key, 'GET', `/balance_transactions/${encodeURIComponent(item.id)}`, { expand: ['source'] })
  const ledger = async (id: string) => (await one(db, 'SELECT account_id FROM pt_bank_accounts WHERE id=?', id))!.account_id
  await postItem(db, s, bt, await ledger(s.bank_account_id), await ledger(s.payout_bank_account_id), [], [authority(actor, 'post'), ...undo, separateAudit(actor, item, entries)])
}

/** An answer can be changed once its own correction is reversed. The typed entry then stands alone again. */
async function changing(db: D1Database, item: Data): Promise<Sql[] | null> {
  const open = await one(db, `SELECT 1 FROM pt_stripe_clearing_items i LEFT JOIN pt_journal_entries f ON f.id=i.fee_entry_id WHERE i.id=? AND i.status='adopted'
    AND (i.fee_entry_id IS NULL OR f.reversed_by_id IS NOT NULL) AND EXISTS (SELECT 1 FROM pt_audit a WHERE a.action='stripe.item-same' AND a.subject_kind='stripe-item' AND a.subject_id=i.id AND json_extract(a.detail,'$.entryId')=i.entry_id)`, item.id)
  return open ? [q("UPDATE pt_stripe_clearing_items SET entry_id=NULL, fee_entry_id=NULL, status='held' WHERE id=? AND entry_id=?", item.id, item.entry_id), changed()] : null
}

/** `sameAs` names the entry that already records this item; `separateFrom` names every lookalike that does not.
 * Only `sameAs` can be answered before booking is on: the typed entry already names its income account. */
const decide: Command = { need: 'post', async run(c, b) {
  const s = await stripeSettings(c.db)
  requireThat(s, 'Connect Stripe first', 409)
  requireThat(s.payout_bank_account_id || b.sameAs, 'Choose where Stripe payouts land first', 409)
  const item = await one(c.db, 'SELECT * FROM pt_stripe_clearing_items WHERE id=? AND account_id=?', text(b.itemId, 'Stripe item'), s.account_id)
  requireThat(item, 'Stripe item not found', 404)
  const others: string[] = Array.isArray(b.separateFrom) ? b.separateFrom.map((id: unknown) => text(id, 'Entry')) : []
  requireThat(!!b.sameAs !== !!others.length, 'Give either sameAs or separateFrom')
  requireThat(item.currency === 'usd' && item.event_date && item.event_date >= (s.payouts_from ?? ''), 'Stripe item is outside what Pantry books; read its reason first', 409)
  const found = await lookalikes(c.db, s, item), booked = item.entry_id && !others.includes(item.entry_id)
  if (b.sameAs) {
    const entryId = text(b.sameAs, 'Entry'), undo = item.entry_id ? await changing(c.db, item) : []
    // Pantry's entry for a payout is matched to the bank, so there the typed entry gives way.
    requireThat(undo || item.status === 'posted' && !isPayout({ type: item.type }) && found.length, 'Stripe item is already booked', 409)
    mustLook(found, entryId)
    await standFor(c.db, s, item, entryId, { by: c.actor, feeIsSeparate: b.feeIsSeparate === true, undo: undo ?? [],
      allow: async accounts => [authority(c.actor, 'post'), ...await ledgerBankAuthority(c.db, c.actor, accounts, 'post')] })
  } else {
    requireThat(!booked || found.length, 'Stripe item is already booked', 409)
    const unanswered = found.filter(e => !others.includes(e.id))
    requireThat(!unanswered.length, `Another entry looks the same: ${named(unanswered)}. Say what it is too`, 409)
    if (booked) {
      for (const id of others) mustLook(found, id)
      await run(c.db, [authority(c.actor, 'post'), guard('EXISTS (SELECT 1 FROM pt_stripe_clearing_items WHERE id=? AND entry_id=?)', item.id, item.entry_id), separateAudit(c.actor, item, others)])
    } else {
      const undo = item.entry_id ? await changing(c.db, item) : []
      requireThat(undo, 'Stripe item is already booked', 409)
      await bookSeparate(c.env, c.db, c.actor, s, { ...item, entry_id: null }, others, undo)
    }
  }
  await followBooked(c.db)
  // An entry that is spoken for no longer holds the other sales it resembled, and refunds follow their sale.
  const sync = await syncPayouts(c.env, c.db)
  const now = (await one(c.db, 'SELECT status, entry_id, fee_entry_id FROM pt_stripe_clearing_items WHERE id=?', item.id))!
  return { id: item.id, status: now.status, entryId: now.entry_id, correctionId: now.fee_entry_id, sync }
} }

export const cardSaleCommands: Record<string, Command> = { 'stripe.item-decide': decide }
