import test from 'node:test'
import assert from 'node:assert/strict'
import { runJourneys } from '../related-journeys.mjs'
import { at, books, harness } from './harness.mjs'
import { verifyCompanySetup } from './first-run-journey.mjs'

test('PAN-01 a business is set up with declared policies and each role is enforced by the server', async t => {
  const h = await harness(); t.after(() => h.close())
  const bea = await h.member('bea@example.test', 'bookkeeper'), vic = await h.member('vic@example.test', 'viewer')
  await h.command('entity.save', { legalName: 'X', entityType: 'single-member-llc', state: 'NY', fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01' }, bea, 403)
  await h.command('entity.save', { legalName: 'Juniper Lane Design LLC', entityType: 'single-member-llc', state: 'ZZ', fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01' }, h.owner, 400)
  const { acct } = await books(h)
  const e = (await h.view('state')).settings.entity
  assert.deepEqual([e.currency, e.book_basis, e.tax_method, e.state, e.fiscal_year_start], ['USD', 'accrual', 'cash', 'NY', 1])
  assert.match(e.policies, /Revenue recognized/)
  // Viewers read; they never write.
  assert.ok((await h.view('reports/trial-balance?to=2026-09-30&basis=accrual', vic)).balanced)
  await h.command('contact.save', { kind: 'customer', name: 'Cedar Studio' }, vic, 403)
  // Bookkeepers record but do not post, lock or administer.
  const draft = await h.command('journal.save-draft', { date: '2026-09-30', memo: 'Accrue fees', lines: [{ accountId: acct['6500'], debit: '250.00' }, { accountId: acct['3000'], credit: '250.00' }] }, bea)
  await h.command('journal.post', { id: draft.id, revision: draft.revision }, bea, 403)
  await h.command('period.lock', { period: '2026-09' }, bea, 403)
  await h.command('member.save', { email: 'x@example.test', name: 'x', role: 'accountant' }, bea, 403)
  // A removed role stops the very next request, on an otherwise valid session.
  await h.command('member.save', { email: 'bea@example.test', name: 'bea', role: 'bookkeeper', active: false })
  assert.equal((await h.send('/api/pantry/state', undefined, { cookie: bea })).status, 403)
  await h.command('contact.save', { kind: 'customer', name: 'Cedar Studio' }, bea, 403)
  // Signed out: nothing.
  assert.equal((await h.send('/api/pantry/state')).status, 401)
  assert.equal((await h.send('/api/pantry/command/contact.save', { kind: 'customer', name: 'Z' })).status, 401)
  // A cross-site write with a valid session is refused.
  assert.equal((await h.send('/api/pantry/command/contact.save', { kind: 'customer', name: 'Z' }, { cookie: h.owner, headers: { origin: 'https://attacker.example' } })).status, 403)
  await verifyCompanySetup(t)
})

test('PAN-02 a chart of accounts is configured and opening balances post only after review by a second person', async t => {
  const h = await harness(); t.after(() => h.close())
  const { acct } = await books(h)
  await h.command('chart.start', {}, h.owner, 409)
  const bea = await h.member('bea@example.test', 'bookkeeper'), ann = await h.member('ann@example.test', 'accountant', { canPost: true })
  await h.command('account.save', { code: '1300', name: 'Prepaid insurance', type: 'asset' }, bea)
  await h.command('account.save', { code: '1301', name: 'Second AR', type: 'asset', subtype: 'receivable' }, bea, 409)
  await h.command('account.save', { code: '1302', name: 'Bad', type: 'income', subtype: 'bank' }, bea, 400)
  await h.command('journal.save-draft', { date: '2025-12-31', memo: 'Opening', lines: [{ accountId: acct['1000'], debit: '100.00' }, { accountId: acct['3000'], credit: '99.00' }] }, bea, 400)
  await h.command('journal.save-draft', { date: '2025-12-31', memo: 'Opening', lines: [{ accountId: acct['1200'], debit: '100.00' }, { accountId: acct['3000'], credit: '100.00' }] }, bea, 400)
  const opening = await h.command('journal.save-draft', { date: '2025-12-31', memo: 'Opening balances reviewed with accountant', lines: [{ accountId: acct['1000'], debit: '10000.00' }, { accountId: acct['1500'], debit: '2500.00' }, { accountId: acct['3000'], credit: '12500.00' }] }, bea)
  let tb = await h.view('reports/trial-balance?to=2025-12-31&basis=accrual')
  assert.equal(tb.rows.length, 0, 'a draft is not in the ledger')
  await h.command('journal.post', { id: opening.id, revision: opening.revision }, bea, 403)
  const posted = await h.command('journal.post', { id: opening.id, revision: opening.revision }, ann)
  assert.equal(posted.posted_by, 'ann@example.test')
  tb = await h.view('reports/trial-balance?to=2025-12-31&basis=accrual')
  assert.equal(tb.debit, 1250000); assert.ok(tb.balanced)
  assert.equal(at(tb.rows, r => r.code === '1000').debitBalance, 1000000)
  const cash = at((await h.view('state')).accounts, a => a.code === '1000')
  await h.command('account.save', { id: cash.id, revision: cash.revision, code: '1000', name: 'Operating checking', type: 'liability' }, bea, 409)
})

test('PAN-03 customers, vendors and source documents are kept, with document bytes returned exactly', async t => {
  const h = await harness({r2Buckets:{PANTRY_DOCUMENTS:'synthetic-pantry-documents'}}); t.after(() => h.close())
  await books(h)
  const vic = await h.member('vic@example.test', 'viewer')
  const cedar = await h.command('contact.save', { kind: 'customer', name: 'Cedar Studio', email: 'Billing@Cedar.example', termsDays: 15 })
  assert.equal(cedar.email, 'billing@cedar.example')
  await h.command('contact.save', { kind: 'customer', name: 'Cedar Studio' }, h.owner, 409)
  const vendor = await h.command('contact.save', { kind: 'vendor', name: 'Cedar Studio' })
  await h.command('contact.save', { id: vendor.id, revision: 'stale', kind: 'vendor', name: 'Renamed' }, h.owner, 409)
  const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff, 0x10, 0x0a])
  const doc = await h.command('document.upload', { name: 'receipt.pdf', mediaType: 'application/pdf', base64: bytes.toString('base64'), note: 'Office chair' })
  assert.equal(doc.sha256, (await import('node:crypto')).createHash('sha256').update(bytes).digest('hex'))
  const r = await h.db.prepare('SELECT content FROM pt_documents WHERE id = ?').bind(doc.id).first()
  assert.equal(Buffer.from(r.content).length, 0, 'Verified originals release their D1 staging bytes')
  const original = await (await h.bucket('PANTRY_DOCUMENTS')).get('documents/' + doc.id)
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), bytes)
  const download = await fetch(`${h.origin}/api/pantry/documents/${doc.id}`, { headers: { cookie: vic } })
  assert.equal(download.status, 200)
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes)
  const reader=await h.command('integration.create',{name:'synthetic-pantry-988',scopes:['documents:read']})
  const scoped=await fetch(`${h.origin}/api/pantry/integration/v1/documents/${doc.id}`,{headers:{authorization:`Bearer ${reader.token}`}})
  assert.equal(scoped.status,200)
  assert.deepEqual(Buffer.from(await scoped.arrayBuffer()),bytes)

  assert.equal((await fetch(`${h.origin}/api/pantry/documents/${doc.id}`)).status, 401)
  const bucket=await h.bucket('PANTRY_DOCUMENTS'),objects=await bucket.list()
  assert.equal(objects.objects.length,1)
  const key=objects.objects[0].key
  assert.deepEqual(Buffer.from(await (await bucket.get(key)).arrayBuffer()),bytes)
  await bucket.put(key,Buffer.from('synthetic-pantry-986'))
  assert.equal((await h.send(`/api/pantry/documents/${doc.id}`,undefined,{cookie:vic})).status,500,'Corrupt object bytes are refused')
  // Main's custody model releases D1 staging after verified promotion. A
  // corrupt or missing committed original must stay refused until restored
  // from independent recovery bytes, rather than rebuilding an empty mirror.
  await bucket.put(key,bytes)
  await h.cron(Date.parse('2026-10-01T12:00:00Z'))
  assert.deepEqual(Buffer.from(await (await fetch(`${h.origin}/api/pantry/documents/${doc.id}`,{headers:{cookie:vic}})).arrayBuffer()),bytes,'Recovered objects retain their exact original bytes after Cron')
  await bucket.delete(key)
  assert.equal((await h.send(`/api/pantry/documents/${doc.id}`,undefined,{cookie:vic})).status,500,'Missing committed objects are refused')
  await bucket.put(key,bytes)
  await h.cron(Date.parse('2026-10-01T12:00:00Z'))
  assert.deepEqual(Buffer.from(await (await bucket.get(key)).arrayBuffer()),bytes,'Scheduled custody preserves the recovered object')
  // Link an unposted source to an erased enquiry: both the object and ordinary
  // download disappear, while the source hash remains in the books.
  const lead=await h.command('contact.save',{kind:'vendor',name:'synthetic-pantry-987'})
  const source=await h.command('document.upload',{name:'synthetic-pantry-987.txt',mediaType:'text/plain',base64:Buffer.from('synthetic-pantry-987').toString('base64')})
  const preview=await h.command('erasure.preview',{kind:'contact',id:lead.id})
  await h.command('erasure.execute',{kind:'contact',id:lead.id,fingerprint:preview.fingerprint,requester:'Synthetic requester',channel:'in-person',reason:'Remove obsolete enquiry',confirm:'ERASE'})
  assert.equal((await h.send(`/api/pantry/documents/${source.id}`,undefined,{cookie:h.owner})).status,410)
  const withdrawn=(await bucket.list()).objects.find(o=>o.key!==key)
  assert.ok(withdrawn)
  assert.equal(withdrawn.size,0,'Erasure leaves no original bytes in object storage')
  const late=await bucket.put(withdrawn.key,Buffer.from('synthetic-pantry-987'),{onlyIf:{etagDoesNotMatch:'*'}})
  assert.equal(late,null,'An upload that began before erasure cannot recreate personal bytes')
  assert.equal((await bucket.head(withdrawn.key)).size,0)
  assert.deepEqual((await bucket.list()).objects.filter(o=>o.size>0).map(o=>o.key),[key])

  await h.command('contact.save', { id: cedar.id, revision: cedar.revision, kind: 'customer', name: 'Cedar Studio', active: false })
  const acct = at((await h.view('state')).accounts, a => a.code === '4000')
  await h.command('invoice.save-draft', { customerId: cedar.id, issueDate: '2026-09-01', lines: [{ description: 'x', quantity: '1', rate: '10.00', accountId: acct.id, taxCode: 'exempt' }] }, h.owner, 400)
})

