import { cents, date, monthBounds, optionalText, requireThat, text, type Data } from './core'
import { balancedLines } from './journal'
import { matchInput } from './matching'
import { packetExceptions, varianceRefs, type Ref } from './proposal-input'
import { invalidProposal, pendingRecords } from './close-proposal-records'

type Lookup = (kind: string, id: string) => Data

function matchDates(p: Data, cited: Lookup, lookup: Lookup) {
  const { bankLineIds, journalLineIds, create } = matchInput(p)
  requireThat(p.create === undefined || Array.isArray(p.create), 'Invalid match items')
  const lines = bankLineIds.map(id => cited('bank-line', id))
  const bank = lines[0]
  const days = lines.map(l => date(l.posted_date))
  requireThat(lines.every(l => !l.removed_at && !l.excluded_at && l.bank === bank.bank), 'Invalid statement lines')
  let amount = 0
  for (const id of journalLineIds) {
    const line = cited('journal-line', id)
    requireThat(line.status === 'posted' && !line.reversed_by_id && line.account_id === bank.account_id, 'Invalid posting')
    days.push(date(line.entry_date))
    amount += line.amount
  }
  if (p.date != null) days.push(date(p.date))
  for (const item of create) {
    optionalText(item.memo, 'Memo', 300)
    if (item.date != null) days.push(date(item.date))
    const direction = item.direction ?? (item.type === 'income' ? 'in' : 'out')
    requireThat(['in', 'out'].includes(direction), 'Invalid direction')
    amount += cents(item.amount, 'Amount') * (direction === 'in' ? 1 : -1)
    if (item.type === 'transfer') {
      requireThat(lookup('bank', item.otherBankAccountId).id !== bank.bank && !item.taxCodeId, 'Invalid transfer')
    } else {
      const account = lookup('account', item.accountId)
      requireThat(['income', 'fee'].includes(item.type) && account.active && !['bank', 'receivable', 'payable'].includes(account.subtype), 'Invalid category')
    }
    if (item.documentId != null) lookup('document', item.documentId)
    if (item.taxCodeId != null) requireThat(lookup('tax', item.taxCodeId).active, 'Inactive tax code')
    if (item.contactId != null) requireThat(lookup('contact', item.contactId).active, 'Inactive contact')
  }
  requireThat(amount === lines.reduce((sum, l) => sum + l.amount_cents, 0), 'Unbalanced match')
  return days
}

function journalDates(p: Data, refs: Ref[], cited: Lookup, lookup: Lookup) {
  if (p.action === undefined) {
    cited('document', p.documentId)
    text(p.memo, 'Description', 500)
    requireThat(Array.isArray(p.passages) && p.passages.length, 'Missing passages')
    for (const passage of p.passages) text(passage, 'Passage', 2000)
    for (const line of balancedLines(p.lines)) {
      const a = cited('account', line.accountId)
      requireThat(a.active && !['receivable', 'payable'].includes(a.subtype), 'Invalid account')
      if (line.contactId) lookup('contact', line.contactId)
    }
    const days = [date(p.date)]
    if (p.correctsEntryId != null) {
      const original = cited('journal', p.correctsEntryId)
      requireThat(original.status === 'posted', 'Missing original')
      days.push(date(original.entry_date))
    }
    return days
  }
  if (p.action === 'allocate-payment') {
    const payment = cited('payment', p.id)
    requireThat(!payment.reversal_id && Array.isArray(p.allocations) && p.allocations.length === 1, 'Invalid allocation')
    const allocation = p.allocations[0], received = payment.direction === 'received'
    const target = cited(received ? 'invoice' : 'bill', allocation.targetId)
    requireThat(received ? target.kind === 'invoice' && target.status === 'issued' && target.customer_id === payment.contact_id
      : (target.status === 'posted' || target.opening) && target.vendor_id === payment.contact_id, 'Invalid payment target')
    requireThat(cents(allocation.amount, 'Allocation') <= payment.amount_cents, 'Invalid allocation amount')
    const day = date(p.date ?? payment.payment_date)
    requireThat(day >= date(payment.payment_date), 'Invalid allocation date')
    return [payment.payment_date, date(received ? target.issue_date : target.bill_date), day]
  }
  // Mechanical postings retain the native date. Issue can also apply a
  // credit to an older invoice or draw on a separate customer deposit.
  if (p.date != null) date(p.date)
  const kind = p.action === 'post-draft' ? 'journal' : p.action === 'post-bill' ? 'bill' : 'invoice'
  const row = cited(kind, p.id)
  const issue = p.action === 'issue-invoice'
  requireThat(row.revision === p.revision && row.status === (issue ? 'approved' : 'draft'), 'Stale correction')
  if (kind === 'journal') {
    requireThat(row.source_kind === 'manual', 'Invalid draft')
    cited('document', row.document_id)
    return [date(row.entry_date)]
  }
  if (kind === 'bill') {
    requireThat(refs.some(r => r.kind === 'document' && cited(r.kind, r.id).linked_kind === 'bill' && cited(r.kind, r.id).linked_id === row.id), 'Missing bill source')
    return [date(row.bill_date)]
  }
  requireThat((issue ? row.approved_revision === row.revision : p.action === 'approve-invoice') && !row.rebilled, 'Unresolved invoice dependencies')
  const days = [date(row.issue_date)]
  if (row.kind === 'credit') days.push(date(row.credit_date))
  if (row.deposit) days.push(date(JSON.parse(row.deposit).date))
  if (row.deposit_id) days.push(date(row.deposit_date))
  return days
}

export async function pendingForClose(db: D1Database, end: string) {
  const { rows, lookup, citations } = await pendingRecords(db)
  return rows.filter(row => {
    if (!row.input) return true
    const { payload: p, refs } = row.input
    try {
      const cited = citations(refs)
      if (p.period !== undefined) monthBounds(text(p.period, 'Period', 7))
      if (row.kind === 'match') return matchDates(p, cited, lookup).some(day => day <= end)
      if (row.kind === 'journal') return journalDates(p, refs, cited, lookup).some(day => day <= end)
      if (row.kind === 'close-packet' && p.statementId != null) {
        const s = cited('statement', p.statementId)
        cited('account', s.account_id)
        requireThat(typeof p.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(p.fingerprint), 'Invalid proof')
        return date(s.start_date) <= end || date(s.end_date) <= end ||
          (s.earliest_posting != null && date(s.earliest_posting) <= end) ||
          (s.earliest_line != null && date(s.earliest_line) <= end)
      }
      // Notes and task packets only write to their own month. Their
      // citations must still resolve, but do not modify a prior posting.
      if (row.kind === 'variance-note') {
        for (const r of varianceRefs(p)) cited(r.kind, r.id)
      } else if (row.kind === 'close-packet') {
        requireThat(!Object.hasOwn(p, 'fingerprint') && !Object.hasOwn(p, 'statementId'), 'Incomplete statement')
        packetExceptions(p)
        optionalText(p.notes, 'Notes', 5000)
        if (p.monthClose !== undefined) requireThat(Array.isArray(p.monthClose.judgments) && p.monthClose.judgments.length === p.exceptions.length, 'Invalid packet')
      } else return true
      requireThat(typeof p.period === 'string', 'Missing period')
      return monthBounds(p.period).end === end
    } catch (error) {
      invalidProposal(error)
      return true
    }
  }).map(row => ({ kind: 'proposal', id: row.id, label: row.summary }))
}
