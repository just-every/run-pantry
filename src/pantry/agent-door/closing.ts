import { closeCommands, closeState } from '../close'
import { requireThat, type Data } from '../core'
import { all, one } from '../db'
import { id, month, readTool, reason, schema, writeTool, type Dispatch } from './tools'

export function closingTools(dispatch: Dispatch) {
  return [
    readTool({
      name: 'close.inspect', scope: 'close:read', clause: 'PAN-13', title: 'Inspect a month',
      description: 'Read the close checks and task revisions for YYYY-MM. Investigate failures before locking.',
      input: schema({ period: month }),
    }, async (b, { db }) => {
      const s = await closeState(db, b.period)
      const checks = s.checks.map(({ key, title, ok }: Data) => ({ key, title, ok }))
      const tasks = s.tasks.map(({ id, title, status, revision, judgment_kind }: Data) => ({ id, title, status, revision, judgment_kind }))
      return { result: { status: s.status, ready: s.ready, checks, tasks }, count: checks.length + tasks.length }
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
      description: 'Complete or reopen an exact checklist revision. Include a note citing the evidence checked.',
      input: schema({ id, revision: id, done: { type: 'boolean' }, note: reason }), command: closeCommands['close.task'],
      async inspect(db, b) {
        const task = await one(db, 'SELECT * FROM pt_close_tasks WHERE id=? AND revision=?', b.id, b.revision)
        requireThat(task, 'Task changed', 409)
        return { count: 1, source: task, description: (b.done ? 'Complete ' : 'Reopen ') + task.period + ' · ' + task.title + ' · ' + b.note }
      },
    }),
    writeTool(dispatch, {
      name: 'period.lock', scope: 'periods:lock', clause: 'PAN-13', title: 'Lock a ready month',
      description: 'Recheck every native close condition and lock YYYY-MM. Does not grant reopening authority.',
      input: schema({ period: month }), financial: true, command: closeCommands['period.lock'],
      async inspect(db, b) {
        const state = await closeState(db, b.period)
        const entries = await all(db, `SELECT e.id,e.revision,sum(l.debit_cents) AS amount FROM pt_journal_entries e
          JOIN pt_journal_lines l ON l.entry_id=e.id WHERE e.status='posted' AND e.entry_date BETWEEN ? AND ?
          GROUP BY e.id ORDER BY e.id`, state.start, state.end)
        return { count: 1, value: entries.reduce((sum, e) => sum + e.amount, 0),
          source: [state.period, state.tasks, state.checks, entries], description: 'Lock ' + b.period + ' with ' + entries.length + ' entries' }
      },
    }),
  ]
}