test('AUDIT-001 / PAN-10 Journal preserves approvals and evidence through the full 300-entry window', t => runJourneys(t, [
  ['AUDIT-001 / PAN-10 a journal entry posts balanced, approved by someone other than its preparer, for the exact version reviewed', journalApproval],
  ['PAN-10 Journal keeps ordered lines and evidence across the full 300-entry window', journalWindow],
]))

async function journalApproval(t) {
  const h = await harness(); t.after(() => h.close())
  const { acct } = await books(h)
  const bea = await h.member('bea@example.test', 'bookkeeper'), ann = await h.member('ann@example.test', 'accountant', { canPost: true })
  const doc = await h.command('document.upload', { name: 'accrual.txt', mediaType: 'text/plain', base64: Buffer.from('September legal work, $900').toString('base64') })
  let draft = await h.command('journal.save-draft', { date: '2026-09-30', memo: 'Accrue legal fees', documentId: doc.id, lines: [{ accountId: acct['6500'], debit: '900.00' }, { accountId: acct['3000'], credit: '900.00' }] }, bea)
  const reviewed = draft.revision
  draft = await h.command('journal.save-draft', { id: draft.id, revision: draft.revision, date: '2026-09-30', memo: 'Accrue legal fees', documentId: doc.id, lines: [{ accountId: acct['6500'], debit: '950.00' }, { accountId: acct['3000'], credit: '950.00' }] }, bea)
  await h.command('journal.post', { id: draft.id, revision: reviewed }, ann, 409)
  const posted = await h.command('journal.post', { id: draft.id, revision: draft.revision }, ann)
  assert.equal(posted.status, 'posted'); assert.equal(posted.prepared_by, 'bea@example.test'); assert.equal(posted.posted_by, 'ann@example.test'); assert.equal(posted.document_id, doc.id)
  const approvals = (await h.view('activity')).approvals.filter(a => a.subject_id === draft.id)
  assert.deepEqual(approvals.map(a => [a.actor_email, a.action, a.subject_revision]), [['ann@example.test', 'post', draft.revision]])
  // Posted lines are immutable in the database itself, not only in the API.
  await assert.rejects(h.db.prepare('UPDATE pt_journal_lines SET debit_cents = 1 WHERE entry_id = ?').bind(draft.id).run(), /PANTRY_POSTED_IMMUTABLE/)
  await assert.rejects(h.db.prepare('DELETE FROM pt_journal_entries WHERE id = ?').bind(draft.id).run(), /PANTRY_POSTED_IMMUTABLE/)
  // An agent token is not a session: the command door stays shut.
  const agent = await h.agent()
  assert.equal((await h.send('/api/pantry/command/journal.post', { id: draft.id }, { headers: { authorization: `Bearer ${agent.token}` } })).status, 401)

  // The history covers the exact revisions before and after a draft edit, and
  // the posting points to the approval of the version the accountant reviewed.
  const history = await h.view(`activity?record=${draft.id}`)
  const edit = at(history.audit, a => a.action === 'journal.edit'), posting = at(history.audit, a => a.action === 'journal.post')
  const difference = JSON.parse(edit.detail)
  assert.equal(edit.subject_revision, draft.revision)
  assert.deepEqual([difference.before.revision, difference.before.lines[0].debit, difference.after.revision, difference.after.lines[0].debit], [reviewed, 90000, draft.revision, 95000])
  assert.equal(posting.subject_revision, posted.revision)
  assert.equal(posting.approval_id, approvals[0].id)
  assert.equal(posting.approval.subject_revision, draft.revision)
  assert.equal(posting.approval.actor_email, 'ann@example.test')
  const today = posting.at.slice(0, 10)
  const filtered = await h.view(`activity?${new URLSearchParams({ person: 'ann@example.test', record: draft.id, from: today, to: today })}`)
  assert.deepEqual(filtered.audit.map(a => a.id), [posting.id])
  assert.equal((await h.view(`activity?record=${draft.id}&person=bea%40example.test`)).audit.length, 2)
  assert.equal((await h.view(`activity?record=${draft.id}&to=2000-01-01`)).audit.length, 0)
  await h.view('activity?from=2026-10-02&to=2026-10-01', h.owner, 400)
  await assert.rejects(h.db.prepare("UPDATE pt_audit SET action = 'hidden' WHERE id = ?").bind(posting.id).run(), /PANTRY_AUDIT_IMMUTABLE/)
  await assert.rejects(h.db.prepare('DELETE FROM pt_audit WHERE id = ?').bind(posting.id).run(), /PANTRY_AUDIT_IMMUTABLE/)
  await assert.rejects(h.db.prepare("UPDATE pt_approvals SET note = 'changed' WHERE id = ?").bind(approvals[0].id).run(), /PANTRY_AUDIT_IMMUTABLE/)

  const business = (await h.view('state')).settings.entity
  const revisedBusiness = await h.command('entity.save', { revision: business.revision, legalName: business.legal_name, entityType: business.entity_type, state: business.state, fiscalYearStart: business.fiscal_year_start, taxMethod: business.tax_method, booksStart: business.books_start, policies: 'Recognize revenue when invoiced; accountant reviews exceptions.' })
  const settingsEvent = at((await h.view('activity?kind=entity&record=1')).audit, a => a.action === 'entity.update')
  const settingsDifference = JSON.parse(settingsEvent.detail)
  assert.equal(settingsEvent.subject_revision, revisedBusiness.revision)
  assert.equal(settingsDifference.before.policies, business.policies)
  assert.equal(settingsDifference.after.policies, revisedBusiness.policies)

  // Agent preparation and the human approval are separate, connected events.
  const proposed = await agent.call('proposals', { kind: 'journal', summary: 'Accrue documented legal work', payload: { date: '2026-09-30', memo: 'Agent-prepared legal accrual', documentId: doc.id, passages: ['September legal work, $900'], lines: [{ accountId: acct['6500'], debit: '900.00' }, { accountId: acct['3000'], credit: '900.00' }] } })
  const preview = await h.command('proposal.preview', { id: proposed.id, revision: proposed.revision }, ann)
  const decided = await h.command('proposal.decide', { id: proposed.id, revision: proposed.revision, decision: 'approve', previewToken: preview.effects.token }, ann)
  const agentEvent = at((await h.view(`activity?record=${proposed.id}`)).audit, a => a.action === 'proposal.file')
  assert.equal(agentEvent.actor_kind, 'agent'); assert.equal(agentEvent.subject_revision, proposed.revision)
  const agentPosting = at((await h.view(`activity?record=${decided.result_id}`)).audit, a => a.action === 'journal.post')
  assert.equal(agentPosting.actor_email, 'ann@example.test')
  assert.equal(agentPosting.approval.subject_id, proposed.id)
  assert.equal(agentPosting.approval.subject_revision, proposed.revision)

  // A standing bank rule retains its author and exact rule revision as the
  // authority behind the posting; it cannot masquerade as manual approval.
  const { rule } = await h.command('bank-rule.save', { name: 'Routine bank fee', payee: 'AUDIT BANK FEE', direction: 'out', accountId: acct['6500'] })
  const bank = await h.command('bank-account.save', { name: 'Audit checking', institution: 'Test bank', accountId: acct['1000'], numberLast4: '2847', routing: '', openingDate: '2026-08-31', openingBalance: '100.00' })
  await h.command('statement.import', { bankAccountId: bank.id, fileName: 'audit-september.csv', content: 'Date,Description,Amount\n09/30/2026,AUDIT BANK FEE,-5.00\n', opening: '100.00', closing: '95.00', start: '2026-09-01', end: '2026-09-30', confirmLast4: '2847' })
  const ruleEvent = at((await h.view('activity')).audit, a => a.action === 'bank-rule.file')
  assert.equal(ruleEvent.origin_kind, 'rule')
  assert.deepEqual([ruleEvent.authority_kind, ruleEvent.authority_id, ruleEvent.authority_revision], ['bank-rule', rule.id, rule.revision])
  assert.equal(ruleEvent.approval_id, null)
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM pt_audit_before').first()).n, 0, 'no transaction snapshot is left outside immutable history')
  assert.ok((await h.view('activity')).audit.every(e => e.subject_revision), 'every new write has its record or stored history revision')
}

