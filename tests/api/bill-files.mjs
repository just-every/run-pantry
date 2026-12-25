// An invented Irish joiner mails bills from their own mailbox. The agent saves
// each one with the command Pantry gives, checks it, and records the invoice as
// delivered. The key in that command opens one document, for a few minutes, and
// only while the agent still has access.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { accessToken, autonomousPolicy, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { attachmentName } from '../../src/pantry/agent-door/attachment-name.ts'
import { mailPolicy } from './business-installation.mjs'
import { error } from './mcp-receivables.mjs'
import { studio } from './vat-quarter.mjs'

const shell = promisify(execFile)
const today = () => new Date().toISOString().slice(0, 10)
const daysAgo = n => new Date(Date.parse(today()) - n * 86400000).toISOString().slice(0, 10)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

export async function billFiles(t) {
  const { h, company, pair, adopt, mcp, ask, read, write, refused, acct, contact, paidBy } = await studio(t, { legalName: 'Boyne Joinery Ltd', currency: 'EUR', taxMethod: 'accrual', timeZone: 'UTC' })
  const folder = await mkdtemp(join(tmpdir(), 'pantry-bills-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const customer = await contact('customer', 'Slane House'), keys = []
  const issue = (description, rate) => write('invoice.issue', { customerId: customer, issueDate: daysAgo(20), dueDate: daysAgo(8), lines: [{ description, rate, taxCode: 'exempt', accountId: acct['4000'] }] })
  const files = async (documents, more = {}) => { const got = await read('document.file', { documents, ...more }); keys.push(...got.files.map(keyOf)); return got }
  const keyOf = file => /Bearer ([^"]+)"/.exec(file.curl)[1]
  /** Runs the command as an agent does and compares what it saved with what the answer promised. */
  const save = async file => {
    await shell('bash', ['-c', file.curl], { cwd: folder })
    const bytes = await readFile(join(folder, file.filename))
    assert.match(file.filename, /^[A-Za-z0-9][\w.-]{0,115}\.pdf$/)
    assert.match(file.sha256, /^[0-9a-f]{64}$/)
    assert.deepEqual([bytes.length, digest(bytes), bytes.subarray(0, 5).toString()], [file.size, file.sha256, '%PDF-'])
    return bytes
  }
  const fetched = (key, method = 'GET') => fetch(h.origin + '/agent-file', { method, headers: { authorization: 'Bearer ' + key, connection: 'close' } })
  const status = async key => { const r = await fetched(key); await r.arrayBuffer(); return r.status }
  const untouched = async id => assert.deepEqual(Object.values(await h.db.prepare('SELECT sent_at, viewed_at, link_token FROM pt_invoices WHERE id=?').bind(id).first()), [null, null, null])

  // Several at once, each its own file: an invoice nobody paid, one paid in part, a credit and a counter sale.
  const plain = await issue('Shelves', '400'), partly = await issue('Stairs', '900')
  await paidBy(partly, daysAgo(5), '300')
  const credit = await write('credit.issue', { invoiceId: plain.id, date: daysAgo(3), reason: 'One shelf less', lines: [{ description: 'Shelf', rate: '50', accountId: acct['4000'], taxCode: 'exempt' }] })
  const item = await h.command('item.save', { name: 'Oak board', kind: 'service', rate: '25.50', accountId: acct['4000'], taxCategory: 'non-taxable' })
  const sale = await h.command('sales-receipt.record', { requestId: randomUUID(), date: daysAgo(2), method: 'cash', lines: [{ itemId: item.id, quantity: '1' }] })
  const untouchedWaiting = await issue('Door', '120')
  const got = await files([untouchedWaiting.number, partly.id, credit.number, sale.number])
  assert.deepEqual(got.files.map(f => [f.kind, f.number, f.shows, f.alsoAs, f.filename, f.mediaType]), [
    ['invoice', untouchedWaiting.number, 'as-issued', undefined, `${untouchedWaiting.number}.pdf`, 'application/pdf'],
    ['invoice', partly.number, 'left-to-pay', 'as-issued', `${partly.number}-copy.pdf`, 'application/pdf'],
    ['credit', credit.number, undefined, undefined, `${credit.number}.pdf`, 'application/pdf'],
    ['sales-receipt', 'SR-00001', undefined, undefined, 'SR-00001.pdf', 'application/pdf']])
  const [, copy, , receipt] = await Promise.all(got.files.map(save))
  assert.match(copy.toString('latin1'), /Copy of/)
  assert.deepEqual((await readdir(folder)).length, 4)
  assert.ok(Date.parse(got.expiresAt) - Date.now() <= 300_000)
  // They are the bytes a person gets in Pantry, and the same ones on every read.
  const staff = async path => Buffer.from(await (await fetch(h.origin + '/api/pantry/' + path, { headers: { cookie: h.owner, connection: 'close' } })).arrayBuffer())
  assert.deepEqual([copy, receipt], [await staff(`invoice-documents/${partly.id}/pdf`), await staff(`sales-receipts/${sale.id}/pdf`)])
  assert.deepEqual((await files([untouchedWaiting.id, partly.id, credit.id, sale.id])).files.map(f => f.sha256), got.files.map(f => f.sha256))
  const [original] = (await files([partly.id], { show: 'as-issued' })).files
  assert.deepEqual([original.shows, original.alsoAs, original.filename], ['as-issued', 'left-to-pay', `${partly.number}.pdf`])
  assert.match(original.note, /still asks for the amount as issued/)
  assert.deepEqual(await save(original), await staff(`invoice-documents/${partly.id}/pdf?issued=1`))

  // Whatever stands in a number, the file gets a plain name of its own that a mail tool takes.
  const numbered = async number => {
    const { id, revision } = await h.command('invoice.save-draft', { number, customerId: customer, issueDate: daysAgo(20), lines: [{ description: 'Stool', quantity: '1', rate: '30', accountId: acct['4000'], taxCode: 'exempt' }] })
    await h.command('invoice.approve', { id, revision })
    return (await h.command('invoice.issue', { id })).id
  }
  const odd = []
  for (const number of ['../Müller "$(id)" 7', '.._M ller$id 7', '請求書', '\u202Efdp.7']) odd.push(await numbered(number))
  const plainly = (await files(odd)).files
  assert.deepEqual(plainly.map(f => f.filename), ['M_ller_id_7.pdf', 'M_ller_id_7-2.pdf', 'invoice.pdf', 'fdp.7.pdf'])
  await Promise.all(plainly.map(save))
  const taken = new Set(), long = [1, 2].map(() => attachmentName('9'.repeat(200) + '-copy.pdf', 'invoice', taken))
  assert.deepEqual(long.map(n => [n.length, n.slice(-11)]), [[120, '99-copy.pdf'], [120, '-copy-2.pdf']])

  // What cannot go out is refused by name, and does not keep the others back.
  const draft = await write('invoice.draft', { customerId: customer, issueDate: today(), lines: [{ description: 'Bench', rate: '80', taxCode: 'exempt', accountId: acct['4000'] }] })
  const mistake = await issue('Wrong house', '10')
  const [early] = (await files([mistake.id])).files
  await write('invoice.void', { invoiceId: mistake.id, date: today(), reason: 'Wrong customer' })
  const mixed = await files([draft.id, mistake.number, 'INV-9999', untouchedWaiting.id])
  assert.deepEqual([mixed.files.length, mixed.refused.map(r => r.document)], [1, [draft.id, mistake.number, 'INV-9999']])
  for (const [i, reason, next] of [[0, /is a draft/, /approves and issues/], [1, /is void/, /Do not send it/], [2, /has this ID or number/, /right company/]]) {
    assert.match(mixed.refused[i].reason, reason)
    assert.match(mixed.refused[i].next, next)
  }
  assert.equal((await refused('document.file', { documents: [draft.id], idempotency_key: undefined })).code, 'no_file')
  assert.equal(await status(keyOf(early)), 409)

  // A payment between the read and the command changes the copy, so the old command gives nothing.
  const [stale] = (await files([partly.id])).files
  await paidBy(partly, daysAgo(4), '100')
  await assert.rejects(shell('bash', ['-c', stale.curl.replace(stale.filename, 'stale.pdf')], { cwd: folder }), /409/)
  assert.ok(!(await readdir(folder)).includes('stale.pdf'))

  // Reading is not sending: nothing is marked, nobody is mailed or reminded.
  const mails = h.mail.length
  await h.cron()
  assert.equal(h.mail.length, mails)
  await untouched(untouchedWaiting.id)
  await untouched(partly.id)

  // The grant that reads invoices reads their files, and a receipt needs the one for payments beside it.
  const narrow = scope => accessToken(company, { scope })
  assert.equal((await ask('document.file', { documents: [plain.id] }, await narrow('invoices:send deliveries:read'))).status, 403)
  const some = (await ask('document.file', { documents: [plain.id, sale.id] }, await narrow('invoices:read'))).value.result.structuredContent
  assert.deepEqual([some.files.map(f => f.id), some.refused[0].missingGrants[0].scope], [[plain.id], 'payments:read'])
  assert.equal((await ask('estimate.file', { documents: ['EST-0001'] }, await narrow('invoices:read'))).status, 403)

  // An estimate has a file once a person sent it, and the accepted one after that.
  const planned = await h.command('estimate.save-draft', { customerId: customer, issueDate: daysAgo(1), dueDate: today(), lines: [{ description: 'Kitchen', quantity: '1', rate: '700', accountId: acct['4000'], taxCode: 'exempt' }] })
  assert.match((await refused('estimate.file', { documents: [planned.number], idempotency_key: undefined })).refused[0].reason, /is a draft/)
  const sent = await h.command('estimate.send', { id: planned.id, revision: planned.revision })
  const estimate = async () => (await read('estimate.file', { documents: [planned.number] })).files[0]
  const offer = await estimate()
  assert.equal(digest(await save(offer)), sent.pdf_sha256)
  await h.send(sent.public_path + '/accept', undefined, { raw: new URLSearchParams({ name: 'Slane House', revision: sent.revision }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } })
  const accepted = await estimate()
  assert.equal(accepted.sha256, (await h.view('estimates/' + planned.id)).accepted_pdf_sha256)
  await save(accepted)

  // The key opens nothing else and nothing once access ends.
  const fresh = async token => { const r = await ask('document.file', { documents: [plain.id] }, token); const key = keyOf(r.value.result.structuredContent.files[0]); keys.push(key); return key }
  const key = await fresh()
  assert.deepEqual([await status(key), await status(key.slice(0, -6) + 'AAAA=='), await status('')], [200, 401, 401])
  assert.equal((await fetched(key, 'POST')).status, 405)
  assert.equal((await h.send('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { headers: { authorization: 'Bearer ' + key, accept: 'application/json, text/event-stream' } })).status, 401)
  assert.equal((await h.send(`/agent-file?document=${partly.id}`)).status, 401)
  const session = { cookie: h.owner }
  assert.equal((await h.send('/agents/api/pause', { paused: true }, session)).status, 200)
  assert.equal(await status(key), 401)
  assert.equal((await h.send('/agents/api/pause', { paused: false }, session)).status, 200)
  assert.equal(await status(key), 200)
  // Paused and resumed in the Business.
  await adopt(mailPolicy(), { paused: true, revision: company.revision })
  assert.equal(await status(key), 401)
  await adopt(mailPolicy(), { revision: company.revision })
  assert.equal(await status(key), 200)
  // The one credential is taken back, or it runs out.
  const jti = randomUUID(), exp = seconds() + 300, retired = await fresh(await accessToken(company, { jti, exp })), iat = seconds()
  assert.equal(await status(retired), 200)
  const revocation = await signJws(company.signer.privateKey, company.signer.kid, 'rer-agent-access-revocation+jwt', { iss: company.signer.issuer, aud: h.origin, business: company.business, installation_id: company.signer.installationId, token_id: jti, token_exp: exp, iat, exp: iat + 60 })
  assert.equal((await h.send('/api/rer/agent-access/revoke', { revocation })).status, 200)
  assert.deepEqual([await status(retired), await status(key)], [401, 200])
  const brief = await fresh(await accessToken(company, { exp: seconds() + 2 }))
  await new Promise(done => setTimeout(done, 2100))
  assert.equal(await status(brief), 401)

  // Sent from the owner's own mailbox: recorded once, reminded by the schedule, and not emailed again.
  const mailed = { invoiceId: untouchedWaiting.id, date: daysAgo(1), how: 'Emailed from the owner’s mailbox' }
  assert.equal((await write('invoice.delivered', mailed)).reminders.state, 'on')
  assert.match((await refused('invoice.delivered', mailed)).next, /already follow/)
  assert.match((await refused('invoice.send', { invoiceId: untouchedWaiting.id })).next, /Do not email it/)
  await h.cron(); await h.cron()
  const { results } = await h.db.prepare('SELECT invoice_id, kind FROM pt_deliveries').all()
  assert.deepEqual(results, [{ invoice_id: untouchedWaiting.id, kind: 'reminder' }])
  // One that was paid before anybody recorded the mail counts as sent as well, without a reminder.
  const ahead = await issue('Deposit', '60')
  await paidBy(ahead, daysAgo(2), '60')
  assert.match((await files([ahead.id])).files[0].note, /It is paid.*nothing is left to pay/)
  assert.equal((await write('invoice.delivered', { invoiceId: ahead.id, date: daysAgo(2), how: 'Emailed from the owner’s mailbox' })).reminders.state, 'paid')
  const before = h.mail.length
  assert.match((await refused('invoice.send', { invoiceId: ahead.id })).next, /nothing to send/)
  await h.cron()
  assert.equal(h.mail.length, before)

  // Held by policy: the saved answer has no command. The agent's next call gets one.
  const holding = cls => ({ ...autonomousPolicy(), rules: [...autonomousPolicy().rules, { id: 'held', class: cls, do: 'approval', approver: ['sponsor'], wait: 'PT1H' }] })
  await adopt(holding('standard'))
  assert.equal(await status(key), 401)
  const old = await narrow('invoices:read investigations:read'), held = { documents: [plain.id] }, waiting = await ask('document.file', held, old)
  const { id } = error(waiting).approval, path = '/agents/api/approvals/' + id
  const { revision, summary_sha256 } = (await h.send(path, undefined, session)).value.approval
  assert.equal((await h.send(path + '/approve', { revision, summary_sha256 }, session)).value.approval.state, 'executed')
  const kept = await h.db.prepare('SELECT result FROM agent_door_approvals WHERE id=?').bind(id).first('result')
  assert.ok(kept.includes('sha256') && !kept.includes('curl -') && !kept.includes('Bearer'))
  const again = await mcp('tools/call', { name: 'pantry.document.file', arguments: held, requestState: waiting.value.result.requestState }, old)
  assert.equal(error(again), undefined, JSON.stringify(error(again)))
  const [collected] = again.value.result.structuredContent.files
  keys.push(keyOf(collected))
  await save(collected)

  // Where the company holds customer records for a person, an agent without the grant that makes them routine cannot take the file instead.
  await adopt(holding('sensitive'))
  assert.match(error(await ask('document.file', { documents: [plain.id] }, await narrow('invoices:read'))).next, /Ask the owner for that grant/)
  assert.equal((await files([plain.id])).files.length, 1)

  // The owner withdraws the agent's access, gives it anew, and then stops agents.
  const withdrawn = await fresh()
  assert.equal(await status(withdrawn), 200)
  await adopt(holding('sensitive'), { revision: company.revision, revoked: { agents: [], consents: [company.consent] } })
  assert.equal(await status(withdrawn), 401)
  const renewed = await fresh(await accessToken(company, { consent: 'renewed-consent' }))
  assert.equal(await status(renewed), 200)
  await pair(true)
  assert.equal(await status(renewed), 401)

  // No key stands in any table, in full or in part.
  const { results: tables } = await h.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'pt_%' OR name LIKE 'agent_door%')").all()
  for (const { name } of tables) {
    const rows = JSON.stringify((await h.db.prepare(`SELECT * FROM ${name}`).all()).results)
    assert.ok(!rows.includes('/agent-file') && keys.every(k => !rows.includes(k.slice(0, 40))), name)
  }
}
