// The records a proposal changes, read from the books for the person who
// decides: whom each concerns, its amount, its memo and its date. The agent's
// own summary stands beside them.
import { cents, type Data } from './core'
import { all, one } from './db'

export type ProposalRecord = { what: string; party: string | null; memo: string; date: string | null; amount_cents: number }

const names = async (db: D1Database, ids: unknown[]) => (await all(db, 'SELECT DISTINCT name FROM pt_contacts WHERE id IN (SELECT value FROM json_each(?)) ORDER BY name', JSON.stringify(ids.filter(Boolean)))).map(c => c.name).join(', ') || null
const documentName = async (db: D1Database, id: unknown) => { const d = id ? await one(db, 'SELECT name FROM pt_documents WHERE id = ?', id) : null; return d ? ` · ${d.name}` : '' }

async function actionRecords(db: D1Database, payload: Data): Promise<ProposalRecord[]> {
  if (payload.action === 'post-draft') {
    const e = await one(db, `SELECT e.memo, e.entry_date, e.document_id, (SELECT SUM(l.debit_cents) FROM pt_journal_lines l WHERE l.entry_id = e.id) AS amount_cents,
      (SELECT json_group_array(l.contact_id) FROM pt_journal_lines l WHERE l.entry_id = e.id) AS contacts FROM pt_journal_entries e WHERE e.id = ?`, payload.id)
    return e ? [{ what: 'Draft entry' + await documentName(db, e.document_id), party: await names(db, JSON.parse(e.contacts)), memo: e.memo, date: e.entry_date, amount_cents: e.amount_cents }] : []
  }
  if (payload.action === 'allocate-payment') {
    const p = await one(db, 'SELECT p.*, c.name AS party FROM pt_payments p JOIN pt_contacts c ON c.id = p.contact_id WHERE p.id = ?', payload.id), to = payload.allocations[0]
    if (!p) return []
    const received = p.direction === 'received', item = await one(db, received ? 'SELECT i.number AS reference, i.memo, i.issue_date AS date, c.name AS party FROM pt_invoices i JOIN pt_contacts c ON c.id = i.customer_id WHERE i.id = ?'
      : 'SELECT b.reference, b.memo, b.bill_date AS date, c.name AS party FROM pt_bills b JOIN pt_contacts c ON c.id = b.vendor_id WHERE b.id = ?', to.targetId)
    return [{ what: `Payment ${received ? 'received' : 'made'}${p.reference ? ' · ' + p.reference : ''}`, party: p.party, memo: p.memo, date: p.payment_date, amount_cents: p.amount_cents },
      ...(item ? [{ what: `Applied to ${received ? 'invoice' : 'bill'} ${item.reference}`, party: item.party, memo: item.memo, date: item.date, amount_cents: cents(to.amount, 'Allocation') }] : [])]
  }
  const bill = payload.action === 'post-bill'
  const r = await one(db, bill ? 'SELECT b.reference, b.memo, b.bill_date AS date, b.total_cents, c.name AS party FROM pt_bills b JOIN pt_contacts c ON c.id = b.vendor_id WHERE b.id = ?'
    : 'SELECT i.number AS reference, i.memo, i.issue_date AS date, i.total_cents, c.name AS party FROM pt_invoices i JOIN pt_contacts c ON c.id = i.customer_id WHERE i.id = ?', payload.id)
  return r ? [{ what: `${bill ? 'Bill' : 'Invoice'} ${r.reference ?? ''}`.trim(), party: r.party, memo: r.memo, date: r.date, amount_cents: r.total_cents }] : []
}

async function matchRecords(db: D1Database, payload: Data): Promise<ProposalRecord[]> {
  const lines = await all(db, 'SELECT posted_date, payee, description, reference, amount_cents FROM pt_bank_lines WHERE id IN (SELECT value FROM json_each(?)) ORDER BY posted_date, id', JSON.stringify(payload.bankLineIds))
  const postings = await all(db, `SELECT e.entry_date, e.memo, e.number, l.debit_cents - l.credit_cents AS amount_cents, (SELECT group_concat(DISTINCT c.name) FROM pt_journal_lines o JOIN pt_contacts c ON c.id = o.contact_id WHERE o.entry_id = e.id) AS party
    FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id WHERE l.id IN (SELECT value FROM json_each(?)) ORDER BY e.entry_date, l.id`, JSON.stringify(payload.journalLineIds ?? []))
  const added = await Promise.all((payload.create ?? []).map(async (x: Data) => ({ what: `New ${x.type}`, party: await names(db, [x.contactId]), memo: x.memo ?? '', date: x.date ?? null, amount_cents: cents(x.amount, 'Amount') })))
  return [...lines.map(l => ({ what: 'Bank line', party: l.payee || null, memo: [l.description, l.reference].filter(Boolean).join(' · '), date: l.posted_date, amount_cents: l.amount_cents })),
    ...postings.map(p => ({ what: `Entry ${p.number ?? ''}`.trim(), party: p.party, memo: p.memo, date: p.entry_date, amount_cents: p.amount_cents })), ...added]
}

export async function proposalRecords(db: D1Database, p: Data): Promise<ProposalRecord[]> {
  if (p.kind === 'match') return matchRecords(db, p.payload)
  if (p.kind !== 'journal') return []
  if (p.payload.action) return actionRecords(db, p.payload)
  return [{ what: 'New entry' + await documentName(db, p.payload.documentId), party: await names(db, p.payload.lines.map((l: Data) => l.contactId)), memo: p.payload.memo, date: p.payload.date,
    amount_cents: p.payload.lines.reduce((n: number, l: Data) => n + (l.debit ? cents(l.debit, 'Debit') : 0), 0) }]
}
