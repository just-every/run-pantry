import { DimensionFormFields } from './dimensions'
import { VendorChanges } from './vendor-history'
import { useState } from 'react'
import { Action, Card, Chip, Field, Form, Loading, Table, accountOptions, amountText, command, contactOptions, day, homeCurrency, moneyText, today, useShared, useView, useWho, type D } from './kit'

const FIELD_LABELS: Record<string, string> = { account: 'Account', number: 'Check number', date: 'Date', amount: 'Amount', payee: 'Payee', status: 'Issue/void', memo: 'Memo' }
const defaultColumns = ['account', 'number', 'date', 'amount', 'payee', 'status'].map(field => ({ field, header: FIELD_LABELS[field] }))

function Setup({ bankId, profile, reload }: { bankId: string; profile?: D; reload: () => Promise<void> }) {
  const format = profile?.positive_pay
  const [columns, setColumns] = useState<D[]>(format?.columns ?? defaultColumns)
  return <Card title="Check setup">
    <p>Use the next unused number on this bank’s stock. Enter the positive-pay mapping supplied by your bank, then print an alignment page on plain paper.</p>
    <Form label="Save check setup" className="grid-form" submit={b => command('check.settings', { ...b, bankAccountId: bankId, revision: profile?.revision,
      positivePay: { name: b.formatName, account: b.accountReference, columns, header: b.header === 'yes', delimiter: b.delimiter, dateFormat: b.dateFormat, amountFormat: b.amountFormat, issueCode: b.issueCode, voidCode: b.voidCode } })} onDone={reload}>
      <Field label="Next check number" name="nextNumber" type="number" min="1" max="999999998" defaultValue={profile?.next_number} required />
      <Field label="Check stock" name="stock" defaultValue={profile?.stock ?? 'voucher'} options={[{ value: 'voucher', label: 'Voucher: check + two stubs' }, { value: 'three-per-page', label: 'Three checks per page' }]} required />
      <Field label="Horizontal offset (mm)" name="offsetXmm" type="number" step="0.1" min="-20" max="20" defaultValue={profile?.offset_x_mm ?? 0} hint="Positive moves right." />
      <Field label="Vertical offset (mm)" name="offsetYmm" type="number" step="0.1" min="-20" max="20" defaultValue={profile?.offset_y_mm ?? 0} hint="Positive moves down." />
      <Field label="Bank format name" name="formatName" required defaultValue={format?.name} />
      <Field label="Bank-provided account identifier" name="accountReference" required defaultValue={format?.account} hint="Copy the identifier your bank expects in its positive-pay file." />
      <Field label="Heading row" name="header" defaultValue={format?.header === false ? 'no' : 'yes'} options={[{ value: 'yes', label: 'Include column headings' }, { value: 'no', label: 'No headings' }]} required />
      <Field label="Delimiter" name="delimiter" defaultValue={format?.delimiter ?? ','} options={[{ value: ',', label: 'Comma' }, { value: ';', label: 'Semicolon' }, { value: '\t', label: 'Tab' }]} required />
      <Field label="Date format" name="dateFormat" defaultValue={format?.dateFormat ?? 'MM/DD/YYYY'} options={['YYYY-MM-DD', 'MM/DD/YYYY', 'MMDDYYYY', 'YYYYMMDD'].map(value => ({ value, label: value }))} required />
      <Field label="Amount format" name="amountFormat" defaultValue={format?.amountFormat ?? 'decimal'} options={[{ value: 'decimal', label: 'Dollars and cents (1250.00)' }, { value: 'cents', label: 'Integer cents (125000)' }]} required />
      <Field label="Issue code" name="issueCode" required defaultValue={format?.issueCode} />
      <Field label="Void code" name="voidCode" required defaultValue={format?.voidCode} />
      <div className="field field-wide"><strong>Positive-pay columns, in bank order</strong><p className="hint">Check number, date, amount and issue/void status are required. Change headings and order to match the bank’s specification.</p>
        {columns.map((col, i) => <div className="grid-form" key={i}>
          <Field label={`Column ${i + 1} field`} name={`columnField${i}`} value={col.field} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setColumns(columns.map((c, j) => j === i ? { ...c, field: e.target.value } : c))} options={Object.entries(FIELD_LABELS).map(([value, label]) => ({ value, label }))} required />
          <Field label={`Column ${i + 1} heading`} name={`columnHeader${i}`} value={col.header} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setColumns(columns.map((c, j) => j === i ? { ...c, header: e.target.value } : c))} required />
          <div className="form-end"><button type="button" className="btn btn-secondary" disabled={!i} onClick={() => { const next = [...columns]; [next[i - 1], next[i]] = [next[i], next[i - 1]]; setColumns(next) }}>Move up</button><button type="button" className="btn btn-secondary" onClick={() => setColumns(columns.filter((_, j) => j !== i))}>Remove</button></div>
        </div>)}
        <button type="button" className="btn btn-secondary" disabled={columns.length >= 7} onClick={() => { const field = Object.keys(FIELD_LABELS).find(f => !columns.some(c => c.field === f)); if (field) setColumns([...columns, { field, header: FIELD_LABELS[field] }]) }}>Add column</button>
      </div>
    </Form>
    {profile && <p><a className="btn btn-secondary" target="_blank" rel="noreferrer" href={`/api/pantry/checks/alignment/${bankId}`}>Print alignment page</a></p>}
  </Card>
}

