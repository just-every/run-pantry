import type { Data } from '../core'
import { all } from '../db'
import { cardSalesNotice } from './card-sales'
import { statementEvidence } from './invoice-evidence'

// Who can clear each check, in the words of the screens and tools they use.
const clears: Record<string, [who: string, how: string]> = {
  bank: ['bookkeeper', 'Import the missing statement, or match each listed line and complete the reconciliation. Ask the owner about a line nothing explains, then record and match their answer. Never guess an account.'],
  drafts: ['person with the posting grant', 'Post or discard each draft in Books or Sales & bills. The owner approves a bill that company rules send to them.'],
  evidence: ['bookkeeper', 'Attach the document with pantry.bill.document, or record why there is none with pantry.bill.no_document. A person can do both in Sales & bills.'],
  'card-receipts': ['bookkeeper', 'Attach each receipt with pantry.journal.document. A person can do it in Close, where someone with the posting grant can also record why there is none.'],
  subledgers: ['accountant', 'Compare both aging reports with their control accounts and correct the difference.'],
  unapplied: ['bookkeeper', 'Apply each payment to its invoice or bill with pantry.credit.apply: creditId is the payment’s ID. Ask the owner when it is not clear which one was paid. A person can do it in Sales & bills under Payments.'],
  feeds: ['owner', 'Reconnect or sync the bank feed under Connections.'],
  'trial-balance': ['accountant', 'Find and correct the unbalanced posting.'],
  'routine-evidence': ['owner or accountant', 'Reopen each task marked with changed evidence in Close and review it again.'],
  'card-sales': ['owner', 'Approve where payouts land, the income account and the start date under Online payments. Propose them first with pantry.card_sales.propose. Pantry then books each sale once with its fee.'],
  'card-sales-twice': ['bookkeeper', 'Pantry booked each item from Stripe and somebody recorded it too. Compare them in bookedTwice of pantry.card_sales.inspect, then answer with pantry.card_sales.decide.'],
  'stripe-clearing': ['bookkeeper', 'Read each item’s reason with pantry.card_sales.inspect. Answer the ones with lookalikes with pantry.card_sales.decide. The owner reviews anything else under Online payments.'],
  proposals: ['owner or accountant', 'Decide each proposal in Agent work.'],
  questions: ['owner or the person asked', 'Answer each question in Questions from Pantry. about names the entry or bank line it asks about. One about a receipt settles once the document is kept with pantry.journal.document or, for a bill, pantry.bill.document.'],
}

/** Everything between an open month and its lock. Contacts and free text stay out. Dates and
 * amounts need the read grant of the record they come from; close:read alone names the record. */
export async function closeStops(db: D1Database, state: Data, granted: readonly string[]) {
  if (state.status === 'locked') return []
  const stops = []
  for (const check of state.checks.filter((c: Data) => !c.ok)) {
    const [who, how] = clears[check.key] ?? ['owner or accountant', 'Review this check in Close.']
    const items: Data[] = []
    for (const item of check.items ?? []) {
      if (check.key !== 'bank') {
        // A question has no words here, so name the record it is about.
        const asked = item.kind === 'question' ? state.questions.find((q: Data) => q.id === item.id) : null
        if (item.kind && item.id) items.push({ kind: item.kind, id: item.id, ...(asked ? { about: { kind: asked.subject_kind, id: asked.subject_id } } : {}),
          ...(item.kind === 'card-sale' && granted.includes('card-sales:read') ? { date: item.date, amount: item.amount_cents } : {}),
          ...(item.kind === 'journal' && granted.includes('journals:read') && Number.isSafeInteger(item.amount_cents) ? { date: item.date, amount: item.amount_cents } : {}) })
        continue
      }
      const statements = await all(db, `SELECT s.id FROM pt_statements s LEFT JOIN pt_reconciliations r ON r.statement_id=s.id
        WHERE s.bank_account_id=? AND r.id IS NULL AND s.start_date<=? ORDER BY s.end_date,s.id`, item.id, state.end)
      items.push({ kind: 'bank-account', id: item.id, reconciledThrough: item.through, statements: await Promise.all(statements.map(async s => {
        const { end_date, blockers, lines } = await statementEvidence(db, s.id, granted.filter(scope => scope === 'bank-lines:read'))
        return { id: s.id, end: end_date,
          blockers: granted.includes('statements:read') ? blockers : blockers.map(({ kind }: Data) => ({ kind })), unmatched: lines.filter((l: Data) => !l.match_id)
          .map(({ id, posted_date, amount_cents }: Data) => ({ id, date: posted_date, amount: amount_cents })) }
      })) })
    }
    stops.push({ check: check.key, title: check.title, items, who, how, ...(check.key === 'card-sales' ? await cardSalesNotice(db, granted.includes('card-sales:read'), { start: state.start, end: state.end }) : {}) })
  }
  const open = state.tasks.filter((t: Data) => t.status !== 'done')
  const judgment = open.filter((t: Data) => t.judgment_kind), ordinary = open.filter((t: Data) => !t.judgment_kind)
  const task = (t: Data) => ({ kind: 'close-task', id: t.id })
  if (!state.tasks.length) stops.push({ check: 'tasks', title: 'Review tasks added', items: [], who: 'bookkeeper', how: 'Add them with pantry.close.prepare.' })
  if (ordinary.length) stops.push({ check: 'tasks', title: 'Review tasks done', items: ordinary.map(task), who: 'bookkeeper', how: 'Check the evidence, then record each with pantry.close.task.' })
  if (judgment.length) stops.push({ check: 'judgments', title: 'Close judgments reviewed', items: judgment.map(task), who: 'owner or accountant', how: 'Review each in Close. A supported finding can be delegated.' })
  return stops
}

export const stopCount = (stops: Data[]) => stops.reduce((n, stop) => n + stop.items.reduce((m: number, item: Data) => m + 1
  + (item.statements ?? []).reduce((k: number, s: Data) => k + 1 + s.unmatched.length, 0), 0), 0)
