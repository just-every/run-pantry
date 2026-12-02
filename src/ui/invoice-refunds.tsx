import { canSelfApprove } from './issuing-limits'
import { accountOptions, Action, Chip, command, day, Field, Form, Table, today, moneyText, useShared, type D } from './kit'

export function InvoiceRefunds({ invoice, receipts, onDone }: { invoice: D; receipts: D[]; onDone: () => Promise<void> }) {
  const { state } = useShared()
  const actor = state.actor
  const mayManage = ['owner', 'accountant', 'bookkeeper'].includes(actor.role) && actor.policy?.bankAccounts == null
  const remaining = new Map<string, number>(invoice.lines.filter((line: D) => line.line_kind === 'item')
    .map((line: D) => [line.id, line.quantity_milli]))
  for (const receipt of receipts.filter(r => ['approved', 'recorded'].includes(r.status))) {
    for (const line of receipt.lines) remaining.set(line.lineId, (remaining.get(line.lineId) ?? 0) - line.quantityMilli)
  }
  const available = invoice.lines.filter((line: D) => (remaining.get(line.id) ?? 0) > 0)
  const paid = invoice.status === 'issued' && invoice.open_cents === 0 && !invoice.opening && !invoice.disputed_cents
  const mayPrepare = paid && mayManage && actor.can.record
  if (!receipts.length && !(mayPrepare && available.length)) return null

  const cashAccounts = accountOptions(state.accounts, a => a.type === 'asset' && a.subtype === 'other')
  const correction = invoice.self_approval && JSON.parse(invoice.self_approval).person === actor.email
  const change = async (action: string, r: D, extra = {}) => {
    await command(`invoice-refund.${action}`, { id: r.id, revision: r.revision, ...extra })
    await onDone()
  }
  return <details className="details"><summary>Refund invoice items</summary>
    {mayPrepare && available.length > 0 && (cashAccounts.length ? <Form key={receipts[0]?.id} label="Prepare item refund"
      submit={b => command('invoice-refund.prepare', {
        invoiceId: invoice.id, date: b.date, cashAccountId: b.cashAccountId,
        lines: available.filter((line: D) => b[line.id]).map((line: D) => ({ lineId: line.id, quantity: b[line.id] })),
      })} onDone={onDone}>
      <p>Enter the quantities you’re returning. Pantry uses the original sale and tax to calculate the refund.</p>
      {available.map((line: D) => <Field key={line.id} label={`Refund quantity · ${line.description} (line ${line.line_no})`}
        name={line.id} type="number" min="0.001" max={remaining.get(line.id)! / 1000} step="0.001"
        hint={`${remaining.get(line.id)! / 1000} available`} />)}
      <Field label="Refund date" name="date" type="date" defaultValue={today()} min={invoice.issue_date} required />
      <Field label="Cash account" name="cashAccountId" options={cashAccounts} required />
    </Form> : <p>Add a cash asset account to the chart of accounts to record a cash refund.</p>)}
    {receipts.map(r => {
      const withinPaymentLimit = actor.policy?.paymentLimit == null || r.amount_cents <= actor.policy.paymentLimit
      const self = actor.role !== 'owner' && !correction && withinPaymentLimit
        && canSelfApprove(state, { ...r, kind: 'credit', total_cents: r.amount_cents })
      const mayApprove = withinPaymentLimit && (actor.role === 'owner' || (!correction && r.prepared_by !== actor.email))
      return <section key={r.id} className="details">
        <h3>{r.number ? `Refund receipt ${r.number}` : 'Cash refund'} <Chip>{r.status}</Chip></h3>
        <p>{r.customer_name} · {r.invoice_number} · {day(r.refund_date)} · {r.cash_account_name} · {moneyText(r.amount_cents)}</p>
        <Table heads={['Item', 'Quantity', 'Net', 'Tax']} figures={[1, 2, 3]}>
          {r.lines.map((line: D) => <tr key={line.lineId}><td>{line.description}</td><td className="fig">{line.quantityMilli / 1000}</td><td className="fig">{moneyText(line.netCents)}</td><td className="fig">{moneyText(line.taxCents)}</td></tr>)}
        </Table>
        {r.journal_id && <a href={`/app/reports?record=${encodeURIComponent(`entry:${r.journal_id}`)}`}>View refund journal entry</a>}
        {mayManage && actor.can.post && <div className="row-actions">
          {r.status === 'draft' && (mayApprove
            ? <Action run={() => change('approve', r)}>Approve item refund</Action>
            : self ? <><span className="hint">Record the refund after you return the cash.</span><Action
              run={() => change('post', r, { limitRevision: state.settings.issuingLimits.effective.revision })}>Approve and record cash refund</Action></>
              : <span className="hint">{withinPaymentLimit ? 'A second person with the posting grant must approve this refund.' : 'Ask the owner to handle this refund.'}</span>)}
          {r.status === 'approved' && (withinPaymentLimit
            ? <><span className="hint">Record the refund after you return the cash.</span><Action run={() => change('post', r)}>Record cash refund</Action></>
            : <span className="hint">Ask the owner to record this refund.</span>)}
          {['draft', 'approved'].includes(r.status) && <Action run={() => change('cancel', r)}>Cancel item refund</Action>}
        </div>}
      </section>
    })}
  </details>
}
