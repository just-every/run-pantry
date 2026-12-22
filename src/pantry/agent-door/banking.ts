import { bankCommands } from '../bank'
import { cents, requireThat, type Data } from '../core'
import { all, one } from '../db'
import { matchCommands } from '../matching'
import { reconcileCommands, reconciliationFingerprint, reconciliationState } from '../reconcile'
import { reconciliationUndoPreview } from '../reconciliation-undo'
import { parseCsvStatement, parseOfxStatement } from '../statement-files'
import { importedCosts } from './costs'
import { amount, balance, day, id, reason, schema, writeTool, type Dispatch } from './tools'

const ids = { type: 'array', items: id, uniqueItems: true }
const gross = (rows: Data[]) => rows.reduce((sum, r) => sum + Math.abs(r.amount_cents), 0)

export function bankingTools(dispatch: Dispatch) {
  return [
    writeTool(dispatch, {
      name: 'statement.import', scope: 'statements:import', clause: 'PAN-07', title: 'Import statement evidence',
      description: 'Import CSV or OFX with the stated balances, dates and bank last four. Does not match or file. Identical content on this account returns the existing statement, and a line an earlier statement brought in is not added again. moneyOutNotInBooks appears when payments in these dates are not in the books: read them with pantry.costs.inspect and book them with pantry.costs.record.',
      input: schema({ bankAccountId: id, fileName: id, content: { type: 'string', minLength: 1, maxLength: 1_400_000, description: 'The file’s text, up to 1.4 MB. Import a longer one as consecutive statements, each with its own dates and balances' }, start: day, end: day,
        opening: balance, closing: balance, confirmLast4: { type: 'string', pattern: '^[0-9]{4}$' } }),
      statement: true, command: { ...bankCommands['statement.import'], async run(c, b) {
        const imported = await bankCommands['statement.import'].run(c, b)
        return { ...imported, left: await importedCosts(c.db, b.start, b.end) }
      } },
      receipt: r => ({ id: r.statement.id, duplicate: r.duplicate, added: r.added, ...r.left }),
      async inspect(db, b) {
        const file = /\.(ofx|qfx|qbo)$/i.test(b.fileName) || /<OFX>/i.test(b.content) ? parseOfxStatement(b.content) : parseCsvStatement(b.content)
        const bank = await one(db, 'SELECT revision, number_last4 FROM pt_bank_accounts WHERE id=?', b.bankAccountId)
        requireThat(bank && bank.number_last4 === b.confirmLast4, 'Bank mismatch', 409)
        return { count: file.lines.length, source: bank.revision,
          description: 'Import ' + b.fileName + ' · ' + file.lines.length + ' lines for …' + b.confirmLast4 + ' · ' + b.start + ' to ' + b.end + ' · ' + b.opening + ' to ' + b.closing }
      },
    }),
    writeTool(dispatch, {
      name: 'statement.correct', scope: 'statements:correct', clause: 'PAN-07', title: 'Correct statement balances',
      description: 'Correct the opening and closing on an unreconciled statement. Retains the lines, prior balances and reason.',
      input: schema({ id, opening: balance, closing: balance, reason }), financial: true, command: bankCommands['statement.correct-balances'],
      async inspect(db, b) {
        const source = await one(db, 'SELECT * FROM pt_statements WHERE id=?', b.id)
        requireThat(source, 'Missing statement', 404)
        const parse = (value: string) => cents(value, 'Balance', { signed: true, zero: true })
        return { count: 1, source, value: Math.abs(parse(b.opening) - source.opening_cents) + Math.abs(parse(b.closing) - source.closing_cents),
          description: 'Correct ' + b.id + ' to ' + b.opening + ' / ' + b.closing + ' · ' + b.reason }
      },
    }),
    writeTool(dispatch, {
      name: 'match.record', scope: 'matches:record', clause: 'PAN-08', title: 'Match bank lines to posted entries',
      description: 'Link bank lines and journal line IDs from statement evidence. Add only missing fees or income with decimal amounts and ledger account IDs. Totals must agree.',
      input: schema({ bankLineIds: { ...ids, minItems: 1 }, journalLineIds: ids,
        create: { type: 'array', items: schema({ type: { enum: ['fee', 'income'] }, accountId: id, amount, memo: reason }, ['type', 'accountId', 'amount']) },
      }, ['bankLineIds', 'journalLineIds']),
      financial: true, command: matchCommands['match.approve'],
      async inspect(db, b) {
        const lines = await all(db, 'SELECT * FROM pt_bank_lines WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id', JSON.stringify(b.bankLineIds))
        const postings = await all(db, `SELECT id, debit_cents-credit_cents AS amount_cents FROM pt_journal_lines
          WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`, JSON.stringify(b.journalLineIds))
        requireThat(lines.length === b.bankLineIds.length && postings.length === b.journalLineIds.length, 'Missing match evidence', 404)
        let value = gross(postings)
        for (const item of b.create ?? []) {
          const account = await one(db, 'SELECT type FROM pt_accounts WHERE id=? AND active=1', item.accountId)
          requireThat(account?.type === (item.type === 'fee' ? 'expense' : 'income'), 'Wrong account type')
          value += cents(item.amount, 'New item')
        }
        return { count: lines.length + postings.length + (b.create?.length ?? 0), value: Math.max(gross(lines), value),
          source: [lines, postings], description: 'Match ' + JSON.stringify(b) }
      },
    }),
    writeTool(dispatch, {
      name: 'match.undo', scope: 'matches:undo', clause: 'PAN-08', title: 'Undo a bank match',
      description: 'Unlink an unreconciled match in an open period. This reverses entries created by that match. Reversing an automatic receipt also requires receipts:reverse.',
      input: schema({ id, reason }), financial: true, command: matchCommands['match.undo'],
      async inspect(db, b, { scopes }) {
        const rows = await all(db, `SELECT m.revision, m.payment_id, x.payment_id AS created_payment, p.journal_line_id, j.debit_cents-j.credit_cents AS amount_cents,
          x.entry_id AS created FROM pt_matches m JOIN pt_match_postings p ON p.match_id=m.id AND p.active=1
          JOIN pt_journal_lines j ON j.id=p.journal_line_id LEFT JOIN pt_match_created_entries x ON x.entry_id=j.entry_id AND x.match_id=m.id
          WHERE m.id=? ORDER BY j.id`, b.id)
        requireThat(rows.length, 'Missing match', 404)
        requireThat(!rows.some(r => r.payment_id || r.created_payment) || scopes.includes('receipts:reverse'),
          'Undoing a recorded receipt requires a separate grant', 403)
        const lines = await all(db, `SELECT l.id,l.amount_cents FROM pt_bank_lines l
          JOIN pt_match_bank_lines m ON m.bank_line_id=l.id WHERE m.match_id=? AND m.active=1 ORDER BY l.id`, b.id)
        return { count: rows.length + lines.length, value: Math.max(gross(lines), gross(rows)), source: [lines, rows],
          description: 'Undo ' + b.id + ' and reverse its created entries ' + rows.filter(r => r.created).map(r => r.created).join(', ') + ' · ' + b.reason }
      },
    }),
    writeTool(dispatch, {
      name: 'reconciliation.complete', scope: 'reconciliations:complete', clause: 'PAN-09', title: 'Complete a balanced statement',
      description: 'Recalculate the matched proof. Any unresolved difference prevents completion.',
      input: schema({ statementId: id }), financial: true, command: reconcileCommands['reconciliation.complete'],
      receipt: r => ({ id: r.completed.id }),
      async inspect(db, b) {
        const state = await reconciliationState(db, b.statementId)
        return { count: 1, value: Math.max(Math.abs(state.closing), gross(state.lines)), source: await reconciliationFingerprint(state),
          description: 'Reconcile ' + b.statementId + ' through ' + state.statement.end_date + ' · closing cents ' + state.closing + ' · difference ' + state.difference }
      },
    }),
    writeTool(dispatch, {
      name: 'reconciliation.undo', scope: 'reconciliations:undo', clause: 'BANK-007', title: 'Undo reconciliations newest first',
      description: 'Supply the complete newest-first reconciliationIds list and a correction reason. Retains the proofs and refuses locked months.',
      input: schema({ statementId: id, reconciliationIds: { ...ids, minItems: 1 }, reason }), financial: true, command: reconcileCommands['reconciliation.undo'],
      async inspect(db, b) {
        const preview = await reconciliationUndoPreview(db, b.statementId)
        requireThat(preview, 'Missing reconciliation', 404)
        const source = preview.reconciliations
        return { count: source.length, value: source.reduce((n, r) => {
          const activity = JSON.parse(r.proof).lines.reduce((total: number, line: Data) => total + Math.abs(line.amount), 0)
          return n + Math.max(activity, Math.abs(r.closing_cents))
        }, 0),
          source, description: 'Undo through ' + b.statementId + ' · ' + b.reconciliationIds.join(', ') + ' · ' + b.reason }
      },
    }),
  ]
}
