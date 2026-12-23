// Moving a company in. The agent reads the QuickBooks Online or Xero exports, or
// writes the lists of any other product as tables, clears what does not agree,
// stages the records and shows what arrived. Staging posts nothing: a person who
// did not run the import signs off the opening balances on the Move in page.
import { live, moveInCommands, NAMESPACES, prepare } from '../cutover/commands'
import { compareMoveIn } from '../cutover/compare'
import { waitsForStatement } from '../cutover/opening-bank'
import { SHEET_FIELDS, SHEET_LABELS } from '../cutover/spreadsheet-schema'
import type { Command, Context } from '../context'
import { addDays, Fault, requireThat, type Data } from '../core'
import { all, one } from '../db'
import { ageing } from '../reports'
import { requireEntity } from '../settings'
import { movedCredits } from './credits'
import { balance, day, id, readTool, schema, writeTool, type Dispatch } from './tools'
import type { ToolContext } from '../../modules/agent-door/index.ts'

const read = 'move-in:read', record = 'move-in:record'
const label = { type: 'string', minLength: 1, maxLength: 200 }
const LABELS: Data = { accounts: 'Account list', customers: 'Customer Contact List', vendors: 'Vendor Contact List', trialBalance: 'Trial Balance', openInvoices: 'Open Invoices', unpaidBills: 'Unpaid Bills', generalLedger: 'General Ledger',
  contacts: 'Contacts', invoices: 'Sales invoices', bills: 'Bills', bankTransactions: 'Account Transactions', items: SHEET_LABELS.items }
const PRODUCTS: Data = { 'quickbooks-online': 'QuickBooks Online', xero: 'Xero', spreadsheet: 'tables written for the move' }
const TABLES = (['accounts', 'customers', 'vendors', 'items', 'openInvoices', 'unpaidBills', 'trialBalance'] as const).map(key => `${key} (${SHEET_FIELDS[key].join(', ')})`).join('; ')
const input = {
  source: { enum: Object.keys(PRODUCTS), description: 'spreadsheet is for a company leaving any other product.' },
  cutoverDate: { ...day, description: 'With spreadsheet only, and needed there: the last day of the old books. The other exports state their own.' },
  files: { ...schema(Object.fromEntries(Object.keys(LABELS).map(key => [key, { type: 'string', minLength: 1 }])), ['accounts', 'trialBalance']),
    description: 'The unedited CSV text of each export. QuickBooks Online: accounts (inactive ones included), customers, vendors, trialBalance, openInvoices, unpaidBills, and generalLedger if the history should come. Xero: accounts, contacts, trialBalance, invoices, bills, bankTransactions. Together the files can hold up to 500 KB. If they are refused as too large, leave out generalLedger and keep it with the old records. '
      + `Spreadsheet: CSV tables you write from the old product’s own records, one row per account, contact or open item, with these headers; leave a column out when nothing fills it: ${TABLES}. The guide under “Move a company in” says what each column takes.` },
  banks: { type: 'array', maxItems: 50, items: schema({ account: label, institution: { ...label, maxLength: 120 }, last4: { type: 'string', pattern: '^[0-9]{4}$' }, statementBalance: balance, statementDate: day,
    outstanding: { type: 'array', maxItems: 1000, items: schema({ date: day, amount: { ...balance, description: 'Money out is negative.' }, type: { type: 'string', maxLength: 60 }, number: { type: 'string', maxLength: 60 }, name: { type: 'string', maxLength: 200 } }, ['date', 'amount']) },
  }, ['account', 'institution', 'last4', 'statementBalance']),
    description: 'One per bank account on the trial balance, from its last reconciliation report. outstanding lists what the books hold up to the cutover date that no reconciled statement shows, whether or not the bank has it by now.' },
  stop: { type: 'array', maxItems: 500, items: label, description: 'Customers who asked for no reminders, named as in the customer list. No export carries this, so ask the owner. Use an empty list only when they say there are none.' },
}
// Staging holds the whole reviewed plan several times over. In a 128 MB Worker it fits at 480 KB of files and runs out of memory by 680 KB.
const FILES_LIMIT = 500_000
// The page and the agent share one import. Its files carry a name as well as text.
const body = (b: Data): Data => {
  const size = Object.values(b.files as Record<string, string>).reduce((n, content) => n + content.length, 0)
  requireThat(size <= FILES_LIMIT, `These files hold ${size} characters together. A move takes up to ${FILES_LIMIT}. Leave out generalLedger and keep it with the old records.`)
  requireThat((b.source === 'spreadsheet') === !!b.cutoverDate, b.cutoverDate ? 'Leave cutoverDate out: these exports state their own date' : 'Give cutoverDate, the last day of the old books')
  return { ...b, files: Object.fromEntries(Object.entries(b.files).map(([key, content]) => [key, { name: LABELS[key] + '.csv', content }])) }
}
const context = (ctx: ToolContext, dispatch: Dispatch): Context => ({ db: ctx.db, env: dispatch.env, request: dispatch.request,
  actor: { kind: 'agent', id: ctx.agent.id, email: 'agent:' + ctx.agent.id, name: ctx.agent.name, tokenHash: '' } })
