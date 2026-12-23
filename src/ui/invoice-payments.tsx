import { Table, day, moneyText, type D } from './kit'

/** What was paid on an invoice, and what the bank took back since, so an open balance explains itself. */
export function InvoicePayments({ invoice, payments }: { invoice: D; payments: D[] }) {
  const rows = payments.filter(p => p.direction === 'received').flatMap(p => p.allocations
    .filter((a: D) => a.target_id === invoice.id && (p.reversal_id || !a.voided_by)).map((a: D) => ({ id: a.id, p, cents: a.amount_cents })))
  if (!rows.length) return null
  return <Table heads={['Payments', 'Amount']} figures={[1]}>
    {rows.map(({ id, p, cents }) => <tr key={id} className={p.reversal_id ? 'muted' : ''}>
      <td>{day(p.payment_date)}{p.reference ? ` · ${p.reference}` : ''}{p.reversal_id && <small className="sub block">Reversed{p.reversed_on && <> on {day(p.reversed_on)}</>}, so it is owed again</small>}</td>
      <td className="fig">{moneyText(cents)}</td>
    </tr>)}
  </Table>
}
