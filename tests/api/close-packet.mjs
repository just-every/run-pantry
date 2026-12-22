import { withheld } from './agent-wire.mjs'
import { noticed, revokedApproval } from './agent-outcomes.mjs'
import assert from 'node:assert/strict'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { approvalPolicy, decide, error, month, result } from './close-routine.mjs'

const period = '2026-05'
const scope = 'close:packet'
const act = { sub: 'packet-manager', name: 'Synthetic close manager', specialist: 'manager' }
const broadScopes = 'close:read close:task close:routine journals:read'
const denied = response => {
  withheld(response, 'native_denied')
}
const ungranted = response => {
  assert.equal(response.status, 403)
  assert.equal(error(response)?.code, 'insufficient_scope')
  assert.equal(response.value.result, undefined)
}

async function setup(t, options) {
  const book = await month(t, options)
  const { h, report: { packet }, company, call } = book
  const target = { period: options?.period ?? period, packetId: packet.id }
  const grant = await accessToken(company, { act, scope })
  const broad = await accessToken(company, { act, scope: broadScopes, consent: 'separate-broad-consent' })
  const share = () => h.command('proposal.decide', { id: packet.id, revision: packet.revision, delegatePacket: true })
  const read = (fields = {}, bearer = grant) => call('close.packet.inspect', { ...target, ...fields }, bearer)
  const check = ({ id, revision, evidence, entries }) => ({ ...target, id, revision, evidence, entryId: entries[0] })
  const write = (check, idempotency_key, bearer = grant) => call('close.packet.record', { check, idempotency_key }, bearer)
  return { ...book, packet, target, act, grant, broad, share, read, check, write }
}

export { setup as packetBook }

async function boundaries(t) {
  const { h, mcp, call, post, current, packet, approve, inspect, record, close, audit, grant, broad, read, write, target } = await setup(t)
  const metadata = await h.send('/.well-known/oauth-protected-resource/mcp')
  assert.ok(metadata.value.scopes_supported.includes(scope))
  const discover = async bearer => (await mcp('tools/list', {}, bearer)).value.result.tools
  const tools = await discover(grant)
  assert.deepEqual(tools.map(t => [t.name, t._meta['com.runeditrun/scope'], t.annotations.readOnlyHint]), [
    ['pantry.close.packet.inspect', scope, true], ['pantry.close.packet.record', scope, false],
  ])
  assert.deepEqual((await mcp('resources/templates/list', {}, grant)).value.result.resourceTemplates, [])
  assert.deepEqual((await discover(broad)).map(t => t.name), ['pantry.close.inspect', 'pantry.close.routine', 'pantry.close.task'])
  ungranted(await read({}, broad))
  denied(await read())
  const outside = await post('2026-06-12', '73')
  for (const entry of [current, outside]) {
    const uri = 'pantry://journal/' + entry.id
    ungranted(await mcp('resources/read', { uri }, grant))
    const journal = await mcp('resources/read', { uri }, broad)
    assert.equal(JSON.parse(journal.value.result.contents[0].text).record.id, entry.id)
  }
  await h.command('close.tasks', { period, title: 'Private ordinary review' })
  const [ordinary] = (await inspect(broad)).tasks
  const edit = { id: ordinary.id, revision: ordinary.revision, done: true, note: 'Checked manually', idempotency_key: 'ordinary' }
  for (const [name, args] of [
    ['close.inspect', { period }], ['close.task', edit], ['close.prepare', { period, idempotency_key: 'prepare' }],
    ['books.inspect', {}], ['report.inspect', { report: 'profit-and-loss', line: 'net-income', basis: 'cash', from: '2026-05-01', to: '2026-05-31' }],
    ['period.lock', { period, idempotency_key: 'lock' }],
  ]) ungranted(await call(name, args, grant))
  assert.equal((await close()).tasks[0].status, 'open')
  result(await call('close.task', edit, broad))
  assert.equal((await close()).tasks[0].status, 'done')

  // The earlier decision shape leaves otherwise valid routine grants intact.
  // Even a manager who learns every field from a broad reader cannot opt it in.
  await approve(packet)
  await h.restart()
  const task = (await inspect(broad)).tasks.find(t => t.routine)
  const args = { ...target, id: task.id, revision: task.revision, entryId: current.id, evidence: task.routine.evidence }
  denied(await read())
  denied(await write(args, 'unshared'))
  await h.command('proposal.decide', { id: packet.id, revision: packet.revision, delegatePacket: true }, undefined, 409)
  denied(await read())
  const old = { period, id: task.id, revision: task.revision, evidence: args.evidence,
    entryId: current.id, note: 'Checked the schedules.', idempotency_key: 'ordinary-grants' }
  ungranted(await record(old, grant))
  assert.equal((await audit()).length, 0)
  assert.equal(result(await record(old, broad)).status, 'done')
  assert.equal((await audit()).length, 1)
}