async function journalWindow(t) {
  const h = await harness(); t.after(h.close)
  const { acct } = await books(h)
  const journal = async () => (await h.view('journal')).entries
  assert.deepEqual(await journal(), [])
  const doc = await h.command('document.upload', { name: 'accrual.txt', mediaType: 'text/plain', base64: Buffer.from('Second accrual').toString('base64') })
  const posted = []
  for (let i = 1; i <= 300; i++) {
    const draft = await h.command('journal.save-draft', { date: '2026-09-30', memo: 'Accrual ' + i, documentId: i === 2 ? doc.id : null,
      lines: [{ accountId: acct['6500'], debit: String(i) }, { accountId: acct['3000'], credit: String(i) }] })
    posted.push(await h.command('journal.post', { id: draft.id, revision: draft.revision }))
    if (i === 100 || i === 101) assert.equal((await journal()).length, i)
  }
  const entryId = posted[1].id
  await h.command('journal.review-note', { entryId, note: 'Check accrual' })
  const { notes } = await h.command('journal.review-note', { entryId, note: 'Evidence verified' })
  const full = await journal()
  const amounts = e => e.lines.map(l => [l.entry_id, l.line_no, l.account_code, l.debit_cents, l.credit_cents])
  assert.deepEqual(full.map(e => e.id), posted.toReversed().map(e => e.id))
  assert.deepEqual(full.map(amounts), posted.toReversed().map(amounts))

  // An earlier draft comes first, leaving the second posting last in view.
  const draft = await h.command('journal.save-draft', { date: '2026-09-01', memo: 'Pending accrual',
    lines: [{ accountId: acct['6500'], debit: '301' }, { accountId: acct['3000'], credit: '301' }] })
  const entries = await journal()
  assert.equal(entries[0].id, draft.id)
  assert.deepEqual(amounts(entries[0]), amounts(draft))
  assert.deepEqual(entries.slice(1), full.slice(0, -1))
  assert.deepEqual(entries.at(-1).notes, notes)
  assert.deepEqual(entries.at(-1).documents.map(d => d.id), [doc.id])
  await h.restart()
  assert.deepEqual(await journal(), entries)
}

