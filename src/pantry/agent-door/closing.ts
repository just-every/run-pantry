import { bankStanding } from '../bank-standing'
import { closeCommands, closeState, packetFindings, recordRoutine, routinePlan } from '../close'
import { notRevalued } from '../currency/month-end'
import { requireThat, type Data } from '../core'
import { all, one } from '../db'
import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { closeStops, stopCount } from './close-stops'
import { notCoveredNotice } from './costs'
import { entryLines } from './owner-words'
import { missingGrants, reads, type Grant } from './read-grants'
import { id, month, readTool, reason, schema, writeTool, type Dispatch } from './tools'

const routineNeeds: Grant[] = [{ scope: 'close:read', for: 'the month’s checks and tasks' }, { scope: 'close:task', for: 'recording a checklist task' }, reads.journal]
const routineScopes = (granted: readonly string[]) =>
  ['close:routine', ...routineNeeds.map(need => need.scope)].every(scope => granted.includes(scope))

/** What the listed stops need read. Only checks the answer already shows decide this. */
function stopReads(stops: Data[], checks: Data[]) {
  const kinds = new Set(stops.flatMap(stop => stop.items.map((item: Data) => item.kind)))
  return [...(kinds.has('bank-account') ? ['statement', 'bank-line'] as const : []),
    ...(kinds.has('bank-account') || kinds.has('journal') || checks.some(check => check.waiting) ? ['journal'] as const : []),
    ...(kinds.has('card-sale') ? [{ scope: 'card-sales:read', for: 'the date, amount and reason of each card sale' }] : [])]
}