function Write({ bankId, profile, bills, vendorChanges, reload }: { bankId: string; profile: D; bills: D[]; vendorChanges: D[]; reload: () => Promise<void> }) {
  const { state } = useShared(), [kind, setKind] = useState('bill'), [payee, setPayee] = useState('')
  const changes = (vendorId: string) => <VendorChanges changes={vendorChanges.filter(x => x.vendorId === vendorId && x.field !== 'phone')} />
  const [selected, setSelected] = useState<string[]>([]), [held, setHeld] = useState(false)
  return <Card title="Write checks"><p>Next number: <strong>{profile.next_number}</strong>. Each selected bill gets its own check. Recording an expense creates and settles its bill in the same action.</p>
    <Form label="Issue checks" onDone={async result => { setHeld(result.status === 'held'); setSelected([]); await reload() }} className="grid-form" submit={b => command('check.issue', { bankAccountId: bankId, revision: profile.revision, date: b.date,
      items: kind === 'bill' ? bills.filter(bill => selected.includes(bill.id)).map(bill => ({ className:b.className,locationName:b.locationName,projectName:b.projectName,kind, contactId: bill.vendor_id, amount: amountText(bill.open_cents), memo: b.memo || bill.reference, allocations: [{ targetId: bill.id, amount: amountText(bill.open_cents) }] }))
        : [{ className:b.className,locationName:b.locationName,projectName:b.projectName,kind, contactId: b.contactId, amount: b.amount, accountId: b.accountId, description: b.description, memo: b.memo }] })}>
      <Field label="Write as" name="kind" value={kind} options={[{ value: 'bill', label: 'Bill payments' }, { value: 'expense', label: 'Expense' }]} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setKind(e.target.value)} />
      <Field label="Check date" name="date" type="date" required defaultValue={today()} />
      {kind === 'bill' ? <div className="field field-wide"><Table heads={['Pay', 'Bill', 'Vendor', 'Open']} figures={[3]} empty="No unpaid recorded bills.">
        {bills.map(b => <tr key={b.id}><td><input type="checkbox" aria-label={`Pay bill ${b.reference}`} checked={selected.includes(b.id)} onChange={e => setSelected(e.target.checked ? [...selected, b.id] : selected.filter(id => id !== b.id))} /></td><td>{b.reference}</td><td>{b.vendor_name}{changes(b.vendor_id)}</td><td className="fig">{moneyText(b.open_cents)}</td></tr>)}
      </Table></div> : <>
        <Field label="Payee" name="contactId" value={payee} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setPayee(e.target.value)} options={contactOptions(state.contacts, 'vendor')} required />
        {changes(payee)}
        <Field label="Expense account" name="accountId" options={accountOptions(state.accounts, a => !['receivable', 'payable', 'bank'].includes(a.subtype) && ['expense', 'asset'].includes(a.type))} required />
        <Field label="Expense amount" name="amount" inputMode="decimal" required />
        <Field label="Expense description" name="description" required />
      </>}
      <DimensionFormFields label="Check" />
      <Field label="Check memo" name="memo" wide />
    </Form>
    {held && <p role="status">No checks were issued. Open First-payment holds to see which checks were saved. You can submit checks for vendors without a hold separately.</p>}
  </Card>
}

function FirstPaymentSettings({ settings, reload }: { settings: D; reload: () => Promise<void> }) {
  const { state } = useShared()
  return <Card title="First-payment threshold">
    <p>Applies across all checking accounts. Checks to one vendor count together until one is approved here or clears the bank. A sum above the threshold needs a callback and a second approver when it is the vendor’s first payment, or when somebody who may not approve payments changed the vendor’s name or mailing address. Payments the requester alone recorded count as earlier ones once they have cleared the bank and together pass the threshold. Without a threshold, Pantry shows a changed name or address beside the payee.</p>
    {state.actor.can.owner ? <Form key={settings.revision} label="Save first-payment threshold" submit={b => command('check.first-payment-settings', { ...b, revision: settings.revision })} onDone={reload}>
      <Field label={`First-payment threshold (${homeCurrency()})`} name="threshold" inputMode="decimal" defaultValue={settings.threshold_cents === null ? '' : amountText(settings.threshold_cents)} hint="Leave blank to stop creating new holds. Existing holds still need review." />
    </Form> : <p>{settings.threshold_cents === null ? 'New holds are off.' : `Current threshold is ${moneyText(settings.threshold_cents)}.`}</p>}
  </Card>
}