test('PAN-11 a posted entry is corrected by a linked reversal and its history survives', async t => {
  const h = await harness(); t.after(() => h.close())
  const { acct } = await books(h)
  const draft = await h.command('journal.save-draft', { date: '2026-09-10', memo: 'Equipment bought', lines: [{ accountId: acct['1500'], debit: '1200.00' }, { accountId: acct['3000'], credit: '1200.00' }] })
  const original = await h.command('journal.post', { id: draft.id, revision: draft.revision })
  await h.command('journal.reverse', { id: original.id, date: '2026-09-01', memo: 'Too early' }, h.owner, 400)
  const reversal = await h.command('journal.reverse', { id: original.id, date: '2026-09-12', memo: 'Recorded against the wrong account' })
  assert.equal(reversal.reverses_id, original.id)
  assert.deepEqual(reversal.lines.map(l => [l.account_code, l.debit_cents, l.credit_cents]), [['1500', 0, 120000], ['3000', 120000, 0]])
  const entries = (await h.view('journal')).entries
  const kept = at(entries, e => e.id === original.id)
  assert.equal(kept.reversed_by_id, reversal.id); assert.equal(kept.status, 'posted'); assert.equal(kept.lines[0].debit_cents, 120000)
  await h.command('journal.reverse', { id: original.id, date: '2026-09-12' }, h.owner, 409)
  const tb = await h.view('reports/trial-balance?to=2026-09-30&basis=accrual')
  assert.equal(tb.rows.length, 0, 'the pair nets to nothing')
  const gl = await h.view(`reports/general-ledger?from=2026-09-01&to=2026-09-30&account=${acct['1500']}&basis=accrual`)
  assert.equal(gl.accounts[0].rows.length, 2, 'both entries stay in the ledger')
})

