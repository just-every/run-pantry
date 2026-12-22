// Credit a customer or supplier already holds, set against what they owe or are
// owed. The same commands serve the page. No money moves and nothing posts.
import type { Command } from '../context'
import { cents, date, requireThat, type Data } from '../core'
import { all, one } from '../db'
import { customerCreditCommands } from '../customer-credits'
import { invoice } from '../invoices'
import { bill } from '../payables'
import { vendorCredit, vendorCreditCommands } from '../vendor-credits'
import { amount, day, id, schema, writeTool, type Dispatch } from './tools'

const applied = "coalesce((SELECT sum(a.amount_cents) FROM pt_allocations a WHERE a.source_kind = 'credit' AND a.source_id = v.id AND a.voided_by IS NULL), 0)"
/** Credits that came in with the move and still have something left. */
export const movedCredits = (db: D1Database) => all(db, `SELECT * FROM (
  SELECT v.id AS creditId, 'customer' AS kind, c.name AS party, v.number, v.issue_date AS date, v.total_cents - ${applied} AS remaining
    FROM pt_invoices v JOIN pt_contacts c ON c.id = v.customer_id WHERE v.kind = 'credit' AND v.opening = 1 AND v.status = 'issued'
  UNION ALL SELECT v.id, 'supplier', c.name, v.reference, v.credit_date, v.amount_cents - ${applied}
    FROM pt_vendor_credits v JOIN pt_contacts c ON c.id = v.vendor_id JOIN pt_journal_entries e ON e.id = v.journal_id WHERE e.source_kind = 'opening' AND e.reversed_by_id IS NULL)
  WHERE remaining > 0 ORDER BY kind, party, date, creditId`)

const apply: Command = { need: 'record', async run(c, b) {
  const command = b.kind === 'customer' ? customerCreditCommands['customer-credit.allocate'] : vendorCreditCommands['vendor-credit.allocate']
  const row = await command.run(c, { creditId: b.creditId, date: b.date, allocations: [{ targetId: b.targetId, amount: b.amount }] })
  return { id: b.creditId, appliedTo: b.targetId, applied: cents(b.amount, 'Amount'), remaining: row.remaining ?? row.unallocated_cents }
} }

export const creditTools = (dispatch: Dispatch) => [
  writeTool(dispatch, {
    name: 'credit.apply', scope: 'credits:apply', clause: 'PAN-06', title: 'Apply a held credit to an invoice or bill',
    description: 'Set credit a customer or supplier already holds against one of their open invoices or bills. Moved credits are listed in pantry.move_in.inspect and can be applied after sign-off. targetId is an invoice for a customer credit and a bill for a supplier credit. Moves no money. An application cannot be taken back.',
    input: schema({ kind: { enum: ['customer', 'supplier'] }, creditId: id, targetId: id, date: day, amount }),
    financial: true, command: apply, receipt: row => row,
    async repeats(db, b: Data) {
      const held = await one(db, `SELECT 1 FROM pt_allocations WHERE source_kind = 'credit' AND source_id = ? AND target_id = ? AND amount_cents = ? AND allocation_date = ? AND voided_by IS NULL`,
        b.creditId, b.targetId, cents(b.amount, 'Amount'), date(b.date, 'Application date'))
      requireThat(!held, 'The target already records this credit: same date and amount', 409)
    },
    async inspect(db, b) {
      const customer = b.kind === 'customer', credit = customer ? await invoice(db, b.creditId) : await vendorCredit(db, b.creditId)
      requireThat(!customer || credit.kind === 'credit', 'Customer credit not found', 404)
      const target = customer ? await invoice(db, b.targetId) : await bill(db, b.targetId)
      return { count: 1, value: cents(b.amount, 'Amount'), source: [credit.revision, credit.unallocated_cents, target.revision, target.open_cents],
        description: `Apply ${b.kind} credit ${credit.number ?? credit.reference} to ${customer ? 'invoice' : 'bill'} ${target.number ?? target.reference} on ${b.date}` }
    },
  }),
]
