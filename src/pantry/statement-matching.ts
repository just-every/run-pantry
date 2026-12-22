// One statement against the money the books already hold. A line meets a recorded
// payment or payout only when its words name it, never by the amount alone. What
// is left is listed once, with the reason.
import { authority } from './access'
import type { Command } from './context'
import { requireThat, type Data } from './core'
import { all, one, run, type Sql } from './db'
import { matchCommands, matchPlan } from './matching'
import { namesMoney, recordedPaymentCandidates } from './recorded-payments'

type Offer = { kind: 'payment' | 'payout'; id: string; journalLineId: string; date: string; from: string; named: boolean; byReference: boolean; review?: boolean }
export type Pair = { bankLineId: string; journalLineId: string; date: string; amount: number; kind: Offer['kind']; id: string; from: string }

/** Lines one call matches. The rest follow with the same statement. */
export const MATCHED_PER_CALL = 30
const WAITING_LISTED = 100

/** Payouts recorded before their bank line arrived. The line must name the processor or the payout. */
async function payoutOffers(db: D1Database, lines: Data[]) {
  const rows = await all(db, `SELECT x.id AS line, p.id, p.arrival_date, l.id AS posting, (SELECT i.account_id FROM pt_stripe_clearing_items i WHERE i.payout_id = p.id LIMIT 1) AS account
    FROM pt_bank_lines x JOIN pt_bank_accounts b ON b.id = x.bank_account_id
    JOIN pt_stripe_payouts p ON p.amount_cents = x.amount_cents AND x.posted_date BETWEEN date(p.arrival_date, '-1 day') AND date(p.arrival_date, '+4 days')
    JOIN pt_journal_entries e ON e.id = p.entry_id AND e.status = 'posted' AND e.reversed_by_id IS NULL
    JOIN pt_journal_lines l ON l.entry_id = e.id AND l.account_id = b.account_id AND l.debit_cents - l.credit_cents = x.amount_cents
    WHERE x.id IN (SELECT value FROM json_each(?)) AND NOT EXISTS (SELECT 1 FROM pt_match_postings m WHERE m.journal_line_id = l.id AND m.active = 1) ORDER BY p.arrival_date, p.id`, JSON.stringify(lines.map(l => l.id)))
  return rows.map(r => {
    const line = lines.find(l => l.id === r.line)!, provider = r.account?.startsWith('payouts:') ? r.account.slice(8) : 'stripe'
    const words = `${line.description} ${line.payee ?? ''} ${line.reference}`, byReference = namesMoney(r.id, words)
    return { line: line.id as string, offer: { kind: 'payout', id: r.id, journalLineId: r.posting, date: r.arrival_date, from: provider, byReference, named: byReference || words.toLowerCase().includes(provider) } as Offer }
  })
}

/** The unmatched lines of a statement's days, those whose money the books hold, and every other line with what could be it. */
export async function statementMatches(db: D1Database, statementId: string) {
  const statement = await one(db, 'SELECT * FROM pt_statements WHERE id = ?', statementId)
  requireThat(statement, 'Statement not found', 404)
  const lines = await all(db, `SELECT * FROM pt_bank_lines l WHERE bank_account_id = ? AND posted_date BETWEEN ? AND ? AND removed_at IS NULL AND excluded_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM pt_match_bank_lines m WHERE m.bank_line_id = l.id AND m.active = 1) ORDER BY posted_date, id`, statement.bank_account_id, statement.start_date, statement.end_date)
  const payments = await recordedPaymentCandidates(db, lines), payouts = await payoutOffers(db, lines)
  const offers = new Map(lines.map(line => [line.id as string, [
    ...(payments[line.id] ?? []).map((p): Offer => ({ kind: 'payment', id: p.paymentId, journalLineId: p.journalLineId, date: p.payment_date, from: p.vendor, named: !!p.named, byReference: !!p.byReference, review: p.direction === 'paid' && p.method === 'card' })),
    ...payouts.filter(p => p.line === line.id).map(p => p.offer)]]))
  const used = new Set<string>(), pairs: Pair[] = [], left = (line: Data) => offers.get(line.id)!.filter(o => !used.has(o.journalLineId))
  // The clearest lines first, so a name alone never takes the payment another line gives the reference of.
  for (const clear of [(o: Offer, l: Data) => o.byReference && o.date === l.posted_date, (o: Offer) => o.byReference, (o: Offer, l: Data) => o.named && o.date === l.posted_date, (o: Offer) => o.named])
    for (const line of lines) {
      if (pairs.some(p => p.bankLineId === line.id)) continue
      const fits = left(line).filter(o => !o.review && clear(o, line)), [first] = fits
      // Equal transfers of one customer on one day are the same to the books, whichever line each takes.
      if (!first || fits.some(o => o.kind !== first.kind || o.from !== first.from || o.date !== first.date)) continue
      used.add(first.journalLineId)
      pairs.push({ bankLineId: line.id, journalLineId: first.journalLineId, date: line.posted_date, amount: line.amount_cents, kind: first.kind, id: first.id, from: first.from })
    }
  const waiting = lines.filter(line => !pairs.some(p => p.bankLineId === line.id)).map(line => ({ line, could: left(line) }))
  return { statement, pairs: pairs.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.bankLineId < b.bankLineId ? -1 : 1), waiting }
}