test('ACCT-003 an accountant reclassifies 40 lines by linked correcting entries, writes off small balances in bulk, leaves review notes and sees what changed since their review and who changed it', async t => {
  const h = await harness(); t.after(() => h.close())
  const { acct } = await books(h)
  const ann = await h.member('ann@example.test', 'accountant', { canPost: true })
  const post = async (date, amount, memo) => { const d = await h.command('journal.save-draft', { date, memo, lines: [{ accountId: acct['6300'], debit: amount }, { accountId: acct['3000'], credit: amount }] }); return h.command('journal.post', { id: d.id, revision: d.revision }) }
  const august = await post('2026-08-20', '5.00', 'August printer paper')
  const originals = []
  for (let i = 0; i < 40; i++) originals.push(await post(`2026-09-${String(1 + (i % 28)).padStart(2, '0')}`, `${10 + i}.00`, `Design tool seat ${i + 1}`))
  const close = await h.command('close.tasks', { period: '2026-08' })
  for (const task of close.tasks) await h.command('close.task', { id: task.id, revision: task.revision, done: true })
  await h.command('period.lock', { period: '2026-08' })
  const officeLines = originals.map(e => at(e.lines, l => l.account_id === acct['6300']).id)
  const r = await h.command('journal.reclassify', { lineIds: officeLines, toAccountId: acct['6200'], memo: 'Software subscriptions booked to office supplies' }, ann)
  assert.equal(r.reclassified.length, 40)
  const journal = (await h.view('journal')).entries, byId = new Map(journal.map(e => [e.id, e]))
  for (const [i, original] of originals.entries()) {
    const link = at(r.reclassified, x => x.original_entry_id === original.id), fix = byId.get(link.correcting_entry_id)
    assert.deepEqual([fix.status, fix.source_id, fix.entry_date, fix.posted_by], ['posted', original.id, original.entry_date, 'ann@example.test'])
    assert.deepEqual(fix.lines.map(l => [l.account_id, l.debit_cents, l.credit_cents]), [[acct['6200'], (10 + i) * 100, 0], [acct['6300'], 0, (10 + i) * 100]])
    const kept = byId.get(original.id)
    assert.deepEqual([kept.status, kept.reversed_by_id, kept.lines.map(l => [l.account_id, l.debit_cents, l.credit_cents])], ['posted', null, original.lines.map(l => [l.account_id, l.debit_cents, l.credit_cents])], 'the original is unchanged')
    assert.equal(at(kept.lines, l => l.account_id === acct['6300']).reclassified_by, fix.id)
  }
  const tb = Object.fromEntries((await h.view('reports/trial-balance?to=2026-09-30')).rows.map(x => [x.code, x.net]))
  assert.deepEqual([tb['6300'], tb['6200']], [500, Array.from({ length: 40 }, (_, i) => (10 + i) * 100).reduce((a, b) => a + b)])
  assert.match((await h.command('journal.reclassify', { lineIds: [at(august.lines, l => l.account_id === acct['6300']).id], toAccountId: acct['6200'] }, ann, 409)).error, /locked/)
  assert.match((await h.command('journal.reclassify', { lineIds: [officeLines[0]], toAccountId: acct['6100'] }, ann, 409)).error, /already reclassified/)
  await h.command('journal.reclassify', { lineIds: [at(august.lines, l => l.account_id === acct['3000']).id], toAccountId: acct['1200'] }, ann, 400)
  await h.command('journal.reclassify', { lineIds: [officeLines[1]], toAccountId: acct['6200'] }, await h.member('bea@example.test', 'bookkeeper'), 403)
  // Review notes and changes since the accountant's last review, with their authors.
  await h.command('journal.review-note', { entryId: originals[3].id, note: 'Confirm this seat was cancelled in October.' }, ann)
  assert.deepEqual(at((await h.view('journal')).entries, e => e.id === originals[3].id).notes.map(n => [n.author, n.note]), [['ann@example.test', 'Confirm this seat was cancelled in October.']])
  let review = await h.command('review.mark', {}, ann)
  assert.ok(review.reviewedAt); assert.deepEqual(review.changes, [])
  const draft = await h.command('journal.save-draft', { date: '2026-09-30', memo: 'Accrued design contractor', lines: [{ accountId: acct['6000'], debit: '300.00' }, { accountId: acct['3000'], credit: '300.00' }] })
  await h.command('journal.save-draft', { id: draft.id, revision: draft.revision, date: '2026-09-30', memo: 'Accrued design contractor', lines: [{ accountId: acct['6000'], debit: '350.00' }, { accountId: acct['3000'], credit: '350.00' }] })
  review = await h.view('review', ann)
  assert.deepEqual(review.changes.map(c => [c.action, c.actor_email, c.subject_id, c.entry_memo]), [['journal.edit', 'owner@example.test', draft.id, 'Accrued design contractor'], ['journal.draft', 'owner@example.test', draft.id, 'Accrued design contractor']])
  assert.deepEqual([review.reclassifications[0].lines, review.reclassifications[0].created_by, review.reclassifications[0].to_code], [40, 'ann@example.test', '6200'])
  assert.deepEqual((await h.view('review')).changes.length > 2, true, 'the owner has not reviewed, so everything is listed for them')
  // Small balances are written off in bulk by credits applied to each item; larger ones stay open.
  const bank = await h.command('bank-account.save', { name: 'Operating checking', institution: 'Chase', accountId: acct['1000'], numberLast4: '4821', openingDate: '2026-08-31', openingBalance: '0.00' })
  const badDebts = await h.command('account.save', { code: '6950', name: 'Bad debts', type: 'expense' })
  const customer = await h.command('contact.save', { kind: 'customer', name: 'Cedar Studio', termsDays: 30 }), vendor = await h.command('contact.save', { kind: 'vendor', name: 'Harbor Print', termsDays: 30 })
  const invoices = []
  for (const [rate, paid] of [['100.00', '99.60'], ['200.00', '198.00'], ['300.00', '270.00']]) {
    const d = await h.command('invoice.save-draft', { customerId: customer.id, destinationState: 'NJ', issueDate: '2026-09-10', lines: [{ description: 'Design', quantity: '1', rate, accountId: acct['4000'], taxCode: 'exempt' }] })
    const inv = await h.command('invoice.issue', { id: (await h.command('invoice.approve', { id: d.id, revision: d.revision })).id })
    await h.command('payment.record', { direction: 'received', contactId: customer.id, date: '2026-09-20', amount: paid, bankAccountId: bank.id, method: 'ach', reference: `ACH ${inv.number}`, allocations: [{ targetId: inv.id, amount: paid }] })
    invoices.push(inv)
  }
  const bill = await h.command('bill.save', { vendorId: vendor.id, reference: 'HP-77', billDate: '2026-09-05', lines: [{ description: 'Printing', accountId: acct['6300'], amount: '80.00' }], post: true })
  await h.command('payment.record', { direction: 'paid', contactId: vendor.id, date: '2026-09-15', amount: '79.25', bankAccountId: bank.id, method: 'check', reference: 'CHK 1001', allocations: [{ targetId: bill.id, amount: '79.25' }] })
  assert.deepEqual((await h.view('write-offs/candidates?kind=invoice&ceiling=5.00', ann)).items.map(i => [i.reference, i.open]), [[invoices[0].number, 40], [invoices[1].number, 200]])
  await h.command('write-off.bulk', { kind: 'invoice', ceiling: '5.00', accountId: acct['3000'], date: '2026-09-30' }, ann, 400)
  // The owner's per-item limit caps every batch; a write-off is a bad debt, not a return, so sales tax and nexus figures keep the sale.
  await h.command('write-off.limit', { limit: '1.00' })
  assert.match((await h.command('write-off.bulk', { kind: 'invoice', ceiling: '5.00', accountId: badDebts.id, date: '2026-09-30' }, ann, 403)).error, /write-off limit is \$1\.00.*INVOICE-008/)
  await h.command('write-off.limit', { limit: '1000.00' }, ann, 403)
  await h.command('write-off.limit', { limit: '100.00' })
  const taxFigures = async () => { const a = await h.view('reports/sales-tax?from=2026-09-01&to=2026-09-30&basis=accrual'), c = await h.view('reports/sales-tax?from=2026-09-01&to=2026-09-30&basis=cash'); return [a.exempt, c.exempt, c.totals.collected, c.ledger.ties] }
  const nexusNJ = async () => { const s = (await h.view('sales-tax/nexus')).states.find(x => x.state === 'NJ'); return [s.windows.at(-1).sales, s.windows.at(-1).transactions] }
  const before = [await taxFigures(), await nexusNJ()]
  assert.deepEqual(before[1], [60000, 3])
  const wo = await h.command('write-off.bulk', { kind: 'invoice', ceiling: '5.00', accountId: badDebts.id, date: '2026-09-30' }, ann)
  assert.deepEqual([await taxFigures(), await nexusNJ()], before, 'write-off credits never reduce sales-tax or nexus sales')
  assert.deepEqual(wo.items.map(i => [i.reference, i.amount]), [[invoices[0].number, 40], [invoices[1].number, 200]])
  const sales = await h.view('sales')
  assert.deepEqual(invoices.map(i => at(sales.invoices, x => x.id === i.id).open_cents), [0, 0, 3000], 'the $30 balance stays open')
  const credits = sales.invoices.filter(x => x.kind === 'credit' && x.memo.startsWith('Write-off'))
  assert.deepEqual(credits.map(x => [x.credit_for, x.total_cents, x.status]).sort(), [[invoices[0].id, 40, 'issued'], [invoices[1].id, 200, 'issued']].sort())
  const vendorWo = await h.command('write-off.bulk', { kind: 'bill', ceiling: '1.00', accountId: acct['6300'], date: '2026-09-30' }, ann)
  assert.deepEqual((await h.view('review')).writeOffs.map(w => [w.kind, w.by, w.count, w.total, w.account]), [['bill', 'ann@example.test', 1, 75, '6300 Office supplies'], ['invoice', 'ann@example.test', 2, 240, '6950 Bad debts']], 'the owner sees every batch with its count and total')
  assert.deepEqual(vendorWo.items.map(i => [i.reference, i.amount]), [['HP-77', 75]])
  assert.equal(at((await h.view('sales')).bills, x => x.id === bill.id).open_cents, 0)
  const after = Object.fromEntries((await h.view('reports/trial-balance?to=2026-09-30&basis=accrual')).rows.map(x => [x.code, x.net]))
  assert.deepEqual([after['6950'], after['1200'], after['2000'] ?? 0], [240, 3000, 0], 'bad debts carry the written-off receivables; receivables and payables hold only what stays open')
  const cash = Object.fromEntries((await h.view('reports/trial-balance?to=2026-09-30&basis=cash')).rows.map(x => [x.code, x.net]))
  assert.deepEqual([cash['6950'], cash['4000'] + cash['6950']], [240, -(9960 + 19800 + 27000)], 'on the cash basis the written-off share and its write-off net to nothing, like any credit')
  await h.command('write-off.bulk', { kind: 'invoice', ceiling: '5.00', accountId: badDebts.id, date: '2026-09-30' }, ann, 409)
  await h.command('write-off.bulk', { kind: 'invoice', ceiling: '50.00', accountId: badDebts.id, date: '2026-08-31' }, ann, 409)
  await h.command('write-off.bulk', { kind: 'invoice', ceiling: '50.00', accountId: badDebts.id, date: '2026-09-30' }, await h.member('cy@example.test', 'bookkeeper'), 403)
})