function FirstPaymentHolds({ holds, bills, reload }: { holds: D[]; bills: D[]; reload: () => Promise<void> }) {
  const { state } = useShared(), who = useWho(), actor = state.actor
  return <Card title="First-payment holds">
    {holds.map(h => {
      const bank = state.bankAccounts.find((b: D) => b.id === h.bank_account_id)
      const canApprove = actor.can.post && actor.email !== h.requested_by && actor.email !== h.callback_by &&
        (actor.policy?.paymentLimit == null || h.amount_cents <= actor.policy.paymentLimit)
      return <section key={h.id} className="stack">
        <h3>{h.item.payee} · {moneyText(h.amount_cents)}</h3>
        <p>{bank?.name} · {day(h.check_date)} · Requested by {who(h.requested_by)} on {day(h.requested_at)}</p>
        {h.item.kind === 'bill' ? <ul>{h.item.allocations.map((a: D) => <li key={a.targetId}>Bill {bills.find(b => b.id === a.targetId)?.reference ?? a.targetId} · {moneyText(Math.round(Number(a.amount) * 100))}</li>)}</ul> :
          <p>{h.item.description} · {state.accounts.find((a: D) => a.id === h.item.accountId)?.name ?? h.item.accountId}</p>}
        {h.item.togetherCents > 0 && <p>With other checks to this vendor that nobody has confirmed yet: <strong>{moneyText(h.item.togetherCents)}</strong>, above the threshold of {moneyText(h.threshold_cents)}.</p>}
        {h.item.memo && <p>Memo · {h.item.memo}</p>}
        {[h.item.className, h.item.locationName, h.item.projectName].some(Boolean) && <p>{[h.item.className, h.item.locationName, h.item.projectName].filter(Boolean).join(' · ')}</p>}
        <VendorChanges changes={h.changes} />
        {h.payeeChanged ? <p>The payee name changed. Cancel this hold and start again after verifying the vendor.</p> :
          !h.phone ? <p>The number on file is missing or changed. Cancel this hold and start again after verifying the vendor’s number.</p> :
          h.callback_at ? <p>Callback recorded by {who(h.callback_by)} on {day(h.callback_at)}. A different authorized person must approve and issue the check.{h.confirmPhone && ` That person first checks the new number, ${h.phone}, for example on an earlier invoice.`}</p> :
          <p>Call the vendor at the number already on file, <strong>{h.phone}</strong>, and confirm the payment details.</p>}
        <div className="form-end">
          {h.phone && !h.callback_at && actor.can.record && <Action tone="primary" run={async () => { await command('check.record-callback', { id: h.id }); await reload() }}>Record completed callback</Action>}
          {h.phone && h.callback_at && canApprove && <Action tone="primary" run={async () => { await command('check.approve-hold', { id: h.id, ...(h.confirmPhone && { confirmedPhone: h.phone }) }); await reload() }}>{h.confirmPhone ? 'I checked the new number: approve and issue check' : 'Approve and issue check'}</Action>}
          {(actor.can.owner || actor.email === h.requested_by) && <Action run={async () => { await command('check.cancel-hold', { id: h.id }); await reload() }}>Cancel hold</Action>}
        </div>
      </section>
    })}
  </Card>
}

