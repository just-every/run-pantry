// A real company's files are megabytes long. They go through the signed door
// whole, with and without a person's approval, and a file that cannot go is
// told the limit. Every file here is invented.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'

const error = r => r.value.error?.data ?? r.value.result?._meta?.['com.runeditrun/error']
const scan = size => { const bytes = randomBytes(size); return { sha256: createHash('sha256').update(bytes).digest('hex'), file: { fileName: 'scan.pdf', mediaType: 'application/pdf', base64: bytes.toString('base64') } } }

export async function doorFiles(t) {
  const { h, pair, adopt, mcp } = await businessInstallation(t, { entry: t.entry })
  await pair()
  await adopt(autonomousPolicy())
  let key = 0
  const ask = (name, args) => mcp('tools/call', { name: 'pantry.' + name, arguments: args })
  const run = async (name, args) => {
    const r = await ask(name, { ...args, idempotency_key: 'file-' + ++key })
    assert.equal(error(r)?.code, undefined, name + ' ' + JSON.stringify(error(r)))
    return r.value.result.structuredContent
  }
  const kept = id => h.db.prepare('SELECT size,sha256 FROM pt_documents WHERE linked_id=?').bind(id).first()
  await run('company.record', { legalName: 'Invented Scans LLC', entityType: 'partnership', state: 'NY', currency: 'USD', fiscalYearStart: 1, taxMethod: 'accrual', booksStart: '2026-11-01' })
  await run('chart.start', {})
  const { accounts } = (await ask('books.inspect', {})).value.result.structuredContent
  const supplier = (await run('contact.record', { kind: 'vendor', name: 'Invented Supplier' })).id
  const bill = (reference, amount, source) => ({ supplier, reference, billDate: '2026-11-03', lines: [{ accountId: accounts.find(a => a.code === '6100').id, amount, description: 'Rent' }], ...(source ? { source } : {}) })

  // Nobody has to approve: the largest document goes in one call and is kept exactly.
  const largest = scan(3_000_000), first = await run('bill.record', bill('BIG-1', '40'))
  assert.equal((await run('bill.document', { billId: first.id, ...largest.file })).evidence, 'attached')
  assert.deepEqual(await kept(first.id), { size: 3_000_000, sha256: largest.sha256 })

  // Too large for the tool, for one move and for one request: each answer gives the limit.
  const over = error(await ask('bill.document', { billId: first.id, ...scan(3_000_003).file, idempotency_key: 'over' }))
  assert.equal(over.code, 'invalid_arguments')
  assert.match(JSON.stringify(over), /at most 4,?000,?000 characters/)
  const files = { accounts: 'x'.repeat(6_900_000), trialBalance: 'x' }
  const moved = await ask('move_in.preview', { source: 'quickbooks-online', files, banks: [], stop: [] })
  assert.match(moved.value.result.structuredContent.problem, /^These files hold 6900001 characters together. A move takes up to 500000\./)
  const refused = await ask('move_in.preview', { source: 'quickbooks-online', files: { ...files, trialBalance: 'x'.repeat(1_600_000) }, banks: [], stop: [] })
  assert.equal(refused.status, 413)
  assert.deepEqual([error(refused).code, error(refused).max_bytes], ['body_too_large', 8_388_608])

  // A person must approve: the call waits with its file, runs once, then lets go of it.
  await adopt(heldPolicy())
  const large = error(await ask('bill.record', { ...bill('BIG-2', '50', scan(1_400_000).file), idempotency_key: 'held-over' }))
  assert.deepEqual([large.code, large.max_bytes], ['held_call_too_large', 1_800_000])
  const held = scan(1_300_000), args = { ...bill('BIG-3', '60', held.file), idempotency_key: 'held' }
  const hold = async sent => { const e = error(await ask('bill.record', sent)); assert.equal(e?.code, 'approval_required', JSON.stringify(e)); return e.approval.id }
  const saved = async id => JSON.parse(await h.db.prepare('SELECT saved FROM agent_door_approvals WHERE id=?').bind(id).first('saved'))
  const id = await hold(args)
  assert.equal((await saved(id)).args.source.base64, held.file.base64)
  const path = '/agents/api/approvals/' + id, session = { cookie: h.owner }
  const { revision, summary_sha256 } = (await h.send(path, undefined, session)).value.approval
  assert.equal((await h.send(path + '/approve', { revision, summary_sha256 }, session)).value.approval.state, 'executed')
  const done = (await ask('bill.record', args)).value.result.structuredContent
  assert.equal(done.evidence, 'attached')
  assert.deepEqual(await kept(done.id), { size: 1_300_000, sha256: held.sha256 })
  assert.equal((await saved(id)).args, undefined)

  // Nobody decides: the scheduled job lets go of the file once the request has expired.
  const waiting = await hold({ ...bill('BIG-4', '70', scan(1_300_000).file), idempotency_key: 'waiting' })
  await h.db.prepare("UPDATE agent_door_approvals SET saved=json_set(saved,'$.expires_at','2026-01-01T00:00:00.000Z') WHERE id=?").bind(waiting).run()
  await h.cron()
  assert.equal((await saved(waiting)).args, undefined)
}