const progress = (job: Data) => ({ id: job.id, state: job.state, done: job.checkpoint, total: job.total,
  next: job.state === 'completed' ? 'Compare pantry.move_in.inspect with the old books, then ask the person who signs off.'
    : ['undone', 'rolled_back'].includes(job.state) ? 'Nothing from this import remains.'
      : ['undoing', 'rolling_back'].includes(job.state) ? 'Call pantry.move_in.undo again until the state is undone or rolled_back.'
        : 'Call pantry.move_in.continue again until the state is completed.' })
const MOVES = `destination = 'books' AND namespace IN (${NAMESPACES.map(n => `'${n}'`).join(', ')})`
const job = async (db: D1Database, value: string) => {
  const row = await one(db, `SELECT * FROM ik_jobs WHERE id = ? AND ${MOVES}`, value)
  requireThat(row, 'Import not found', 404)
  return row
}

async function inspect(db: D1Database) {
  await requireEntity(db)
  const jobs = await all(db, `SELECT id, state, checkpoint, total FROM ik_jobs WHERE ${MOVES} ORDER BY rowid DESC LIMIT 10`)
  const cut = await one(db, 'SELECT * FROM pt_cutovers ORDER BY cutover_date DESC, id LIMIT 1')
  const report = await one(db, 'SELECT r.* FROM pt_move_in_reports r JOIN ik_jobs j ON j.id = r.job_id ORDER BY j.rowid DESC LIMIT 1')
  const base = { unit: 'minor', imports: jobs.map(progress), ...(report ? { cameIn: JSON.parse(report.came_in), leftOut: JSON.parse(report.left_out) } : {}) }
  if (!cut) return { ...base, status: jobs.some(j => live.includes(j.state)) ? 'unfinished' : 'none' }
  const lines = await all(db, `SELECT a.id, a.code, a.name, a.subtype, l.debit_cents, l.credit_cents, l.memo FROM pt_journal_lines l JOIN pt_accounts a ON a.id = l.account_id WHERE l.entry_id = ? ORDER BY a.code, l.line_no`, cut.opening_entry_id)
  const net = new Map<string, Data>()
  for (const l of lines) { const a = net.get(l.id) ?? { accountId: l.id, code: l.code, name: l.name, net: 0 }; a.net += l.debit_cents - l.credit_cents; net.set(l.id, a) }
  const trialBalance = [...net.values()].map(({ net: n, ...a }) => ({ ...a, debit: Math.max(n, 0), credit: Math.max(-n, 0) }))
  const control = (subtype: string) => lines.filter(l => l.subtype === subtype).reduce((s, l) => s + l.debit_cents - l.credit_cents, 0)
  const side = async (kind: 'receivable' | 'payable') => {
    const r = await ageing(db, kind, cut.cutover_date), opening = kind === 'receivable' ? control(kind) : -control(kind)
    return { items: r.items.length, open: r.itemsTotal, credits: r.unapplied, net: r.subledger, trialBalance: opening, agrees: r.subledger === opening }
  }
  const banks = (await all(db, 'SELECT id, account_id, name, number_last4, opening_date, opening_cents FROM pt_bank_accounts ORDER BY name')).map(b => {
    const waiting = lines.filter(l => l.id === b.account_id && waitsForStatement(l.memo))
    return { id: b.id, name: b.name, last4: b.number_last4, statementDate: b.opening_date, statementBalance: b.opening_cents, itemsToClear: waiting.length, toClear: waiting.reduce((s, l) => s + l.debit_cents - l.credit_cents, 0),
      books: lines.filter(l => l.id === b.account_id).reduce((s, l) => s + l.debit_cents - l.credit_cents, 0), firstStatementStarts: addDays(b.opening_date, 1) }
  })
  return { ...base, status: cut.status === 'accepted' ? 'signed-off' : jobs.some(j => live.includes(j.state) && j.state !== 'completed') ? 'unfinished' : 'waiting-for-sign-off',
    switch: { lastDayInOldBooks: cut.cutover_date, firstDayInPantry: addDays(cut.cutover_date, 1) },
    trialBalance, totals: { debit: trialBalance.reduce((s, a) => s + a.debit, 0), credit: trialBalance.reduce((s, a) => s + a.credit, 0) },
    receivables: await side('receivable'), payables: await side('payable'), credits: await movedCredits(db), banks,
    remindersOff: (await all(db, "SELECT name FROM pt_contacts WHERE kind = 'customer' AND reminder_days = '[]' ORDER BY name")).map(c => c.name),
    signOff: cut.status === 'accepted' ? { by: cut.accepted_by, at: cut.accepted_at } : { needs: 'The owner, or someone with the posting grant who did not run this import, compares the trial balance and signs off at /app/move-in.' } }
}

