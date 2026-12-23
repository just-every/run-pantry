// Moving a company in from QuickBooks Online, Xero or any other product. The
// agent reads the old product's own exports, or lays its records out as Pantry's
// spreadsheet lists, clears what does not agree, stages the records and shows
// what arrived. Staging posts nothing: a person who did not run the import
// signs off the opening balances on the Move in page.
import { live, moveInCommands, NAMESPACES, prepare } from '../cutover/commands'
import { compareMoveIn } from '../cutover/compare'
import { openingBalances } from '../cutover/opening'
import { SHEET_FIELDS, SHEET_LABELS } from '../cutover/spreadsheet-schema'
import type { Command, Context } from '../context'
import { addDays, Fault, requireThat, type Data } from '../core'
import { all, one } from '../db'
import { requireEntity } from '../settings'
import { openingSplits } from '../opening-splits/view'
import { UNDECLARED } from './move-in-items'
import { movedCredits } from './credits'
import { balance, day, id, readTool, schema, writeTool, type Dispatch } from './tools'
import type { ToolContext } from '../../modules/agent-door/index.ts'

const read = 'move-in:read', record = 'move-in:record'
const label = { type: 'string', minLength: 1, maxLength: 200 }
const LABELS: Data = { accounts: 'Account list', customers: 'Customer Contact List', vendors: 'Vendor Contact List', trialBalance: 'Trial Balance', openInvoices: 'Open Invoices', unpaidBills: 'Unpaid Bills', generalLedger: 'General Ledger',
  contacts: 'Contacts', invoices: 'Sales invoices', bills: 'Bills', bankTransactions: 'Account Transactions', items: SHEET_LABELS.items }