test('ACCESS-001 narrower roles, amount approval routing, bank privacy and time-to-invoice obey every native and shared door', async t => {
  const h = await harness(); t.after(() => h.close())
  const { access001Journey } = await import('./access001-journey.mjs')
  await access001Journey(h)
})

test('SALES-001 receipt doors enforce current posting grants and installation boundaries', async t => {
  const h = await harness()
  t.after(() => h.close())
  const { acct } = await books(h)
  const clerk = await h.member('record-only@example.test', 'bookkeeper')
  const accountant = await h.member('poster@example.test', 'accountant', { canPost: true })
  const scoped = await h.member('bank-scoped@example.test', 'accountant', { canPost: true, bankAccounts: [] })
  const viewer = await h.member('receipts-viewer@example.test', 'viewer')
  const item = await h.command('item.save', { name: 'Counter service', kind: 'service', rate: '15', accountId: acct['4000'], taxCategory: 'non-taxable' })
  const input = { requestId: crypto.randomUUID(), date: '2026-10-01', method: 'cash', lines: [{ itemId: item.id, quantity: '1' }] }
  for (const person of [clerk, scoped, viewer]) {
    await h.command('sales-receipt.preview', input, person, 403)
    await h.command('sales-receipt.record', input, person, 403)
  }
  const calls = await Promise.all([h.command('sales-receipt.record', input, accountant), h.command('sales-receipt.record', input, accountant)])
  assert.deepEqual(calls[0], calls[1])
  const [receipt] = (await h.view('sales-receipts', viewer)).receipts
  assert.equal(receipt.id, calls[0].id)
  assert.equal((await h.view('journal')).entries.length, 1)
  await h.view('sales-receipts', scoped, 403)
  const pdf = 'sales-receipts/' + receipt.id + '/pdf'
  assert.equal((await h.send('/api/pantry/' + pdf, undefined, { cookie: viewer })).status, 200)
  await h.view(pdf, scoped, 403)
  await h.command('member.save', { email: 'poster@example.test', name: 'Poster', role: 'accountant', canPost: false })
  await h.command('sales-receipt.record', input, accountant, 403)
  const other = await harness()
  t.after(() => other.close())
  assert.deepEqual(await other.view('sales-receipts'), { receipts: [], deposits: [] })
  await other.view(pdf, other.owner, 404)
})

import { dimensionsJourney } from './dimensions-journey.mjs'
test('DIM-001 native catalogue, required line coding, tied statement columns and project profitability', dimensionsJourney)

import {dimensionRecoding} from './dimension-recoding.mjs'
test('DIM-001 linked document recoding follows settlement dates, future payments, returns and atomic concurrent refusals',dimensionRecoding)

import {dimensionGenerated} from './dimension-generated.mjs'
test('DIM-001 generated controls, advances, checks, recognition and mixed feed postings retain source dimensions atomically',dimensionGenerated)