async function review(t) {
  const { h, company, agent, mcp, call, adopt, pair, post, prior, current, packet, share, close, audit,
    grant, broad, read, check, write, target } = await setup(t)
  const unrelated = await post('2026-06-15', '91')
  await h.command('close.tasks', { period, title: 'Private ordinary review' })
  await share()
  const state = await close()
  const ordinary = state.tasks.find(t => !t.judgment_kind)
  const response = await read()
  const visible = result(response)
  assert.deepEqual(response.value.result.content, [{ type: 'text', text: JSON.stringify(visible) }])
  assert.equal(response.value.result._meta['com.runeditrun/untrusted'], true)
  assert.deepEqual(visible.findings.map(f => f.kind), ['estimates', 'materiality', 'reclassification', 'reopening'])
  const acct = Object.fromEntries((await h.view('state')).accounts.map(a => [a.code, a.id]))
  assert.deepEqual(visible, {
    findings: state.tasks.filter(t => t.judgment_kind).map(t => ({
      id: t.id, revision: t.revision, kind: t.judgment_kind, evidence: t.routine.evidence, fact: t.routine.fact,
      entries: [current.id], priorEntries: ['materiality', 'reclassification'].includes(t.judgment_kind) ? [prior.id] : [],
    })),
    citations: [[prior.id, '2026-04-10'], [current.id, '2026-05-10']].map(([id, date]) => ({
      id, date, support: 'document', currency: 'USD', lines: [
        { accountId: acct['6100'], debitCents: 2500, creditCents: 0 },
        { accountId: acct['3000'], debitCents: 0, creditCents: 2500 },
      ],
    })),
  })
  assert.equal(response.value.result._meta['com.runeditrun/decision'].classes[0].facts.measure, 10)
  assert.deepEqual(result(noticed(await call('close.packet.inspect', { ...target, entryId: unrelated.id, includeNotes: true }), 'entryId', 'includeNotes')), visible)
  const [estimates, comparison, coding] = visible.findings
  const args = check(comparison)
  ungranted(await write(args, 'old-consent', broad))
  for (const fields of [{ period: '2026-04' }, { packetId: 'another-packet' }]) {
    denied(await read(fields))
    denied(await write({ ...args, ...fields }, 'wrong-' + Object.keys(fields)[0]))
  }
  denied(await write({ ...args, id: ordinary.id, revision: ordinary.revision }, 'ordinary'))
  denied(await write({ ...args, revision: coding.revision }, 'revision'))
  for (const entryId of [prior.id, unrelated.id]) {
    assert.equal(error(await write({ ...args, entryId }, entryId)).code, 'books_conflict')
  }
  assert.equal(error(await write({ ...args, evidence: coding.evidence }, 'substitute')).code, 'books_conflict')
  assert.equal(error(await write({ ...args, note: 'Change estimate' }, 'note')).code, 'invalid_arguments')
  assert.equal(error(await write([args, args], 'batch')).code, 'invalid_arguments')
  assert.equal((await audit()).length, 0)
  assert.deepEqual((await close()).tasks, state.tasks)

  await adopt(approvalPolicy())
  const pending = await write(args, 'compare')
  assert.equal(error(pending).code, 'approval_required')
  assert.equal((await audit()).length, 0)
  const later = await agent.call('proposals', { kind: 'variance-note', summary: 'Private June proposal',
    payload: { period: '2026-06', citations: [current.id], body: 'Compare June to May.' } })
  await h.restart()
  assert.equal((await decide(h, pending, 'approve')).state, 'executed')
  const receipt = result(await write(args, 'compare'))
  assert.deepEqual(receipt, { id: args.id, revision: (await close()).tasks.find(t => t.id === args.id).revision, status: 'done' })
  await h.restart()
  assert.deepEqual(result(await write(args, 'compare')), receipt)
  ungranted(await write(args, 'compare', broad))
  assert.equal(error(await write(check(estimates), 'compare')).code, 'idempotency_conflict')
  const events = await audit()
  assert.equal(events.length, 1)
  const detail = JSON.parse(events[0].detail)
  assert.equal(events[0].actor_email, 'agent:' + act.sub)
  assert.deepEqual([detail.scope, detail.proposal, detail.reviewedRevision, detail.evidence, detail.entryId, detail.note],
    [scope, packet.id, args.revision, args.evidence, current.id, comparison.fact])
  assert.deepEqual(detail.business.approvers, [detail.business.sponsor])
  assert.equal(detail.business.policySequence, company.seq)
  assert.equal((await agent.call('proposals/' + later.id)).status, 'proposed')
  const waiting = await write(check(estimates), 'withdraw')
  assert.equal(error(waiting).code, 'approval_required')
  await adopt(autonomousPolicy(), { revoked: { agents: [], consents: [company.consent] } })
  await h.restart()
  assert.equal((await decide(h, waiting, 'approve', revokedApproval.status)).code, revokedApproval.code)
  for (const r of [await read(), await write(args, 'compare'), await write(check(estimates), 'withdraw'),
    await mcp('tools/list', {}, grant)]) assert.equal(r.status, 401)
  const renewed = await accessToken(company, { act, scope, consent: 'new-packet-consent' })
  assert.deepEqual(result(await read({}, renewed)).findings.map(f => f.kind), ['estimates', 'reclassification', 'reopening'])
  await pair(true)
  assert.equal((await read({}, renewed)).status, 401)
  assert.equal((await write(check(estimates), 'stopped', renewed)).status, 401)
  assert.equal((await audit()).length, 1)
  const after = await close()
  assert.equal(after.status, 'open')
  assert.deepEqual(after.tasks.filter(t => t.status === 'done').map(t => t.id), [args.id])
  assert.deepEqual(h.mail, [])
}

