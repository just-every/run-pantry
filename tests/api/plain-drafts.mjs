// An invented Irish chimney sweep wants to see three invoices before they go
// out. The signed agent prepares them, corrects one, takes one back and puts a
// school's order number on another. A person approves. Nothing is scheduled, and
// nothing reaches the books before the yes. Every figure is worked out by hand.
import assert from 'node:assert/strict'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { approvalPolicy, error } from './close-routine.mjs'
import { studio } from './vat-quarter.mjs'

const iban = 'IE64 IRCE 9205 0112 3456 78'

export async function plainDrafts(t) {
  const { h, company, mcp, adopt, ask, read, write, refused, acct, contact } = await studio(t, { legalName: 'Emberlea Chimney Care Ltd', currency: 'EUR', taxMethod: 'accrual', timeZone: 'Europe/Dublin' })
  const count = async (table, where = '1') => (await h.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).first()).n
  const standard = (await write('tax.code.record', { name: 'VAT 13.5%', country: 'IE', taxName: 'VAT', treatment: 'reduced', rate: '13.5' })).id
  const oisin = await contact('customer', 'Oisín Halloran'), school = await contact('customer', 'Kilbarrow National School')
  const cafe = (await write('contact.record', { kind: 'customer', name: 'Copper Kettle Cafe' })).id
  // Looking somebody up adds nobody, whatever comes back.
  const find = async (name, kind = 'customer') => (await read('contact.find', { kind, name })).matches.map(m => [m.id, m.match, m.hasEmail])
  assert.deepEqual([await find('oisin  HALLORAN'), await find('Kilbarrow School Board'), await find('Copper Kettle Cafe'), await find('Halloran', 'vendor')], [[[oisin, 'exact', true]], [[school, 'partial', true]], [[cafe, 'exact', false]], []])
  assert.equal((await read('contact.find', { kind: 'customer', name: 'Halloran' })).matches[0].termsDays, undefined, 'the template sets the due day of a customer without terms of their own')
  assert.match((await read('contact.find', { kind: 'customer', name: 'Harbour Inn' })).next, /Nothing was added/)
  assert.equal(await count('pt_contacts'), 3)
  const line = (description, rate, taxCode = standard) => ({ description, rate, accountId: acct['4000'], ...(taxCode ? { taxCode } : {}) })
  const job = (customerId, ...lines) => ({ customerId, issueDate: '2026-12-23', lines })
  const only = scope => accessToken(company, { scope })

  // An agent that may only draft sees nothing else. One from an older version, which may issue, learns what to ask for.
  const drafter = await only('setup:read invoices:draft'), older = await only('setup:read invoices:issue')
  const names = async token => (await mcp('tools/list', {}, token)).value.result.tools.map(tool => tool.name).sort()
  assert.deepEqual(await names(drafter), ['pantry.invoice.draft', 'pantry.invoice.draft.correct', 'pantry.invoice.draft.discard', 'pantry.invoice.draft.inspect', 'pantry.setup.status'])
  assert.deepEqual(await names(older), ['pantry.invoice.issue', 'pantry.setup.status'])
  const status = async token => (await ask('setup.status', {}, token)).value.result.structuredContent.invoiceDrafts
  assert.equal(await status(drafter), undefined)
  assert.match((await status(older)).next, /invoices:draft/)

  // Three drafts. The company's own address is missing, and the agent hears it while it can still be added.
  const sweep = await write('invoice.draft', job(oisin, line('Chimney swept, 18 December 2026', '70')))
  assert.deepEqual([sweep.status, sweep.subtotal, sweep.tax, sweep.total], ['draft', 7000, 945, 7945])
  assert.match(sweep.needs.join(' '), /address and tax number.*Edit invoice template/)
  const flues = await write('invoice.draft', job(school, line('Two flues swept, 19 December 2026', '180', null)))
  assert.match(flues.needs[0], /Line 1 has no tax decision/)
  const cowl = await write('invoice.draft', job(cafe, line('Cowl fitted, 21 December 2026', '145.50')))
  assert.deepEqual([sweep, flues, cowl].map(d => d.needs.some(n => /no billing email/.test(n))), [false, false, true])
  assert.deepEqual([await count('pt_recurring'), await count('pt_journal_entries', "source_kind = 'invoice'"), await count('pt_invoices', "status <> 'draft'"), h.mail.length], [0, 0, 0, 0])

  // The same request again changes nothing. Another currency and a closed month are refused with the way on.
  const again = await refused('invoice.draft', job(oisin, line('Chimney swept, 18 December 2026', '70')))
  assert.deepEqual([again.code, again.next.includes(sweep.number), /separate work/.test(again.next)], ['already_recorded', true, true])
  const dollars = await refused('invoice.draft', { ...job(oisin, line('Survey', '90')), currency: 'USD' })
  assert.deepEqual([dollars.code, /pantry\.invoice\.issue/.test(dollars.next)], ['other_currency', true])
  const early = await write('invoice.draft', { ...job(oisin, line('Survey', '80')), issueDate: '2026-05-20' })
  await h.db.prepare("INSERT INTO pt_periods (id, start_date, end_date, status, revision) VALUES ('2026-06','2026-06-01','2026-06-30','locked','fixed') ON CONFLICT(id) DO UPDATE SET status = 'locked'").run()
  const closed = await refused('invoice.draft', { ...job(oisin, line('Survey', '90')), issueDate: '2026-06-15' })
  assert.deepEqual([closed.code, /open month/.test(closed.next)], ['period_locked', true])
  // A draft dated before the books start is shut in with their first month. The agent takes it back, and the owner who still has it open reads why it is gone.
  assert.match((await read('invoice.draft.inspect', { invoiceId: early.id })).waiting[0].needs.join(' '), /before the books start.*draft\.discard/i)
  assert.match((await refused('invoice.draft.correct', { invoiceId: early.id, revision: early.revision, issueDate: '2026-12-23' })).next, /cannot move: discard it/)
  assert.equal((await read('deliveries.inspect', { invoice: early.number })).open, 0)
  await write('invoice.draft.discard', { invoiceId: early.id, revision: early.revision })
  const late = await h.send('/api/pantry/command/invoice.approve', { id: early.id, revision: early.revision }, { cookie: h.owner })
  assert.deepEqual([late.status, late.value.error.startsWith(`Draft ${early.number} was discarded on `), /by an agent/.test(late.value.error)], [404, true, true])
  assert.equal(await count('pt_invoices'), 3)

  // The owner fills in what prints, and has the price, the wording, the order number and the note put right.
  const template = (await h.view('invoice-documents')).templates[0]
  await h.command('invoice-template.save', { id: template.id, revision: template.revision, name: template.name, layout: 'classic', accentColor: '#333333', textColor: '#111111', termsDays: 14, address: '1 Synthetic Quay\nCork', fields: [{ key: 'vat_number', label: 'VAT number', defaultValue: 'IE0000000X' }],
    footer: `VAT number: IE0000000X\nPayment within 14 days\nIBAN ${iban}` })
  const right = await write('invoice.draft.correct', { invoiceId: flues.id, revision: flues.revision, reference: 'KNS-2291', memo: 'Certificate to follow', lines: [{ line: 1, description: 'Two flues swept, 20 December 2026', rate: '160', taxCode: standard }, line('Bird guard', '25')] })
  // 160.00 at 13.5% is 21.60. 25.00 at 13.5% is 3.375, so 3.38.
  assert.deepEqual([right.total, right.totalBefore, right.reference, right.memo, right.needs], [18500 + 2160 + 338, 18000, 'KNS-2291', 'Certificate to follow', []])
  assert.deepEqual(right.lines.map(l => [l.description, l.rate]), [['Two flues swept, 20 December 2026', '160.00'], ['Bird guard', '25.00']])
  const moved = await write('invoice.draft.correct', { invoiceId: sweep.id, revision: sweep.revision, issueDate: '2026-12-24' })
  assert.deepEqual([moved.total, moved.dueDate > sweep.dueDate, moved.needs], [7945, true, []])

  // A person changes one meanwhile: the correction is refused and the person's version stands, theirs to be approved by somebody else.
  const invoice = async id => (await h.view('sales')).invoices.find(i => i.id === id)
  await h.command('invoice.save-draft', { id: cowl.id, revision: cowl.revision, ...job(cafe, line('Cowl fitted, 21 December 2026', '150')) })
  assert.equal((await refused('invoice.draft.correct', { invoiceId: cowl.id, revision: cowl.revision, memo: 'Thanks' })).code, 'draft_changed')
  const theirs = await invoice(cowl.id)
  const thanked = await write('invoice.draft.correct', { invoiceId: cowl.id, revision: theirs.revision, memo: 'Thanks' })
  assert.deepEqual([thanked.lines[0].rate, (await invoice(cowl.id)).prepared_by], ['150.00', theirs.prepared_by])

  // One is taken back. A draft that a person made is not the agent's to discard.
  const gone = await write('invoice.draft.discard', { invoiceId: cowl.id, revision: thanked.revision })
  assert.deepEqual([gone.status, await count('pt_invoices'), await count('pt_invoice_lines')], ['discarded', 2, 3])
  assert.equal((await refused('invoice.draft.correct', { invoiceId: cowl.id, revision: thanked.revision, memo: 'Again' })).code, 'draft_gone')
  const own = await h.command('invoice.save-draft', job(cafe, line('Hand made', '10')))
  assert.equal((await refused('invoice.draft.discard', { invoiceId: own.id, revision: own.revision })).code, 'persons_draft')
  await h.command('invoice.discard', { id: own.id, revision: own.revision })

  // The person's yes. No tool gives it, and after it the draft is out of the agent's hands. Until then its PDF says it is one.
  const printed = async () => (await h.send(`/api/pantry/invoice-documents/${flues.id}/pdf`, undefined, { cookie: h.owner })).value
  const unissued = await printed()
  assert.ok(unissued.includes('(Not issued. Nobody has sent it.)') && !unissued.includes('(Issued)'))
  await h.command('invoice.approve', { id: flues.id, revision: right.revision })
  assert.equal((await refused('invoice.draft.correct', { invoiceId: flues.id, revision: right.revision, memo: 'Late' })).code, 'draft_approved')
  await h.command('invoice.issue', { id: flues.id })
  assert.equal((await refused('invoice.draft.discard', { invoiceId: flues.id, revision: right.revision })).code, 'invoice_issued')
  const seen = await read('invoice.draft.inspect')
  assert.deepEqual(seen.waiting.map(i => [i.id, i.status, i.preparedBy]), [[sweep.id, 'draft', 'this agent']])
  assert.deepEqual(seen.became.map(i => [i.id, i.status, i.total, i.issuedBy ?? i.discardedBy]).sort(), [[flues.id, 'issued', 20998, 'a person'], [cowl.id, 'discarded', thanked.total, 'this agent'], [early.id, 'discarded', early.total, 'this agent']].sort())
  assert.equal(await count('pt_journal_entries', "source_kind = 'invoice'"), 1)

  // The owner sees what each agent may do. Nobody else does.
  const [agent] = (await h.view('business-agents')).agents
  assert.deepEqual([agent.removed, agent.grants.includes('invoices:draft'), Boolean(agent.lastCall)], [false, true, true])
  assert.equal((await h.send('/api/pantry/business-agents', undefined, { cookie: await h.member('synthetic-drafts-viewer@example.test', 'viewer') })).status, 403)

  // What the customer reads: the price of one and the VAT rate, the order number, days as Ireland writes them, each detail on its own line and the account whole.
  const pdf = await printed()
  assert.ok(pdf.includes('(Issued)') && !pdf.includes('(Not issued'))
  for (const shown of ['(Unit price)', '(VAT)', '(13.5%)', '(Order or reference)', '(KNS-2291)', '(23 Dec 2026)', '(Payment within 14 days)', `(IBAN ${iban})`, '(Certificate to follow)', '(\\200209.98)'])
    assert.ok(pdf.includes(shown), `PDF shows ${shown}`)

  // Posting the same work directly while its draft waits is said, so nobody bills it twice unseen.
  const direct = await write('invoice.issue', job(oisin, line('Chimney swept, 18 December 2026', '70')))
  assert.equal(direct.alsoADraft.id, sweep.id)
  assert.equal(error(await ask('invoice.draft.inspect', { invoiceId: 'nothing' })).code, 'record_unavailable')

  // The school's order number again, in other words. The agent reads which bill carries it and gets through only by naming it as other work.
  const certificate = { ...job(school, line('Flue certificate', '40')), reference: ' kns-2291 ' }
  const stopped = await refused('invoice.draft', certificate)
  assert.equal(stopped.code, 'reference_billed')
  for (const said of [flues.number, flues.id, '2026-12-23', 'EUR 209.98', 'issued']) assert.ok(stopped.next.includes(said), said)
  assert.equal((await refused('invoice.issue', certificate)).code, 'reference_billed')
  const more = await write('invoice.draft', { ...certificate, separateFrom: [flues.id] })
  assert.deepEqual(more.sameReference.map(b => [b.id, b.number, b.date, b.total, b.status]), [[flues.id, flues.number, '2026-12-23', 20998, 'issued']])
  const onPage = (await invoice(more.id)).other_bills
  assert.deepEqual([onPage.sameReference.map(b => b.id), onPage.otherWork], [[flues.id], [flues.id]])
  assert.equal((await read('invoice.draft.inspect', { invoiceId: flues.id })).became[0].reference, 'KNS-2291')
  // A draft that takes the number later is stopped the same way, and every bill that carries it by then is to be named.
  const rest = await write('invoice.draft', { ...job(school, line('Rest of the certificate', '15')) })
  const stale = await refused('invoice.draft.correct', { invoiceId: rest.id, revision: rest.revision, reference: 'KNS-2291', separateFrom: [flues.id] })
  assert.deepEqual([stale.code, stale.next.includes(more.id)], ['reference_billed', true])
  const named = await write('invoice.draft.correct', { invoiceId: rest.id, revision: rest.revision, reference: 'KNS-2291', separateFrom: [flues.id, more.id] })
  assert.equal((await write('invoice.draft.correct', { invoiceId: rest.id, revision: named.revision, memo: 'Thanks' })).sameReference.length, 2, 'a reference that stays is not asked about again')
  // Without a number, the same quantity and rate within four weeks is pointed at. A month on it is left alone.
  const alike = async (issueDate, words) => (await write('invoice.draft', { ...job(oisin, line(words, '70')), issueDate })).sameQuantityAndRate?.map(b => b.id).sort()
  assert.deepEqual(await alike('2026-12-29', 'Swept the chimney'), [direct.id, sweep.id].sort())
  assert.equal(await alike('2027-02-01', 'Chimney again'), undefined)
  // An agent that cannot read the accounts learns where their IDs come from.
  const lost = error(await ask('invoice.draft', { ...job(oisin, { description: 'Survey', rate: '90', accountId: '4000' }), idempotency_key: 'no-books' }, drafter))
  assert.match(lost.next, /books:inspect/)
  // Where the owner is asked first, the request says which bills carry the number and that the agent calls this other work.
  await adopt(approvalPolicy())
  const held = JSON.stringify((await ask('invoice.draft', { ...job(school, line('Ladder hire', '20')), reference: 'KNS-2291', separateFrom: [flues.id, more.id, rest.id], idempotency_key: 'held' })).value)
  const request = (await h.send(held.match(/\/agents\/approvals\/[\w-]+/)[0], undefined, { cookie: h.owner })).value
  for (const shown of ['other work', flues.number, more.number, rest.number, 'EUR 209.98', flues.id]) assert.ok(request.includes(shown), 'request shows ' + shown)
}
