import { useState } from 'react'
import { Field, Form, command, contactOptions, moneyText, useShared, useView, type D } from './kit'

export function BillableExpense({ source, bank = false, reload }: { source: D; bank?: boolean; reload: () => Promise<void> }) {
  const { state } = useShared()
  const [editing, setEditing] = useState(false)
  const { data, error } = useView(editing ? 'billable-expenses' : null)
  const canMark = state.actor.can.record && ['owner', 'bookkeeper', 'accountant'].includes(state.actor.role)
  if (source.expense_invoice_id) return <small className="sub block">On invoice · {moneyText(source.expense_charge_cents)}</small>
  const marked = source.expense_revision && source.expense_eligible && (!bank || source.expense_current)
  return <>
    {marked && <small className="sub block">Waiting for invoice · {moneyText(source.expense_charge_cents)}</small>}
    {source.expense_revision && !marked && <small className="sub block">Expense posting changed. Review the source before billing.</small>}
    {canMark && !!source.expense_eligible && (editing
      ? <Form label="Save billable expense" submit={fields => command(bank ? 'bank-line.mark-billable' : 'bill.mark-line-billable', {
          ...fields, id: source.id, revision: source.expense_revision,
        })} onDone={async () => { setEditing(false); await reload() }}>
          <Field label="Bill to customer" name="customerId" empty="Use the selected project's customer" defaultValue={source.expense_customer_id} options={contactOptions(state.contacts, 'customer')} />
          {data && <Field label="Bill to project" name="projectId" empty="No project" defaultValue={source.expense_project_id}
            options={(data?.projects ?? []).map((p: D) => ({ value: p.id, label: `${p.name} · ${state.contacts.find((c: D) => c.id === p.customer_id)?.name}` }))} />}
          {error && <p role="alert">{error}</p>}
          <Field label="Markup (%)" name="markup" inputMode="decimal" defaultValue={source.expense_markup_bps == null ? '' : (source.expense_markup_bps / 100).toFixed(2)} />
          <Field label="Invoice description" name="description" required maxLength={500} defaultValue={source.expense_description ?? (bank ? 'Reimbursable expense' : source.description)} />
          <button type="button" className="btn btn-link" onClick={() => setEditing(false)}>Cancel</button>
        </Form>
      : <button type="button" className="btn btn-link" onClick={() => setEditing(true)}>{marked ? 'Edit billable expense' : 'Mark billable'}</button>)}
  </>
}