export function closingTools(dispatch: Dispatch) {
  return [
    readTool({
      name: 'close.inspect', scope: 'close:read', clause: 'PAN-13', title: 'Inspect a month',
      description: 'Read the close checks and task revisions for YYYY-MM. stops lists each open item, who can clear it and how. The payouts check names card payout lines still waiting for pantry.payout.resolve; they do not stop the month. bank appears unless every bank and card account holds what its statement at the month’s end says: agrees is false when one differs and null when a statement is missing. notCovered appears only when costs or statements are known to be missing from the month’s profit; it stops nothing by itself. Amounts are minor units and need journals:read, statements:read or bank-lines:read. Review pending proposals affecting this month, earlier balances or unknown periods before locking.',
      input: schema({ period: month }),
    }, async (b, { db, scopes }) => {
      const s = await closeState(db, b.period)
      const checks = s.checks.map(({ key, title, ok, items }: Data) => ({ key, title, ok,
        // Waiting payout lines hold up nothing, so they are named here and not among the stops.
        ...(key === 'payouts' && items.length ? { waiting: items.map((i: Data) => ({ id: i.id, ...(scopes.includes('journals:read') ? { date: i.date, amount: i.amount_cents } : {}) })) } : {}) }))
      const tasks = s.tasks.map(({ id, title, status, revision, judgment_kind, routine, evidenceChanged }: Data) => ({
        id, title, status, revision, judgment_kind,
        ...(evidenceChanged ? { evidenceChanged } : {}),
        ...(routine && routineScopes(scopes) ? { routine: { evidence: routine.evidence, fact: routine.fact,
          entries: routine.entries, priorEntries: routine.priorEntries } } : {}),
      }))
      const citations = tasks.reduce((n: number, t: Data) => n + (t.routine ? t.routine.entries.length + t.routine.priorEntries.length : 0), 0)
      const stops = await closeStops(db, s, scopes), abroad = await notRevalued(db, b.period)
      const otherCurrencies = abroad.open ? { otherCurrencies: { ...abroad, ...(abroad.notRevalued && s.status !== 'locked' ? { next: 'Bills or sales in another currency are open at month end at their old rates. Once the month’s statements are matched and their payments recorded, revalue each currency with pantry.currency.revalue, before the lock.' } : {}) } } : {}
      const standing = await bankStanding(db, s.end), named = ['statements:read', 'journals:read'].every(scope => scopes.includes(scope))
      const bank = standing && !standing.agrees ? { bank: { agrees: standing.agrees, ...(named ? { message: standing.message } : {}) } } : {}
      const openBefore = s.openBefore.length ? { openBefore: { months: s.openBefore.slice(0, 24), count: s.openBefore.length,
        next: 'Entries dated in these months are still taken, and move the balances this month starts from. Prepare and lock each of them too, the oldest first.' } } : {}
      // Named, never moved: the owner and accountant decide whether an entry there belongs in the opening balances.
      const early = s.beforeStart.length ? { beforeStart: { count: s.beforeStart.length,
        entries: s.beforeStart.slice(0, 24).map(({ id, number, date, memo, after_lock }: Data) => ({ id, number, date, ...(scopes.includes('journals:read') ? { memo } : {}), ...(after_lock ? { postedAfterLock: true } : {}) })),
        next: 'These entries are dated before the books start, so they are part of the balances the first month starts from. One posted after the lock changed the balances of every month locked by then. Name them to the owner. To take one out, the first month must be open: pantry.journal.reverse on the same date, then record it on a day from the books start on.' } } : {}
      return { result: { status: s.status, ready: s.ready, ...bank, stops, checks, tasks, ...openBefore, ...early, ...otherCurrencies, ...await notCoveredNotice(db, s.start, s.end), ...missingGrants(scopes, stopReads(stops, checks)) }, count: checks.length + tasks.length + citations + stopCount(stops) }
    }),
    writeTool(dispatch, {
      name: 'close.prepare', scope: 'close:prepare', clause: 'PAN-13', title: 'Prepare a month checklist',
      description: 'Add the native checklist for an open month without completing any tasks.',
      input: schema({ period: month }), command: closeCommands['close.tasks'],
      async inspect(db, b) {
        const source = await all(db, 'SELECT id,revision FROM pt_close_tasks WHERE period=? ORDER BY id', b.period)
        return { count: 1, source, description: 'Prepare checklist for ' + b.period }
      },
    }),
    writeTool(dispatch, {
      name: 'close.task', scope: 'close:task', clause: 'PAN-13', title: 'Record a close check',
      description: 'Complete or reopen an ordinary checklist revision. Cite the evidence checked. Packet reviews require separate authority.',
      input: schema({ id, revision: id, done: { type: 'boolean' }, note: reason }), command: closeCommands['close.task'],
      async inspect(db, b) {
        const task = await one(db, 'SELECT * FROM pt_close_tasks WHERE id=? AND revision=?', b.id, b.revision)
        requireThat(task, 'Task changed', 409)
        return { count: 1, source: task, description: (b.done ? 'Complete' : 'Reopen') + ' a check of ' + task.period, facts: ['Check: ' + task.title, 'Note: ' + b.note] }
      },
    }),
    writeTool(dispatch, {
      name: 'close.routine', scope: 'close:routine', clause: 'AGENT-005', title: 'Record one supported month check',
      description: 'Inspect with close:read, close:task and journals:read. Verify the routine finding, cite a current entry and include the exact evidence and revision. No judgment, approval or lock.',
      // One closed object: the finding is recorded exactly as cited.
      input: schema({ check: schema({ period: month, id, revision: id, evidence: id, entryId: id, note: reason }) }),
      command: recordRoutine, alsoNeeds: routineNeeds, receipt: row => row,
      async inspect(db, b) {
        const body = await routinePlan(db, b.check, 'close:routine')
        const { task, entryId, note } = body
        return { count: 1, source: task, body,
          description: `Record a check of ${task.period}`, facts: ['Check: ' + task.title, 'Found: ' + task.routine.fact, ...await entryLines(db, [entryId]), 'Note: ' + note] }
      },
    }),
    readTool({
      name: 'close.packet.inspect', scope: 'close:packet', clause: 'AGENT-005', title: 'Read shared packet findings',
      description: 'Every holder can access all eligible shared packets, including later opt-ins. The reviewer’s packetId and YYYY-MM select this call only. Read shared findings and compare their cited postings in book currency minor units. No journal lookup or checklist access.',
      input: schema({ period: month, packetId: id }),
    }, async ({ period, packetId }, { db }) => {
      const result = await packetFindings(db, period, packetId)
      const count = result.citations.reduce((n, entry) => n + 1 + (entry.lines?.length ?? 0), result.findings.length)
      return { result, count }
    }),
    writeTool(dispatch, {
      name: 'close.packet.record', scope: 'close:packet', clause: 'AGENT-005', title: 'Record one shared packet finding',
      description: 'Inspect the shared packet with pantry.close.packet.inspect using the reviewer’s packetId and month. Supply the finding’s id, revision and evidence and one current entryId from its entries. Records only the verified fact.',
      input: schema({ check: schema({ period: month, packetId: id, id, revision: id, evidence: id, entryId: id }) }),
      command: recordRoutine, receipt: row => row,
      async inspect(db, b) {
        const body = await routinePlan(db, b.check, 'close:packet')
        const { task, entryId } = body
        return { count: 1, source: task, body,
          description: `Record a shared finding for ${task.period}`, facts: ['Check: ' + task.title, 'Found: ' + task.routine.fact, ...await entryLines(db, [entryId])] }
      },
    }),
    writeTool(dispatch, {
      name: 'period.lock', scope: 'periods:lock', clause: 'PAN-13', title: 'Lock a ready month',
      description: 'Recheck every native close condition and lock YYYY-MM. Does not grant reopening authority.',
      input: schema({ period: month }), financial: true, command: closeCommands['period.lock'],
      async inspect(db, b) {
        const state = await closeState(db, b.period)
        if (state.status === 'open' && !state.ready) {
          const waiting = state.checks.filter((c: Data) => !c.ok).map((c: Data) => c.title)
          if (!state.tasks.length || state.tasks.some((t: Data) => t.status !== 'done')) waiting.push('Review tasks done')
          throw new ToolRefusal('close_not_ready', b.period + ' is not ready to lock.',
            { next: 'Not yet: ' + waiting.join('; ') + '. pantry.close.inspect lists each open item and who can clear it.' })
        }
        const entries = await all(db, `SELECT e.id,e.revision,sum(l.debit_cents) AS amount FROM pt_journal_entries e
          JOIN pt_journal_lines l ON l.entry_id=e.id WHERE e.status='posted' AND e.entry_date BETWEEN ? AND ?
          GROUP BY e.id ORDER BY e.id`, state.start, state.end)
        return { count: 1, value: entries.reduce((sum, e) => sum + e.amount, 0),
          source: [state.period, state.tasks, state.checks, entries], description: 'Lock the month ' + b.period, sumLabel: 'Posted in it',
          facts: ['Entries in it: ' + entries.length, 'Afterwards only a person can reopen it'] }
      },
    }),
  ]
}