async function judgment(t) {
  const { h, agent, report, current, share, approve, close, adopt, read, check, write, audit } = await setup(t, { amount: '26' })
  await share()
  denied(await read()) // the same month's variance proposal is still pending
  await approve(await agent.call('proposals/' + report.variances[0].proposalId))
  const { findings, citations } = result(await read())
  assert.deepEqual(findings.map(f => f.kind), ['estimates', 'reopening'])
  assert.deepEqual(citations, [{ id: current.id, date: '2026-05-10', support: 'document' }])
  for (const f of findings) {
    assert.deepEqual(f.entries, [current.id])
    assert.deepEqual(f.priorEntries, [])
  }
  const [estimates, reopening] = findings
  const human = (await close()).tasks.filter(t => !t.routine)
  assert.deepEqual(human.map(t => t.judgment_kind), ['materiality', 'reclassification'])
  for (const { id, revision } of human) denied(await write({ ...check(estimates), id, revision }, id))
  await adopt(heldPolicy())
  const response = await write(check(estimates), 'schedule')
  assert.ok(response.value.result._meta['com.runeditrun/review'])
  assert.equal(result(response).status, 'done')
  await adopt(approvalPolicy())
  const held = await write(check(reopening), 'open')
  assert.equal(error(held).code, 'approval_required')
  const task = (await close()).tasks.find(t => t.id === reopening.id)
  await h.command('close.task-save', { id: task.id, revision: task.revision, title: task.title })
  await h.restart()
  const edited = (await close()).tasks.find(t => t.id === task.id)
  assert.notEqual(edited.revision, task.revision)
  assert.equal(edited.routine, undefined)
  assert.equal((await decide(h, held, 'approve')).state, 'refused')
  await adopt()
  denied(await read())
  denied(await write({ ...check(reopening), revision: edited.revision }, 'owner-reserved'))
  await h.command('period.lock', { period }, undefined, 409)
  for (const { id, revision } of [...human, edited]) {
    await h.command('close.task', { id, revision, note: 'Reviewed the rent change and period history.' })
  }
  assert.equal((await h.command('period.lock', { period })).status, 'locked')
  denied(await read())
  denied(await write(check(estimates), 'locked'))
  assert.equal((await audit()).length, 1)
}

