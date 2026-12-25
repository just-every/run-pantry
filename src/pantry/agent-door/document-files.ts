// A bill as a file on the owner's computer, for a mail from their own mailbox.
// The answer describes each PDF and gives one command that saves it. Nothing here
// counts as sending: what left by another mailbox is recorded afterwards.
import { ToolRefusal, type ToolContext } from '../../modules/agent-door/index.ts'
import { decide } from '../../modules/agent-door/policy/decide.ts'
import { Fault, type Data } from '../core'
import { one } from '../db'
import { findBill, findEstimate, issuedFile, NoFile, type FileKind, type Shows } from '../issued-files'
import { savedZone } from '../settings'
import { businessDay } from '../time-zone'
import { addresses } from './file-address'
import { askFor, missingGrants } from './read-grants'
import { id, readTool, schema, type Dispatch } from './tools'

type Find = (db: D1Database, key: string) => Promise<{ kind: FileKind; id: string } | null>
type Refused = { document: string; reason: string; next: string; missingGrants?: unknown }

const SAVE = 'Run each command in curl as it stands, in the folder the owner named for files to send. Compare the saved file’s size and SHA-256 with size and sha256 before you attach it. The command holds a key: keep it out of mails, notes and files. Reading a file sends nothing.'
const documents = (what: string) => ({ type: 'array', minItems: 1, maxItems: 20, items: { ...id, description: what } })

/**
 * A bill shows what pantry://invoice shows, and that record counts as sensitive for an agent without investigations:read.
 * Where the company's rules do not let such a read run by itself, its file is no way around them.
 */
async function requireRoutine({ db, scopes, agent, seed }: ToolContext) {
  if (scopes.includes('investigations:read')) return
  const row = await one<{ envelope: string | null }>(db, 'SELECT envelope FROM agent_door_state WHERE id=1'), { document = null, revision = null } = JSON.parse(row?.envelope ?? '{}')
  const { result } = decide({ document, revision, usageToday: () => Infinity, call: { seed, specialist: agent.specialist ?? null, agent: agent.id, classes: [{ class: 'sensitive', facts: { measure: 1, kind: 'invoice' } }] } })
  if (!['autonomous', 'review'].includes(result)) throw new ToolRefusal('native_denied', 'The company’s rules hold customer records for a person where an agent has no investigations:read.',
    { next: 'Ask the owner for that grant, or to save the PDF from Sales & bills into the folder for files to send.' })
}

async function read(find: Find, unknown: string, after: string, { env, request }: Dispatch, b: Data, ctx: ToolContext) {
  const { db } = ctx, day = businessDay(await savedZone(db), new Date(ctx.now())), give = await addresses(env, request, ctx, day)
  const files: Data[] = [], refused: Refused[] = [], names = new Set<string>()
  for (const document of new Set<string>(b.documents)) {
    try {
      const found = await find(db, document)
      if (!found) throw new NoFile(unknown, 'Check the ID or number, and that this is the right company. Pantry holds one company only.', 404)
      const lacking = found.kind === 'sales-receipt' ? missingGrants(ctx.scopes, ['payment']) : {}
      if (lacking.missingGrants) { refused.push({ document, reason: 'This agent may not read sales receipts.', next: askFor(lacking.missingGrants), ...lacking }); continue }
      const file = await issuedFile(db, env.PANTRY_DOCUMENTS, { ...found, shows: (b.show ?? 'left-to-pay') as Shows }, day)
      // Two numbers can give one file name, and the second must not replace the first on disk.
      let fileName = file.fileName
      for (let n = 2; names.has(fileName.toLowerCase()); n++) fileName = file.fileName.replace(/\.pdf$/, `-${n}.pdf`)
      names.add(fileName.toLowerCase())
      files.push({ document, id: file.id, kind: file.kind, number: file.number, customer: file.customer, date: file.date, ...(file.kind === 'invoice' ? { shows: file.shows, ...(file.also ? { alsoAs: file.also } : {}) } : {}),
        ...(file.notes.length ? { note: file.notes.join(' ') } : {}), fileName, mediaType: 'application/pdf', size: file.bytes.length, sha256: file.sha256, ...(give ? { curl: await give.curl(file, fileName) } : {}) })
    } catch (error) {
      if (!(error instanceof Fault)) throw error
      refused.push({ document, reason: error.message, next: error instanceof NoFile ? error.next : 'Tell the owner what this says. There is no file to send.' })
    }
  }
  if (!files.length) throw new ToolRefusal('no_file', refused.map(r => `${r.document}: ${r.reason}`).join(' '), { next: [...new Set(refused.map(r => r.next))].join(' '), refused })
  return { count: files.length, result: { files, ...(refused.length ? { refused } : {}), ...(give ? { expiresAt: give.expiresAt } : {}),
    next: give ? [SAVE, after].join(' ') : 'The read is approved. Send the same call once more, as the answer that asked for the approval says, to get the commands that save the files.' } }
}

export function documentFileTools(dispatch: Dispatch) {
  return [
    readTool({
      name: 'document.file', scope: 'invoices:read', clause: 'INVOICE-002', title: 'Get an issued bill as a PDF file',
      description: 'Get issued invoices, credits and sales receipts as the PDF the customer would get, for a mail from the owner’s own mailbox. For each it returns fileName, mediaType, size in bytes, sha256 and curl, one command that saves exactly those bytes. A command works for five minutes and only while this agent has access; after that read again. shows is as-issued for the invoice as it was issued, or left-to-pay for a copy that says what is open today, made only once part of it was paid or credited; alsoAs names the other one if there is one. note says what the mail should say or what to ask first. Drafts, void invoices and unknown numbers come back under refused. A sales receipt also needs payments:read. Sends nothing, does not count the bill as sent and starts no reminders: once the mail is out, record an invoice with pantry.invoice.delivered.',
      input: schema({ documents: documents('ID or number of an issued invoice or credit, or of a sales receipt such as SR-00001'),
        show: { enum: ['left-to-pay', 'as-issued'], description: 'Which invoice to give once part of it was paid or credited. left-to-pay, also when left out, gives the copy with what is open; as-issued the unchanged original. An invoice nobody paid is the same either way' } }, ['documents']),
      async asked(b) { return { description: `Read ${b.documents.length === 1 ? 'one bill' : `${b.documents.length} bills`} as PDF, to save on the owner’s computer: ${b.documents.join(', ')}` } },
    }, async (b, ctx) => { await requireRoutine(ctx); return read(findBill, 'No issued invoice, credit or sales receipt here has this ID or number.',
      'Once the mail with an invoice is out, record it one time with pantry.invoice.delivered, and do not email it with pantry.invoice.send as well. A credit or a sales receipt needs no record.', dispatch, b, ctx) }),
    readTool({
      name: 'estimate.file', scope: 'estimates:read', clause: 'INVOICE-006', title: 'Get a sent estimate as a PDF file',
      description: 'Get estimates that a person already sent as the PDF the customer got, or the accepted PDF once the customer accepted. For each it returns fileName, mediaType, size in bytes, sha256 and curl, one command that saves exactly those bytes. A command works for five minutes and only while this agent has access; after that read again. Drafts and unknown numbers come back under refused. Sends nothing.',
      input: schema({ documents: documents('Estimate ID or number') }),
      async asked(b) { return { description: `Read ${b.documents.length === 1 ? 'one estimate' : `${b.documents.length} estimates`} as PDF, to save on the owner’s computer: ${b.documents.join(', ')}` } },
    }, (b, ctx) => read(findEstimate, 'No estimate here has this ID or number.', '', dispatch, b, ctx)),
  ]
}