const PRODUCTS: Data = { 'quickbooks-online': 'QuickBooks Online', xero: 'Xero', spreadsheet: 'spreadsheet lists' }
const lists = Object.entries(SHEET_FIELDS).map(([key, fields]) => `${key} (${fields.join(', ')})`).join('; ')
const input = {
  source: { enum: Object.keys(PRODUCTS), description: 'The old product. Use spreadsheet for any other one, such as Wave or FreshBooks, and lay its records out as the lists files describes.' },
  cutoverDate: { ...day, description: 'With spreadsheet only, and needed there: the last day in the old books. The other exports carry their own date.' },
  files: { ...schema(Object.fromEntries(Object.keys(LABELS).map(key => [key, { type: 'string', minLength: 1 }])), ['accounts', 'trialBalance']),
    description: 'The unedited CSV text of each export. QuickBooks Online: accounts (inactive ones included), customers, vendors, trialBalance, openInvoices, unpaidBills, and generalLedger if the history should come. Xero: accounts, contacts, trialBalance, invoices, bills, bankTransactions. Together the files can hold up to 500 KB. If they are refused as too large, leave out generalLedger and keep it with the old records. '
      + `Spreadsheet: CSV text you write from the old product’s own records, one row per account, contact or open item, with these headers in the first row; leave a column out when nothing fills it: ${lists}. The guide under “Move a company in” says what each column takes.` },
  banks: { type: 'array', maxItems: 50, items: schema({ account: label, institution: { ...label, maxLength: 120 }, last4: { type: 'string', pattern: '^[0-9]{4}$' }, statementBalance: balance, statementDate: day,
    outstanding: { type: 'array', maxItems: 1000, items: schema({ date: day, amount: { ...balance, description: 'Money out is negative.' }, type: { type: 'string', maxLength: 60 }, number: { type: 'string', maxLength: 60 }, name: { type: 'string', maxLength: 200 } }, ['date', 'amount']) },
  }, ['account', 'institution', 'last4', 'statementBalance']),
    description: 'One per bank account on the trial balance, and per credit card where you have it (what is owed is negative), from its last reconciliation report. outstanding lists what the books hold up to the cutover date that no reconciled statement shows, whether or not the bank has it by now.' },
  stop: { type: 'array', maxItems: 500, items: label, description: 'Customers who asked for no reminders, named as in the customer list. No export carries this, so ask the owner. Use an empty list only when they say there are none.' },
}
// Staging holds the whole reviewed plan several times over. In a 128 MB Worker it fits at 480 KB of files and runs out of memory by 680 KB.
const FILES_LIMIT = 500_000
// The page and the agent share one import. Its files carry a name as well as text.
const body = (b: Data): Data => {
  const size = Object.values(b.files as Record<string, string>).reduce((n, content) => n + content.length, 0)
  if (b.source === 'spreadsheet') {
    requireThat(b.cutoverDate, 'Give cutoverDate, the last day in the old books')
    const strange = Object.keys(b.files).filter(key => !Object.hasOwn(SHEET_FIELDS, key))
    requireThat(!strange.length, `Spreadsheets do not take ${strange.join(', ')}. The lists are ${Object.keys(SHEET_FIELDS).join(', ')}.`)
  } else requireThat(!b.cutoverDate, 'cutoverDate goes with spreadsheet only. These exports carry their own date.')
  requireThat(size <= FILES_LIMIT, `These files hold ${size} characters together. A move takes up to ${FILES_LIMIT}. Leave out generalLedger and keep it with the old records.`)
  return { ...b, files: Object.fromEntries(Object.entries(b.files).map(([key, content]) => [key, { name: (b.source === 'spreadsheet' ? (SHEET_LABELS as Data)[key] : LABELS[key]) + '.csv', content }])) }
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
  const { needed, taxMethod, counts: openItems } = await openingSplits(db)
  return { ...base, status: cut.status === 'accepted' ? 'signed-off' : jobs.some(j => live.includes(j.state) && j.state !== 'completed') ? 'unfinished' : 'waiting-for-sign-off',
    switch: { lastDayInOldBooks: cut.cutover_date, firstDayInPantry: addDays(cut.cutover_date, 1) },
    ...await openingBalances(db, cut), credits: await movedCredits(db),
    ...(needed ? { taxInOpenItems: { ...openItems, next: (taxMethod === 'cash' ? 'This company counts tax when it is paid.' : UNDECLARED) + ' Read pantry.move_in.items for what each open item still lacks.' } } : {}),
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
      description: 'Dry run of the old product’s exports, or of its records laid out as spreadsheet lists. Returns counts, tie-outs, refused rows with reasons, what will not come in, and the fingerprint pantry.move_in.stage needs. ready true means it can be staged. Changes nothing. Record the company first. Run every export for the same last day, once the old books hold everything up to it.',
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
        if (held) return { count: held.total, value: 0, source: held.id, body: body(b), description: 'Return the move already staged from these files' }
        const { preview, plan } = await prepare(context(ctx, dispatch), body(b), true)
        requireThat(preview.fingerprint === b.fingerprint, 'The files or bank details changed since your preview; review the preview again', 409)
        requireThat(!preview.refused.length && preview.checks.every(c => c.ok), 'Resolve before importing', 409)
        const total = preview.trialBalance.reduce((s, t) => s + t.debit, 0), n = preview.counts as Data
        return { count: plan.entries.length, value: total, source: plan.fingerprint, body: body(b),
          description: `Stage the move from ${PRODUCTS[b.source]} as of ${preview.cutoverDate}`, sumLabel: 'Trial balance, each side',
          facts: [`Open invoices: ${n.openInvoices.accepted}`, `Unpaid bills: ${n.unpaidBills.accepted}`, `Customers with reminders off: ${b.stop.length}`, 'Nothing is posted until a person signs off'] }
      },
    }),
    writeTool(dispatch, {
      name: 'move_in.continue', scope: record, clause: 'PAN-16', title: 'Continue a staged move',
      description: 'Bring in the next records of a staged import, about a hundred a call. Repeat with a new idempotency_key until the state is completed. A completed import is returned unchanged.',
      input: schema({ id }), receipt: progress,
      command: { need: 'record', async run(c, b) {
        const row = await job(c.db, b.id)
        return row.state === 'completed' ? row : (await moveInCommands['move-in.continue'].run(c, { jobId: b.id })).job
      } },
      async inspect(db, b) {
        const row = await job(db, b.id)
        return { count: 1, source: row.checkpoint, description: 'Bring in the next records of the staged move', facts: [`Done so far: ${row.checkpoint} of ${row.total}`] }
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
        return { count: 1, source: [row.state, row.checkpoint], description: 'Remove everything the staged move brought in', facts: [`Records brought in so far: ${row.checkpoint} of ${row.total}`] }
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