async function changed(t, options) {
  const { h, share, read, check, write, post, close, adopt, audit } = await setup(t, options)
  await share()
  const [estimates, comparison, coding] = result(await read()).findings
  result(await write(check(estimates), 'original'))
  await adopt(approvalPolicy())
  const held = await write(check(comparison), 'held')
  assert.equal(error(held).code, 'approval_required')
  // Both months still tie, but these are no longer the approved postings.
  await post('2026-04-18', '4')
  await post('2026-05-18', '4')
  await h.restart()
  denied(await read())
  assert.equal((await decide(h, held, 'approve')).state, 'refused')
  await adopt()
  denied(await read())
  denied(await write(check(coding), 'stale'))
  assert.equal((await audit()).length, 1)
  const state = await close()
  assert.deepEqual(state.checks.filter(c => !c.ok).map(c => c.key), ['routine-evidence'])
  assert.equal(state.tasks.find(t => t.id === estimates.id).evidenceChanged, true)
  await h.command('period.lock', { period }, undefined, 409)
}

async function approvedRead(t) {
  const { h, adopt, share, target, mcp, grant, read, write, check, statementId, proof, audit } = await setup(t, { deposits: true })
  await adopt(approvalPolicy())
  denied(await read()) // no pending permission to read a packet that might later be approved
  await share()
  const held = await read()
  assert.equal(error(held).code, 'approval_required')
  assert.equal(held.value.result.structuredContent, undefined)
  const retry = () => mcp('tools/call', { name: 'pantry.close.packet.inspect', arguments: target,
    requestState: held.value.result.requestState }, grant)
  await h.restart()
  assert.equal((await decide(h, held, 'approve')).state, 'executed')
  const { findings, citations } = result(await retry())
  assert.deepEqual(citations.map(c => c.support), ['reconciled-deposit', 'reconciled-deposit'])
  await h.command('reconciliation.undo', { statementId, reconciliationIds: [proof], reason: 'Disputed deposit' })
  await h.restart()
  denied(await retry())
  denied(await read())
  denied(await write(check(findings[0]), 'disputed'))
  assert.equal((await audit()).length, 0)
}

const november = '2025-11'
async function decemberBank(h) {
  const accountId = (await h.view('state')).accounts.find(a => a.code === '1000').id
  const bank = await h.command('bank-account.save', { name: 'December checking', institution: 'Synthetic bank',
    accountId, numberLast4: '4321', openingDate: '2025-12-01', openingBalance: '0' })
  const { statement } = await h.command('statement.import', { bankAccountId: bank.id, fileName: 'December.csv',
    content: 'Date,Description,Amount\n2025-12-10,Synthetic deposit,25.00\n', opening: '0', closing: '25',
    start: '2025-12-02', end: '2025-12-31', confirmLast4: '4321' })
  const { flags } = await h.command('continuous-check.run', {})
  assert.deepEqual(flags.map(f => [f.rule, f.subject, f.status, f.setting]), [['unreconciled', bank.id, 'open', { unreconciledDays: 45 }]])
  const [flag] = flags
  assert.deepEqual(flag.lines.map(l => [l.kind, l.id, l.date, l.amountCents]), [['statement', statement.id, '2025-12-31', 2500]])
  return { bank, statement, flag }
}

