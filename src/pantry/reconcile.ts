// Statement reconciliation: deterministic balance proof, never a confidence score.
// A statement reconciles when its opening follows the last reconciled closing
// (or, when it starts inside days already reconciled, the balance on its first day),
// its lines add up to its balances, every line is matched, and the ledger's
// bank balance less items not yet on a statement equals the closing balance.
import { authority, who, type Actor } from './access'
import { addDays, now, requireThat, sha256, text, uid, moneyText, type Data } from './core'
import { all, audit, guard, one, q, run, assertOpen, type Sql } from './db'
import { bankDay } from './cutover/opening-bank'
import type { Command } from './context'
import { reconciliationHistory, reconciliationUndoPreview, reconciliationUndoCommands } from './reconciliation-undo'

export function reconciliationRecord(db: D1Database, id: string, key: 'id' | 'statement_id' = 'id') {
  return one(db, `SELECT * FROM pt_reconciliations WHERE ${key} = ?`, id)
}

/** A match can cover multiple statements, so use the completed proof for the specific line. */
export function reconciliationForBankLine(db: D1Database, bankId: string, day: string, lineId: string, matchId: string) {
  return one<{ id: string }>(db, `
    SELECT r.id FROM pt_reconciliations r JOIN pt_statements s ON s.id = r.statement_id
    WHERE r.bank_account_id = ? AND ? BETWEEN s.start_date AND r.end_date
      AND EXISTS (
        SELECT 1 FROM json_each(r.proof, '$.lines') AS line
        WHERE json_extract(line.value, '$.id') = ? AND json_extract(line.value, '$.match') = ?
      )
    ORDER BY r.end_date DESC, r.id LIMIT 1`, bankId, day, lineId, matchId)
}

