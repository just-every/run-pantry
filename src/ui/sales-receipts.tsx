import { useRef, useState, type ChangeEvent } from 'react'
import { DimensionFormFields } from './dimensions'
import { Action, Card, Chip, command, contactOptions, day, Field, Form, Loading, Table, today, moneyText, useShared, useView, type D } from './kit'

const methods = [{ value: 'cash', label: 'Cash' }, { value: 'check', label: 'Check' }]

function ReceiptForm({ onDone }: { onDone: (number: string) => Promise<void> }) {
  const { state } = useShared()
  const { data, error } = useView<D>('invoice-documents')
  const [requestId] = useState(() => crypto.randomUUID())
  const requestField = useRef<HTMLInputElement>(null)
  const [method, setMethod] = useState('cash')
  const [customerId, setCustomerId] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [preview, setPreview] = useState<D>()
  const [lineKeys, setLineKeys] = useState([0])
  const items = state.items.filter((i: D) => i.active)
  if (!items.length) return <p>Add a product or service in <a href="/app/sales?tab=items">Products &amp; services</a> before recording a receipt.</p>
  if (!data) return <Loading error={error} what="receipt templates" />
  const customer = state.contacts.find((c: D) => c.id === customerId)
  const template = data.templates.find((t: D) => t.id === (templateId || customer?.invoice_template_id || data.settings.default_template_id))
  const customFields = template?.fields ?? []
  const payload = (fields: D) => ({
    requestId, date: fields.date, customerId: fields.customerId, method: fields.method, reference: fields.reference,
    className: fields.className, locationName: fields.locationName, projectName: fields.projectName,
    templateId: fields.templateId,
    documentValues: Object.fromEntries(customFields.map((f: D) => [f.key, fields[`custom-${f.key}`]])),
    lines: lineKeys.map(key => ({ itemId: fields[`item-${key}`], quantity: fields[`quantity-${key}`] })),
  })
  const showPreview = async () => {
    const form = requestField.current?.form
    if (!form?.reportValidity()) return
    const body = payload(Object.fromEntries(new FormData(form)))
    const result = await command('sales-receipt.preview', body)
    if (JSON.stringify(body) === JSON.stringify(payload(Object.fromEntries(new FormData(form))))) {
      setPreview({ ...result, input: JSON.stringify(body) })
    }
  }
  const options = items.map((i: D) => {
    const tax = state.taxCodes.find((t: D) => t.id === i.tax_code && t.active)
    const treatment = i.tax_category !== 'taxable' ? 'Non-taxable' : tax?.name ?? 'Tax code needed'
    return { value: i.id, label: `${i.name} · ${moneyText(i.rate_cents)} · ${treatment}` }
  })
  return <div onChange={() => setPreview(undefined)}>
    <Form label="Record sales receipt" secondary={<Action run={showPreview}>Preview receipt</Action>} submit={fields => {
      const body = payload(fields)
      return command('sales-receipt.record', { ...body, previewRevision: preview?.input === JSON.stringify(body) ? preview.revision : undefined })
    }} onDone={result => onDone(result.number)}>
    <input type="hidden" ref={requestField} />
    <div className="grid-form">
      <Field label="Sale date" name="date" type="date" defaultValue={today()} required />
      <Field label="Customer" name="customerId" empty="Walk-in customer" options={contactOptions(state.contacts, 'customer')} value={customerId}
        onChange={(e: ChangeEvent<HTMLSelectElement>) => setCustomerId(e.target.value)} />
      <Field label="Payment method" name="method" options={methods} value={method} required onChange={(e: ChangeEvent<HTMLSelectElement>) => setMethod(e.target.value)} />
      <Field label={method === 'check' ? 'Check number' : 'Payment reference'} name="reference" maxLength={80} required={method === 'check'} />
      <DimensionFormFields label="Sale" />
      <Field label="Receipt template" name="templateId" empty={templateId ? 'Use default' : `Default · ${template?.name ?? 'Invoice template'}`}
        options={data.templates.map((t: D) => ({ value: t.id, label: t.name }))} value={templateId}
        onChange={(e: ChangeEvent<HTMLSelectElement>) => setTemplateId(e.target.value)} />
      {customFields.map((f: D) => <Field key={template.id + ':' + f.key} label={f.label} name={`custom-${f.key}`} defaultValue={f.defaultValue} maxLength={300} />)}
    </div>
    {lineKeys.map((key, index) => <div key={key} className="grid-form">
      <Field label={`Item ${index + 1}`} name={`item-${key}`} required options={options} />
      <Field label={`Quantity ${index + 1}`} name={`quantity-${key}`} defaultValue="1" inputMode="decimal" required />
      {lineKeys.length > 1 && <button type="button" className="btn btn-secondary" onClick={() => { setLineKeys(keys => keys.filter(k => k !== key)); setPreview(undefined) }}>Remove item {index + 1}</button>}
    </div>)}
    <button type="button" className="btn btn-secondary" disabled={lineKeys.length >= 20} onClick={() => { setLineKeys(keys => [...keys, keys.at(-1)! + 1]); setPreview(undefined) }}>Add item</button>
    </Form>
    {preview && <Card title="Receipt preview">
      <dl className="facts">{preview.document.totals.map(([label, value]: string[]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <p><a download="sales-receipt-preview.pdf" href={`data:application/pdf;base64,${preview.pdfBase64}`}>Download preview PDF</a></p>
    </Card>}
  </div>
}

function MatchDeposit({ deposit, onDone }: { deposit: D; onDone: () => Promise<void> }) {
  const { data, error } = useView<D>(`sales-receipts/deposits/${deposit.id}/lines`)
  if (!data) return <Loading error={error} what="bank deposit lines" />
  if (!data.lines.length) return <p className="hint">No unmatched line for this amount. Sync your feed or import the statement in <a href="/app/bank">Banking</a>.</p>
  return <Form label="Match deposit" onDone={onDone} submit={b => command('match.approve', {
    bankLineIds: [b.bankLineId], journalLineIds: [deposit.posting_id],
  })}>
    <Field label="Bank deposit line" name="bankLineId" required options={data.lines.map((line: D) => ({
      value: line.id, label: `${day(line.posted_date)} · ${line.description}`,
    }))} />
  </Form>
}

export function SalesReceipts() {
  const { data, error, reload } = useView<D>('sales-receipts')
  const { state, reload: reloadShared } = useShared()
  const [recorded, setRecorded] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [matching, setMatching] = useState('')
  const [depositVersion, setDepositVersion] = useState(0)
  if (!data) return <Loading error={error} what="sales receipts" />
  const canRecord = state.actor.can.record
  const banks = state.bankAccounts.filter((b: D) => state.accounts.some((a: D) => a.id === b.account_id && a.active && a.type === 'asset' && a.subtype === 'bank'))
  const selected = data.receipts.filter((r: D) => r.status === 'undeposited' && picked.includes(r.id))
  const refresh = async () => { await reload(); await reloadShared() }
  return <>
    {state.actor.can.post && <Card title="Record an in-person sale">
      <p className="hint">Cash and checks go to Payments to deposit until you record the bank deposit.</p>
      {recorded && <p role="status">Recorded {recorded}.</p>}
      <ReceiptForm key={recorded} onDone={async number => { setRecorded(number); await refresh() }} />
    </Card>}
    <Card title="Sales receipts">
      <Table heads={['Receipt', 'Date', 'Customer', 'Payment', 'Total', 'Status', '']} figures={[4]} empty="No sales receipts yet.">
        {data.receipts.map((r: D) => <tr key={r.id}>
          <td><a href={`/app/books/entry/${r.journal_id}`}>{r.number}</a></td><td>{day(r.sale_date)}</td><td>{r.customer_name ?? 'Walk-in customer'}</td>
          <td>{r.method === 'cash' ? 'Cash' : 'Check'}{r.reference && ` · ${r.reference}`}</td><td className="fig">{moneyText(r.total_cents)}</td>
          <td><Chip tone={r.status === 'deposited' ? 'good' : 'neutral'}>{r.status === 'undeposited' ? 'Undeposited' : r.status === 'deposited' ? 'Deposited' : 'Reversed'}</Chip></td>
          <td><a href={`/api/pantry/sales-receipts/${r.id}/pdf`} target="_blank" rel="noopener" aria-label={`Print receipt ${r.number} (PDF)`}>Print PDF</a></td>
        </tr>)}
      </Table>
    </Card>
    <Card title="Bank deposits">
      {canRecord && data.receipts.some((r: D) => r.status === 'undeposited') && (banks.length ?
        <Form key={depositVersion} label="Record bank deposit" submit={b => command('sales-receipt.deposit', { ...b, receiptIds: selected.map((r: D) => r.id) })}
          onDone={async () => { setPicked([]); setDepositVersion(version => version + 1); await refresh() }}>
          <fieldset>
            <legend>Undeposited receipts</legend>
            {data.receipts.filter((r: D) => r.status === 'undeposited').map((r: D) => <label className="check" key={r.id}>
              <input type="checkbox" checked={picked.includes(r.id)} disabled={picked.length >= 50 && !picked.includes(r.id)}
                onChange={e => setPicked(e.target.checked ? [...picked, r.id] : picked.filter(id => id !== r.id))} />
              {r.number} · {day(r.sale_date)} · {moneyText(r.total_cents)}
            </label>)}
          </fieldset>
          <p className="hint">Selected total {moneyText(selected.reduce((sum: number, r: D) => sum + r.total_cents, 0))}</p>
          <div className="grid-form">
            <Field label="Deposit date" name="date" type="date" defaultValue={today()} required />
            <Field label="Deposit to bank account" name="bankAccountId" required options={banks.map((b: D) => ({ value: b.id, label: b.name }))} />
            <DimensionFormFields label="Bank deposit" />
          </div>
        </Form> : <p>Add a checking or savings account in <a href="/app/bank">Banking</a> to record a deposit.</p>)}
      <Table heads={['Date', 'Bank account', 'Receipts', 'Total', 'Status']} figures={[3]} empty="No sales deposits yet.">
        {data.deposits.map((d: D) => <tr key={d.id}>
          <td><a href={`/app/books/entry/${d.journal_id}`}>{day(d.deposit_date)}</a></td><td>{d.bank_name}</td><td>{d.receipt_numbers}</td><td className="fig">{moneyText(d.total_cents)}</td>
          <td>{d.match_id ? <Chip tone="good">Matched</Chip> : canRecord ?
            <button type="button" className="btn btn-secondary" onClick={() => setMatching(matching === d.id ? '' : d.id)} aria-expanded={matching === d.id}>Find bank line</button> :
            <Chip tone="neutral">Unmatched</Chip>}</td>
        </tr>)}
      </Table>
      {canRecord && data.deposits.filter((d: D) => d.id === matching && !d.match_id).map((d: D) => <MatchDeposit key={d.id} deposit={d} onDone={async () => { setMatching(''); await refresh() }} />)}
    </Card>
  </>
}