async function laterFlag(t) {
  const { h, share, read, write, check, inspect, close, audit, call, grant, prior, current } = await setup(t, { period: november })
  await share()
  const [first, ...remaining] = result(await read()).findings
  result(await write(check(first), 'before-flag'))
  const before = await inspect()
  const { bank, flag, statement } = await decemberBank(h)
  await h.restart()
  assert.deepEqual(await inspect(), before)
  const { findings, citations } = result(await read())
  assert.deepEqual(findings, remaining)
  assert.deepEqual(citations.map(c => c.id), [prior.id, current.id])
  denied(await write({ ...check(findings[0]), period: '2025-12' }, 'another-month'))
  for (const f of findings) assert.equal(result(await write(check(f), f.kind)).status, 'done')
  assert.equal((await audit()).length, 4)
  assert.equal((await close()).ready, true)
  ungranted(await call('period.lock', { period: november, idempotency_key: 'no-lock' }, grant))
  assert.equal((await h.command('period.lock', { period: november })).status, 'locked')
  await h.restart()
  denied(await read())
  denied(await write(check(first), 'locked'))
  await h.command('bank-account.correct-opening', { id: bank.id, revision: bank.revision, openingDate: '2025-11-30',
    openingBalance: '0', reason: 'Would cross the lock' }, undefined, 409)
  assert.equal((await close()).status, 'locked')
  const december = await h.command('close.tasks', { period: '2025-12' })
  assert.deepEqual(december.checks.filter(c => !c.ok).map(c => c.key), ['bank'])
  assert.equal(december.checks.find(c => c.key === 'bank').items[0].id, bank.id)
  const refused = await h.command('period.lock', { period: '2025-12' }, undefined, 409)
  assert.match(refused.error, /Bank accounts reconciled/)
  assert.deepEqual((await h.view('continuous-checks')).flags, [flag])
  const events = (await h.view('activity')).audit.filter(e => e.subject_id === flag.id)
  assert.deepEqual(events.map(e => [e.action, e.actor_email, JSON.parse(e.detail).lines]),
    [['continuous-check.flag', 'pantry:checks', ['statement:' + statement.id]]])
}

async function flagSources(t) {
  const { h, packet, prepare, share, read, write, check, close, audit } = await setup(t, { period: november })
  const { bank, statement, flag } = await decemberBank(h)
  // The later bank and its flag must leave even the unapproved evidence intact.
  assert.equal((await prepare()).packet.id, packet.id)
  denied(await read())
  const { settings } = await h.view('continuous-checks')
  await h.command('continuous-check.settings', { revision: settings.revision, unreconciledDays: 30 })
  await h.command('proposal.decide', { id: packet.id, revision: packet.revision, delegatePacket: true }, undefined, 409)
  await h.command('continuous-check.run', {})
  await share()
  const [first, second] = result(await read()).findings
  result(await write(check(first), 'original'))
  await h.command('statement.correct-balances', { id: statement.id, opening: '1', closing: '26', reason: 'Correct printed balances' })
  denied(await read())
  denied(await write(check(second), 'stale'))
  assert.equal((await close()).tasks.find(t => t.id === first.id).evidenceChanged, true)
  assert.equal((await audit()).length, 1)
  const refreshed = await h.command('continuous-check.run', {})
  assert.equal(refreshed.flags[0].id, flag.id)
  assert.equal(refreshed.flags[0].lines[0].amountCents, 2600)
  // Simulate incomplete and unresolvable citations in a retained store.
  const [line] = refreshed.flags[0].lines
  for (const lines of [[], [{ ...line, id: 'missing' }], [{ ...line, date: '2025-12-32' }]]) {
    await h.db.prepare('UPDATE pt_check_flags SET lines = ? WHERE id = ?').bind(JSON.stringify(lines), flag.id).run()
    denied(await read())
  }
  await h.command('continuous-check.run', {})
  for (const f of result(await read()).findings) result(await write(check(f), f.kind))
  assert.equal((await close()).ready, true)
  // Same flag, same December end date, but the opening now reaches November.
  const earlier = await h.command('bank-account.correct-opening', { id: bank.id, revision: bank.revision, openingDate: '2025-11-30',
    openingBalance: '1', reason: 'Opening carried from November' })
  const state = await close()
  assert.ok(state.tasks.every(t => t.status === 'done' && t.evidenceChanged))
  assert.deepEqual(state.checks.filter(c => !c.ok).map(c => c.key), ['routine-evidence'])
  await h.command('period.lock', { period: november }, undefined, 409)

  await h.command('bank-account.correct-opening', { id: bank.id, revision: earlier.revision, openingDate: '2025-12-01',
    openingBalance: '1', reason: 'Confirmed the December opening' })
  assert.equal((await close()).ready, true)
  await h.command('statement.import', { bankAccountId: bank.id, fileName: 'Overlapping.csv', confirmLast4: '4321',
    start: '2025-11-30', end: '2025-12-01', opening: '0', closing: '1',
    content: 'Date,Description,Amount\n2025-12-01,Synthetic opening deposit,1.00\n' })
  const grouped = await h.command('continuous-check.run', {})
  assert.deepEqual(grouped.flags[0].lines.map(l => l.date), ['2025-12-01', '2025-12-31'])
  assert.deepEqual((await close()).checks.filter(c => !c.ok).map(c => c.key), ['routine-evidence'])
  await h.command('period.lock', { period: november }, undefined, 409)
}