export async function reconciliationState(db: D1Database, statementId: string): Promise<Data> {
  const statement = await one(db, 'SELECT * FROM pt_statements WHERE id = ?', statementId)
  requireThat(statement, 'Statement not found', 404)
  const bank = (await one(db, 'SELECT * FROM pt_bank_accounts WHERE id = ?', statement.bank_account_id))!
  const feedBalances = await all(db, 'SELECT id, name, balance_cents, balance_as_of, balance_observed_at, kind FROM pt_feed_accounts WHERE bank_account_id = ? AND balance_cents IS NOT NULL', bank.id)
  const done = await reconciliationRecord(db, statement.id, 'statement_id')
  const previous = await one(db, 'SELECT * FROM pt_reconciliations WHERE bank_account_id = ? AND end_date < ? ORDER BY end_date DESC LIMIT 1', bank.id, statement.end_date)
  const blockers: { kind: string; message: string; amount?: number; ids?: string[] }[] = []

  for (const f of feedBalances) {
    const signed = f.kind.startsWith('credit') || f.kind === 'loan line of credit' ? -f.balance_cents : f.balance_cents
    if (f.balance_as_of?.slice(0, 10) === statement.end_date && signed !== statement.closing_cents) blockers.push({ kind: `feed-balance-${f.id}`, amount: signed - statement.closing_cents, message: `Bank balance ${moneyText(signed)} as of ${f.balance_as_of} disagrees with the statement closing ${moneyText(statement.closing_cents)}` })
  }

  const earlier = await one(db, 'SELECT s.end_date FROM pt_statements s LEFT JOIN pt_reconciliations r ON r.statement_id = s.id WHERE s.bank_account_id = ? AND s.end_date < ? AND s.end_date > ? AND r.id IS NULL ORDER BY s.end_date LIMIT 1', bank.id, statement.end_date, previous?.end_date ?? bank.opening_date)
  if (earlier) blockers.push({ kind: 'order', message: `Reconcile the statement ending ${earlier.end_date} first` })
  const lines = await all(db, `SELECT l.*, m.match_id, mt.automatic, mt.payment_id, mt.note AS match_note FROM pt_bank_lines l LEFT JOIN pt_match_bank_lines m ON m.bank_line_id = l.id AND m.active = 1 LEFT JOIN pt_matches mt ON mt.id = m.match_id
    WHERE l.bank_account_id = ? AND l.posted_date BETWEEN ? AND ? AND (l.removed_at IS NULL OR m.match_id IS NOT NULL)
      -- Left out as a duplicate, a line never moved the account. The balances still show a real one that is missing.
      AND NOT (l.excluded_at IS NOT NULL AND l.excluded_kind = 'duplicate') ORDER BY l.posted_date, l.description, l.id`, bank.id, statement.start_date, statement.end_date)
  // A bank's download can start on the 1st again. The lines it shares with the last reconciled statement lead back to its own opening.
  const shared = previous && statement.start_date <= previous.end_date
  const expectedOpening = !previous ? bank.opening_cents : previous.closing_cents - (shared ? lines.filter(l => !l.removed_at && l.posted_date <= previous.end_date).reduce((s, l) => s + l.amount_cents, 0) : 0)
  if (statement.opening_cents !== expectedOpening) blockers.push({ kind: 'opening', amount: statement.opening_cents - expectedOpening, message: `Statement opening ${moneyText(statement.opening_cents)} differs from the ${!previous ? 'opening statement balance' : shared ? `balance the last reconciled statement gives before ${statement.start_date},` : 'last reconciled closing'} ${moneyText(expectedOpening)}` })
  const lineTotal = lines.reduce((s, l) => s + l.amount_cents, 0)
  if (lineTotal !== statement.closing_cents - statement.opening_cents) blockers.push({ kind: 'statement', amount: statement.closing_cents - statement.opening_cents - lineTotal, message: `Statement lines total ${moneyText(lineTotal)} but the balances move by ${moneyText(statement.closing_cents - statement.opening_cents)}: a line is missing or the balances were entered wrongly` })
  const gone = lines.filter(l => l.removed_at)
  if (gone.length) blockers.push({ kind: 'removed', ids: gone.map(l => l.id), message: `${gone.length} line${gone.length === 1 ? ' was' : 's were'} removed by the bank after being matched; undo ${gone.length === 1 ? 'its match' : 'their matches'}` })
  const unmatched = lines.filter(l => !l.match_id)
  if (unmatched.length) blockers.push({ kind: 'unmatched', amount: unmatched.reduce((s, l) => s + l.amount_cents, 0), ids: unmatched.map(l => l.id), message: `${unmatched.length} statement line${unmatched.length === 1 ? '' : 's'} not matched to the books` })

  const balanceAt = async (day: string) => Number((await one(db, "SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0) AS n FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id WHERE e.status = 'posted' AND l.account_id = ? AND " + bankDay + ' <= ?', bank.account_id, day))?.n ?? 0)
  const first = await one(db, 'SELECT MIN(start_date) AS start FROM pt_statements WHERE bank_account_id = ?', bank.id)
  const openingAsOf = bank.opening_date < first!.start ? bank.opening_date : addDays(first!.start, -1)
  if (bank.opening_date > openingAsOf) blockers.push({ kind: 'opening-date', message: `Correct the opening statement date to ${openingAsOf}, the day before the first statement starts. Its opening balance excludes first-day activity.` })
  const baseline = await balanceAt(openingAsOf)
  if (baseline !== bank.opening_cents) blockers.push({ kind: 'baseline', amount: baseline - bank.opening_cents, message: `The books show ${moneyText(baseline)} in ${bank.name} as of ${openingAsOf}, but its opening statement balance is ${moneyText(bank.opening_cents)}; post the opening balance or correct it` })
  const book = await balanceAt(statement.end_date)
  // Book postings after the bank's opening that no statement line up to this end date has cleared.
  const outstanding = await all(db, `SELECT l.id, l.debit_cents - l.credit_cents AS amount, ${bankDay} AS entry_date, CASE WHEN e.source_kind = 'opening' THEN COALESCE(NULLIF(l.memo, ''), e.memo) ELSE e.memo END AS memo, e.number FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id
    WHERE e.status = 'posted' AND l.account_id = ? AND ${bankDay} > ? AND ${bankDay} <= ?
    AND NOT EXISTS (SELECT 1 FROM pt_match_postings mp JOIN pt_match_bank_lines mb ON mb.match_id = mp.match_id AND mb.active = 1 JOIN pt_bank_lines bl ON bl.id = mb.bank_line_id
      WHERE mp.journal_line_id = l.id AND mp.active = 1 AND bl.posted_date <= ?)
    ORDER BY 3, e.number, l.id`, bank.account_id, openingAsOf, statement.end_date, statement.end_date)
  const outstandingTotal = outstanding.reduce((s, o) => s + Number(o.amount), 0)
  const cleared = book - outstandingTotal
  const difference = statement.closing_cents - cleared
  if (difference !== 0 && !blockers.some(b => b.kind === 'unmatched' || b.kind === 'baseline')) blockers.push({ kind: 'difference', amount: difference, message: `Cleared books ${moneyText(cleared)} differ from the statement closing ${moneyText(statement.closing_cents)} by ${moneyText(difference)}` })
  const postings = await all(db, `SELECT l.id, l.debit_cents - l.credit_cents AS amount, ${bankDay} AS entry_date, CASE WHEN e.source_kind = 'opening' THEN COALESCE(NULLIF(l.memo, ''), e.memo) ELSE e.memo END AS memo, e.number, mp.match_id FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id
    LEFT JOIN pt_match_postings mp ON mp.journal_line_id = l.id AND mp.active = 1
    WHERE e.status = 'posted' AND l.account_id = ? AND ${bankDay} > ? AND ${bankDay} <= ? AND (e.reversed_by_id IS NULL OR mp.match_id IS NOT NULL) ORDER BY 3, e.number, l.id`, bank.account_id, openingAsOf, statement.end_date)
  return { undo: await reconciliationUndoPreview(db, statementId), history: await reconciliationHistory(db, statementId), feedBalances, statement, bank, openingAsOf, completed: done, opening: statement.opening_cents, closing: statement.closing_cents, book, outstanding, outstandingTotal, cleared, difference, lines, postings, blockers, ready: !done && blockers.length === 0 }
}

