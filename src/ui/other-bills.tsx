// What else may charge the work of an invoice, read before a person approves or issues it.
import { day, moneyText, type D } from './kit'

const states: Record<string, string> = { draft: 'Draft', approved: 'Approved', issued: 'Issued', sent: 'Sent' }

function Bills({ bills }: { bills: D[] }) {
  return <ul>{bills.map(b => <li key={b.id}><a href={`/app/sales?invoice=${encodeURIComponent(b.id)}`}>{b.number}</a> · {day(b.date)} · {moneyText(b.total)} · {states[b.status]}{b.credited ? `, ${moneyText(b.credited)} credited` : ''} <small>ID {b.id}</small></li>)}</ul>
}

export function OtherBills({ i }: { i: D }) {
  const others = i.other_bills
  if (!others) return null
  const said = others.sameReference.filter((b: D) => others.otherWork.includes(b.id))
  const remedy = ['draft', 'approved'].includes(i.status) ? 'If a bill named here already charges this work, do not bill it again: discard this one.'
    : !i.sent_at && i.open_cents > 0 ? 'If a bill named here already charges this work, the customer owes it twice. Void one of the two before it is paid.' : ''
  return <div className="callout callout-warn">
    {others.sameReference.length > 0 && <><strong>{others.sameReference.length === 1 ? 'Another bill of this customer has' : 'Other bills of this customer have'} the same order or reference</strong>
      <Bills bills={others.sameReference} />
      {said.length > 0 && <span>Your agent said this is other work than what {said.map((b: D) => b.number).join(', ')} {said.length === 1 ? 'charges' : 'charge'}.</span>}</>}
    {others.sameQuantityAndRate.length > 0 && <><strong>A recent bill of this customer has the same quantity and rate</strong>
      <Bills bills={others.sameQuantityAndRate} /></>}
    {remedy && <span>{remedy}</span>}
  </div>
}