const why = (line: Data, could: Offer[]) => could.some(o => o.named) ? 'More than one recorded payment fits this line. Which one is it?'
  : could.length ? 'A payment of this amount is recorded, but the line does not name it. Is it the same money?'
  : line.amount_cents > 0 ? 'No recorded money names this line. What is it?' : 'The books hold no payment for this line. What was it for?'

/** Match the lines whose recorded money is clear, and say once what every other line waits for. */
const matchStatement = async (c: Parameters<Command['run']>[0], b: Data) => {
  const plans: Data[] = []
  for (const pair of b.pairs as Pair[]) plans.push(await matchPlan(c.db, c.actor, { bankLineIds: [pair.bankLineId], journalLineIds: [pair.journalLineId], create: [], note: 'Named on the statement line' }))
  if (plans.length) await run(c.db, [authority(c.actor, 'record'), ...plans.flatMap(p => p.statements as Sql[])])
  const rest = await statementMatches(c.db, b.statementId), any = (test: (w: typeof rest.waiting[number]) => boolean) => rest.waiting.some(test)
  const next = [
    ...(rest.pairs.length ? [`${rest.pairs.length} more lines are clear: call again with the same statementId and a new idempotency key.`] : []),
    ...(any(w => w.could.length > 0) ? ['For a line with candidates, ask the owner which one it is, then match it with bankLineIds and that journalLineId.'] : []),
    ...(any(w => !w.could.length && w.line.amount_cents > 0) ? ['Money in that nothing names: a customer paying a bill from a billing tool such as Nectar is recorded there, from this same file, and sent here. Then call this again. Never enter it here as well. Ask the owner about the rest.'] : []),
    ...(any(w => !w.could.length && w.line.amount_cents < 0) ? ['Money out that the books do not hold is a cost, a bill payment or a transfer: book it once as what it is. Ask the owner when the words do not say.'] : []),
    ...(rest.pairs.length || rest.waiting.length ? [] : ['Every line is matched. Check the difference with pantry.statement.inspect, then pantry.reconciliation.complete.'])]
  return { statementId: b.statementId, unit: 'minor',
    matched: (b.pairs as Pair[]).map((p, i) => ({ matchId: plans[i].id, bankLineId: p.bankLineId, date: p.date, amount: p.amount, [p.kind + 'Id']: p.id })), more: rest.pairs.length,
    waiting: rest.waiting.slice(0, WAITING_LISTED).map(({ line, could }) => ({ bankLineId: line.id, date: line.posted_date, amount: line.amount_cents, ...(b.words ? { bankSays: [line.description, line.reference].filter(Boolean).join(' · ') } : {}), why: why(line, could),
      ...(could.length ? { candidates: could.slice(0, 5).map(o => ({ [o.kind + 'Id']: o.id, journalLineId: o.journalLineId, date: o.date })) } : {}) })), waitingCount: rest.waiting.length, next: next.join(' ') }
}

const chosen = matchCommands['match.approve']
export const matchRecord: Command = { need: chosen.need, run: (c, b) => b.pairs ? matchStatement(c, b) : chosen.run(c, b) }