/** The batch that records a ready statement's reconciliation with its proof. */
export async function completion(db: D1Database, actor: Actor, statementId: string): Promise<{ state: Data; statements: Sql[] }> {
  const state = await reconciliationState(db, statementId)
  requireThat(!state.completed, 'Already reconciled', 409)
  requireThat(state.ready, state.blockers.map((x: Data) => x.message).join('; ') || 'Not ready', 409)
  await assertOpen(db, state.statement.end_date)
  const id = uid(), matchIds = [...new Set(state.lines.map((l: Data) => l.match_id))]
  const proof = { opening: state.opening, closing: state.closing, book: state.book, outstanding: state.outstanding, cleared: state.cleared, lines: state.lines.map((l: Data) => ({ id: l.id, date: l.posted_date, amount: l.amount_cents, match: l.match_id })) }
  return { state, statements: [
    guard('EXISTS (SELECT 1 FROM pt_bank_accounts WHERE id = ? AND revision = ?)', state.bank.id, state.bank.revision),
    // The proof must still hold at commit: no match changed, lock or posting arrived.
    guard("NOT EXISTS (SELECT 1 FROM pt_periods WHERE status = 'locked' AND start_date <= ? AND end_date >= ?)", state.statement.end_date, state.statement.start_date),
    guard(`(SELECT COUNT(*) FROM pt_match_bank_lines mb JOIN pt_bank_lines l ON l.id = mb.bank_line_id WHERE mb.active = 1 AND l.bank_account_id = ? AND l.posted_date BETWEEN ? AND ?) = ?`, state.bank.id, state.statement.start_date, state.statement.end_date, state.lines.length),
    guard("(SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0) FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id WHERE e.status = 'posted' AND l.account_id = ? AND " + bankDay + ' <= ?) = ?', state.bank.account_id, state.statement.end_date, state.book),
    guard(`NOT EXISTS (SELECT 1 FROM pt_feed_accounts WHERE bank_account_id = ? AND substr(balance_as_of, 1, 10) = ? AND balance_cents IS NOT NULL AND (CASE WHEN kind LIKE 'credit%' OR kind = 'loan line of credit' THEN -balance_cents ELSE balance_cents END) <> ?)`, state.bank.id, state.statement.end_date, state.closing),
    q('INSERT INTO pt_reconciliations (id, bank_account_id, statement_id, end_date, opening_cents, closing_cents, book_cents, outstanding_cents, proof, completed_by, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, state.bank.id, state.statement.id, state.statement.end_date, state.opening, state.closing, state.book, state.outstandingTotal, JSON.stringify(proof), actor.email, now()),
    // A line an earlier reconciliation already proved stays frozen by that one, also when this one is undone.
    ...matchIds.map(m => q('UPDATE pt_matches SET reconciliation_id = ? WHERE id = ? AND reconciliation_id IS NULL', id, m)),
    audit(who(actor), 'reconciliation.complete', 'statement', state.statement.id, { closing: state.closing, outstanding: state.outstandingTotal })] }
}

const complete: Command = { need: 'record', async run(c, b) {
  const { state, statements } = await completion(c.db, c.actor, text(b.statementId, 'Statement'))
  await run(c.db, [authority(c.actor, 'record'), ...statements])
  return reconciliationState(c.db, state.statement.id)
} }

export const reconcileCommands: Record<string, Command> = { 'reconciliation.complete': complete, ...reconciliationUndoCommands }

/** A reconciliation proposal binds the exact statement and matched proof shown. */
export async function reconciliationFingerprint(state: Data) {
  return sha256(JSON.stringify([state.statement, state.opening, state.closing, state.book, state.outstanding,
    state.lines.map((l: Data) => [l.id, l.amount_cents, l.match_id, l.removed_at]), state.feedBalances]))
}