async function flagLinks(t) {
  const { h, share, read, write, check, close } = await setup(t, { period: november })
  const { statement, flag } = await decemberBank(h)
  // Age the synthetic arrival as in the daily check journey.
  await h.db.prepare("UPDATE pt_bank_lines SET arrived_at = '2026-01-01T12:00:00Z' WHERE statement_id = ?").bind(statement.id).run()
  const run = () => h.command('continuous-check.run', {})
  const { flags } = await run()
  assert.deepEqual(flags.map(f => f.rule), ['stale-queue', 'unreconciled'])
  await share()
  const [first, second] = result(await read()).findings
  result(await write(check(first), 'both-later'))

  // A transfer can implicate another bank before there is a posting.
  const reserve = await h.command('account.save', { code: '1010', name: 'Reserve', type: 'asset', subtype: 'bank' })
  const other = await h.command('bank-account.save', { name: 'Reserve', institution: 'Synthetic bank',
    accountId: reserve.id, numberLast4: '6543', openingDate: '2025-11-30', openingBalance: '0' })
  const bankLineId = flags[0].lines[0].id
  await h.command('transfer.expect', { bankLineId, otherBankAccountId: other.id })
  denied(await read())
  denied(await write(check(second), 'transfer'))
  assert.equal((await close()).tasks.find(t => t.id === first.id).evidenceChanged, true)
  const transfer = await h.db.prepare('SELECT revision FROM pt_transfer_halves WHERE bank_line_id = ?').bind(bankLineId).first()
  await h.command('transfer.dismiss', { bankLineId, revision: transfer.revision, reason: 'Confirmed customer deposit' })
  assert.deepEqual(result(await read()).findings[0], second)

  // The visible December posting alone cannot date an account balance.
  const acct = Object.fromEntries((await h.view('state')).accounts.map(a => [a.code, a.id]))
  const draft = await h.command('journal.save-draft', { date: '2025-12-20', memo: 'Synthetic card overpayment',
    lines: [{ accountId: acct['2100'], debit: '5' }, { accountId: acct['3000'], credit: '5' }] })
  await h.command('journal.post', { id: draft.id, revision: draft.revision })
  const balance = (await run()).flags.find(f => f.rule === 'wrong-side')
  assert.equal(balance.lines[1].date, '2025-12-20')
  denied(await read())
  await h.command('continuous-check.dismiss', { id: balance.id, revision: balance.revision, reason: 'Confirmed card overpayment' })
  assert.deepEqual(result(await read()).findings[0], second)

  // A December match to an older entry outside both compared months changes
  // the bank's history without changing the statement citation.
  await h.command('match.approve', { bankLineIds: [flags[0].lines[0].id],
    create: [{ type: 'income', date: '2025-09-30', accountId: acct['4000'], amount: '25' }] })
  const open = (await run()).flags.filter(f => f.status === 'open')
  assert.deepEqual(open.map(f => [f.id, f.lines]), [[flag.id, flag.lines]])
  denied(await read())
  denied(await write(check(second), 'earlier'))
  assert.deepEqual((await close()).checks.filter(c => !c.ok).map(c => c.key), ['routine-evidence'])
}

export const packetJourneys = [
  ['CLOSE-004 later queue and statement flags still respect a balance warning and an earlier matched posting', flagLinks],
  ['CLOSE-004 a later bank flag preserves November packet evidence and lock while December stays blocked', laterFlag],
  ['CLOSE-004 later bank flags need live citations and a later opening before and after sharing', flagSources],
  ['AGENT-005 packet manager discovery, ordinary grants and previous approvals stay separate', boundaries],
  ['AGENT-005 packet manager cites only shared findings through holds, later notes, restart, revocation and Stop', review],
  ['AGENT-005 packet manager leaves differences, edited reviews and lock to people', judgment],
  ['AGENT-005 packet manager loses held and recorded support when sources change', changed],
  ['AGENT-005 cold CAD packet refuses changed postings even when both months still tie', t => changed(t, { currency: 'CAD' })],
  ['AGENT-005 packet manager cannot replay an approved read after proof withdrawal', approvedRead],
]