function Batch({ batch, profile, reload }: { batch: D; profile?: D; reload: () => Promise<void> }) {
  const { state } = useShared(), [voiding, setVoiding] = useState<D | null>(null), [download, setDownload] = useState('')
  // The bank's file carries the account number, which this role sees masked.
  const restricted = (format?: D) => !!state.actor.policy?.maskBank && !!format?.columns.some((c: D) => c.field === 'account')
  return <Card title={`Checks ${batch.checks[0].number}–${batch.checks.at(-1).number}`} actions={<a className="btn btn-secondary" target="_blank" rel="noreferrer" href={`/api/pantry/checks/batches/${batch.id}/print`}>Print batch</a>}>
    <p>{day(batch.check_date)} · {batch.bank_name} · {batch.stock === 'voucher' ? 'Voucher stock' : 'Three per page'}</p>
    <Table heads={['Number', 'Payee / bills', 'Amount', 'Status', '']} figures={[2]}>{batch.checks.map((c: D) => <tr key={c.id}>
      <td>{c.number}</td><td>{c.payee}<small className="sub">{c.allocations.map((a: D) => a.reference).join(', ')}</small></td><td className="fig">{moneyText(c.amount_cents)}</td>
      <td>{c.status === 'void' ? <><Chip tone="bad">Void</Chip><small className="sub">{day(c.void_date)} · {c.void_reason}</small></> : <Chip tone={c.match_id ? 'good' : 'neutral'}>{c.match_id ? 'Cleared' : 'Issued'}</Chip>}</td>
      <td>{c.status === 'issued' && state.actor.can.post && <button type="button" className="btn btn-secondary" onClick={() => setVoiding(c)}>Void check {c.number}</button>}</td>
    </tr>)}</Table>
    {voiding && <Form label={`Confirm void ${voiding.number}`} className="grid-form" submit={b => command('check.void', { ...b, id: voiding.id })} onDone={async () => { setVoiding(null); await reload() }} secondary={<button type="button" className="btn btn-secondary" onClick={() => setVoiding(null)}>Cancel</button>}>
      <p className="field-wide">The number stays in this batch. Voiding reverses its payment and reopens the paid bills. Undo a cleared check’s bank match first.</p>
      <Field label="Void date" name="date" type="date" required defaultValue={today()} /><Field label="Void reason" name="reason" required />
    </Form>}
    {state.actor.can.record && restricted(profile?.positive_pay) && <p>Positive-pay CSV · original restricted. Ask the owner to export it.</p>}
    {state.actor.can.record && !restricted(profile?.positive_pay) && <p><Action run={async () => { const file = await command('check.export-positive-pay', { batchId: batch.id }); setDownload(file.url); await reload() }}>Export positive-pay CSV</Action>{download && <> <a className="btn btn-secondary" href={download}>Download positive-pay CSV</a></>}</p>}
    {batch.exports.length > 0 && <details><summary>Positive-pay export history ({batch.exports.length})</summary><ul>{batch.exports.map((e: D) => <li key={e.id}>{day(e.created_at)} · {e.format.name}{state.actor.can.record && restricted(e.format) ? ' · original restricted' : state.actor.can.record && <> · <a href={`/api/pantry/checks/exports/${e.id}.csv`}>Download saved CSV</a></>}</li>)}</ul><p>Each saved file retains its batch state at export. After a void, export a fresh file for the bank.</p></details>}
  </Card>
}

export function Checks() {
  const view = useView<D>('checks'), shared = useShared(), [selectedBank, setSelectedBank] = useState('')
  const banks = shared.state.bankAccounts.filter((b: D) => shared.state.accounts.find((a: D) => a.id === b.account_id)?.type === 'asset')
  const bankId = selectedBank || banks[0]?.id, profile = view.data?.profiles.find((p: D) => p.bank_account_id === bankId)
  const reload = async () => { await Promise.all([view.reload(), shared.reload()]) }
  if (!view.data) return <Loading what="checks" error={view.error} />
  if (!bankId) return <div className="stack"><Card title="Checks"><p>Add a checking account under Bank › Statements to write checks.</p></Card><FirstPaymentSettings settings={view.data.firstPayment} reload={reload} /></div>
  return <div className="stack"><Card title="Checks"><p>Write bill payments and expenses, print on preprinted bank stock, and send a positive-pay file in your bank’s format.</p><Field label="Check bank account" name="checkBank" value={bankId} options={banks.map((b: D) => ({ value: b.id, label: `${b.name} · …${b.number_last4}` }))} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setSelectedBank(e.target.value)} /></Card>
    <FirstPaymentSettings settings={view.data.firstPayment} reload={reload} />
    {view.data.holds.length > 0 && <FirstPaymentHolds holds={view.data.holds} bills={view.data.bills} reload={reload} />}
    {shared.state.actor.can.record && <div className="split split-wide-left"><div className="stack">{profile ? <Write bankId={bankId} profile={profile} bills={view.data.bills} vendorChanges={view.data.vendorChanges} reload={reload} /> : <Card title="Write checks"><p>Complete check setup for this account first.</p></Card>}</div><div className="stack"><Setup key={`${bankId}:${profile?.revision}`} bankId={bankId} profile={profile} reload={reload} /></div></div>}
    {view.data.batches.filter((b: D) => b.bank_account_id === bankId).map((b: D) => <Batch key={b.id} batch={b} profile={profile} reload={reload} />)}
    {!view.data.batches.some((b: D) => b.bank_account_id === bankId) && <Card title="Check batches"><p>No checks issued from this account yet.</p></Card>}
  </div>
}