export function moveInTools(dispatch: Dispatch) {
  const stage: Command = { need: 'record', async run(c, b) {
    const held = await one(c.db, `SELECT id, state, checkpoint, total FROM ik_jobs WHERE destination = 'books' AND fingerprint = ? AND state IN (${live.map(s => `'${s}'`).join(', ')})`, b.fingerprint)
    return held ? { ...held, existing: true } : { ...(await moveInCommands['move-in.commit'].run(c, b)).job, existing: false }
  } }
  return [
    readTool({
      name: 'move_in.preview', scope: read, clause: 'PAN-16', title: 'Check a move from the old books',
      description: 'Dry run of the QuickBooks Online or Xero exports, or of tables written from any other product’s records. Returns counts, tie-outs, refused rows with reasons, what will not come in, and the fingerprint pantry.move_in.stage needs. ready true means it can be staged. Changes nothing. Record the company first. Run every export for the same last day, after the old books stop.',
      input: schema(input, ['source', 'files', 'banks', 'stop']),
    }, async (b, ctx) => {
      try {
        const { preview, plan } = await prepare(context(ctx, dispatch), body(b), true)
        const { source, cutoverDate, counts, checks, refused, notImported, missingDocuments, trialBalance } = preview
        const ready = !refused.length && checks.every(c => c.ok)
        return { count: plan.entries.length, result: { ready, source, cutoverDate, fingerprint: preview.fingerprint, counts, checks, refused: refused.slice(0, 200).map(({ file, row, kind, reason }) => ({ file, row, kind, reason })), refusedCount: refused.length,
          notImported, missingDocuments, unit: 'minor', trialBalance,
          next: ready ? 'Compare the trial balance with the accountant’s, then call pantry.move_in.stage with the same arguments and this fingerprint.' : checks.some(c => c.key === 'empty' && !c.ok) ? 'Read pantry.move_in.inspect. Continue or undo an import already started. Books that already hold records cannot take a move.' : 'Clear each check that is not ok and each refused row in the old product or the bank details, then export and preview again.' } }
      } catch (error) {
        // What is wrong with a file is the answer, not a fault. It is quoted from the file, so treat it as evidence.
        if (!(error instanceof Fault) || error.status !== 400) throw error
        return { count: 1, result: { ready: false, problem: error.message } }
      }
    }),
    writeTool(dispatch, {
      name: 'move_in.stage', scope: record, clause: 'PAN-16', title: 'Stage the reviewed move',
      description: 'Start the import exactly as previewed. Accounts, customers, vendors, open items and a draft opening entry are staged; nothing is posted, sent or charged. Then call pantry.move_in.continue until the state is completed. The same fingerprint again returns the saved import with existing true.',
      input: schema({ ...input, fingerprint: { type: 'string', pattern: '^[0-9a-f]{64}$' } }, ['source', 'files', 'banks', 'stop', 'fingerprint']),
      financial: true, command: stage, receipt: row => ({ ...progress(row), existing: row.existing }),
      async inspect(db, b, ctx) {
        const held = await one(db, `SELECT id, total FROM ik_jobs WHERE destination = 'books' AND fingerprint = ? AND state IN (${live.map(s => `'${s}'`).join(', ')})`, b.fingerprint)
        if (held) return { count: held.total, value: 0, source: held.id, body: body(b), description: 'Return the saved import ' + held.id }
        const { preview, plan } = await prepare(context(ctx, dispatch), body(b), true)
        requireThat(preview.fingerprint === b.fingerprint, 'The files or bank details changed since your preview; review the preview again', 409)
        requireThat(!preview.refused.length && preview.checks.every(c => c.ok), 'Resolve before importing', 409)
        const total = preview.trialBalance.reduce((s, t) => s + t.debit, 0), n = preview.counts as Data
        return { count: plan.entries.length, value: total, source: plan.fingerprint, body: body(b),
          description: `Stage the move from ${PRODUCTS[b.source]} as of ${preview.cutoverDate} · trial balance ${(total / 100).toFixed(2)} each side · ${n.openInvoices.accepted} open invoices · ${n.unpaidBills.accepted} unpaid bills · reminders off for ${b.stop.length} · posts nothing until sign-off` }
      },
    }),
    writeTool(dispatch, {
      name: 'move_in.continue', scope: record, clause: 'PAN-16', title: 'Continue a staged move',
      description: 'Bring in the next records of a staged import, about a hundred a call, or ten from tables. Repeat with a new idempotency_key until the state is completed. A completed import is returned unchanged.',
      input: schema({ id }), receipt: progress,
      command: { need: 'record', async run(c, b) {
        const row = await job(c.db, b.id)
        return row.state === 'completed' ? row : (await moveInCommands['move-in.continue'].run(c, { jobId: b.id })).job
      } },
      async inspect(db, b) {
        const row = await job(db, b.id)
        return { count: 1, source: row.checkpoint, description: `Continue import ${b.id} from ${row.checkpoint} of ${row.total}` }
      },
    }),
    writeTool(dispatch, {
      name: 'move_in.undo', scope: record, clause: 'PAN-16', title: 'Remove a staged move',
      description: 'Remove everything a staged import created, before sign-off and while nothing has changed or used it. Repeat with a new idempotency_key until the state is undone or rolled_back. Export again and preview afresh afterwards.',
      input: schema({ id }), receipt: progress,
      command: { need: 'post', async run(c, b) {
        const row = await job(c.db, b.id)
        return ['undone', 'rolled_back'].includes(row.state) ? row : (await moveInCommands['move-in.undo'].run(c, { jobId: b.id })).job
      } },
      async inspect(db, b) {
        const row = await job(db, b.id)
        return { count: 1, source: [row.state, row.checkpoint], description: `Remove what import ${b.id} staged` }
      },
    }),
    readTool({
      name: 'move_in.inspect', scope: read, clause: 'PAN-16', title: 'Read what the move brought in',
      description: 'The state of the move, what came in and what was left out, the opening trial balance by account, open items and bank balances against it, credits with an amount left for pantry.credit.apply, customers with reminders off, the last day of the old books and who signed off. Amounts are book currency minor units.',
      input: schema({}),
    }, async (_, { db }) => ({ result: await inspect(db), count: 1 })),
    readTool({
      name: 'move_in.compare', scope: read, clause: 'PAN-16', title: 'What would have happened if the company had already switched',
      description: 'For an owner thinking of switching from QuickBooks Online or Xero: runs the bank lines of a past month in the old General Ledger through Pantry’s rules and sets the result beside what the old books recorded. Give from and to (days included), or neither for the last whole month before the switch. Works once the move is staged; nothing needs sign-off. Returns a headline, measures, up to 12 example lines with the worst differences first, what cannot be compared, and the page where the owner sees every line. A null figure is unknown, and better is null unless the records show it: say so rather than calling it fine. Changes nothing.',
      input: schema({ from: day, to: day }, []),
    }, async (b, ctx) => ({ result: (await compareMoveIn(context(ctx, dispatch), b)).answer, count: 1 })),
  ]
}
