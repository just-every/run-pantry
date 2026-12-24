import { DimensionFields } from './dimensions'
// Invoice and credit drafts, and the service lines recurring invoices share. A
// line without a tax code is shown as needing a decision; approval is refused
// until every line has one.
import { useState } from 'react'
import { invoiceFieldValue, ORDER_REFERENCE } from '../pantry/invoice-fields'
import { InvoiceDocumentPreview } from './invoice-templates'
import { accountOptions, Card, command, contactOptions, Field, Table, today, moneyText, useShared, useView, type D } from './kit'
import { addressMatches, ADDRESS_TAX, taxAmount, type JurisdictionTax, type TaxAddress } from '../pantry/address-tax'
import { taxName } from './vat'

export type Line ={ description: string; quantity: string; rate: string; accountId: string; taxCode: string; itemId?: string; billableExpenseId?: string; expenseRevision?: string; className?:string;locationName?:string;projectName?:string }
export const blank = (accountId = ''): Line => ({ description: '', quantity: '1', rate: '', accountId, taxCode: '' })
export const cents = (v: string) => /^\d+(\.\d{1,2})?$/.test(v.replace(/,/g, '').trim()) ? Math.round(Number(v.replace(/,/g, '')) * 100) : 0
export const qty = (v: string) => /^\d+(\.\d{1,3})?$/.test(v.trim()) ? Number(v) : 0

/** The day `days` after a YYYY-MM-DD date, on the calendar. */
export function addDays(day: string, days: number) {
  const [y, m, d] = day.split('-').map(Number), t = new Date(Date.UTC(y, m - 1, d + days))
  return t.toISOString().slice(0, 10)
}

/** The number the next invoice or credit takes, as the server gives it when the field is left blank. */
export function nextNumber(invoices: D[], kind: 'invoice' | 'credit') {
  const prefix = kind === 'invoice' ? 'INV-' : 'CR-'
  const n = invoices.map(i => String(i.number ?? '')).filter(x => x.startsWith(prefix)).map(x => Number(x.slice(prefix.length))).filter(Number.isInteger).reduce((m, x) => Math.max(m, x), 0)
  return prefix + String(n + 1).padStart(4, '0')
}

export function InvoiceEditor({ invoice, creditFor, invoices = [], onDone, onCancel }: { invoice?: D; creditFor?: D; invoices?: D[]; onDone: (saved: D) => void | Promise<void>; onCancel: () => void }) {
  const { state } = useShared()
  const { data: documents } = useView<D>('invoice-documents')
  const [templateId, setTemplateId] = useState(invoice?.document_template_id ?? ''), [customFields, setCustomFields] = useState<D>(JSON.parse(invoice?.document_values ?? '{}'))
  const income = accountOptions(state.accounts, a => a.type === 'income')
  const source = invoice ?? creditFor
  const [lines, setLines] = useState<Line[]>(source?.lines?.length ? source.lines.map((l: D) => ({ billableExpenseId: creditFor ? undefined : l.billable_expense_id ?? undefined, className:l.class_name,locationName:l.location_name,projectName:l.project_name,...(l.item_id ? { itemId: l.item_id } : {}), description: l.description, quantity: String(l.quantity_milli / 1000), rate: (l.unit_cents / 100).toFixed(2), accountId: l.account_id, taxCode: creditFor ? l.tax_code ?? '' : ('chosen_tax_code' in l ? l.chosen_tax_code : l.tax_code) ?? '' })) : [blank(income[0]?.value)])
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const kind = creditFor || invoice?.kind === 'credit' ? 'credit' : 'invoice'
  // The due date follows the customer's terms from the issue date until the person types one.
  const [customer, setCustomer] = useState<string>(source?.customer_id ?? ''), [issue, setIssue] = useState<string>(invoice?.issue_date ?? today())
  const [destination, setDestination] = useState<string>(source?.destination_state ?? '')
  const { data: waiting, error: expenseError, reload: reloadExpenses } = useView<D>(
    kind === 'invoice' && customer && state.actor.role !== 'sales' ? `billable-expenses?customerId=${encodeURIComponent(customer)}` : null)
  const originalExpenseIds: string[] = (invoice?.lines ?? []).flatMap((l: D) => l.billable_expense_id ? [l.billable_expense_id] : [])
  const keptExpenseIds = new Set(lines.map(l => l.billableExpenseId))
  const hasSavedExpense = originalExpenseIds.some(id => keptExpenseIds.has(id))
  const addExpense = (expense: D) => {
    const linked: Line = { ...blank(income[0]?.value), description: expense.description, rate: (expense.charge_cents / 100).toFixed(2),
      billableExpenseId: expense.id, expenseRevision: expense.revision, projectName: expense.project_dimension ?? undefined }
    setLines(ls => ls.length === 1 && !ls[0].description.trim() && !ls[0].rate.trim() && !ls[0].itemId ? [linked] : [...ls, linked])
  }
  const [addressSource, setAddressSource] = useState<TaxAddress['source'] | ''>(invoice?.tax_address?.source ?? '')
  const [street, setStreet] = useState<string>(invoice?.tax_address?.street ?? '')
  const [city, setCity] = useState<string>(invoice?.tax_address?.city ?? '')
  const [postalCode, setPostalCode] = useState<string>(invoice?.tax_address?.postalCode ?? '')
  const taxAddress = addressSource ? { source: addressSource, state: destination, street, city, postalCode } : null
  const codes: D[] = [...state.taxCodes]
  if (kind === 'credit') for (const l of source?.lines ?? []) {
    if (!l.tax_jurisdictions || codes.some(t => t.id === l.tax_code)) continue
    codes.push({ id: l.tax_code, name: 'Original address tax rate', jurisdictions: JSON.stringify(l.tax_jurisdictions),
      rate_milli_percent: l.tax_jurisdictions.reduce((sum: number, part: JurisdictionTax) => sum + part.rateMilliPercent, 0) })
  }
  const matches = addressMatches(taxAddress, codes), addressRate = matches.length === 1 ? matches[0] : undefined
  const taxChoices = lines.map(l => {
    const item = state.items?.find((it: D) => it.id === l.itemId)
    if (item?.tax_category === 'non-taxable') return 'exempt'
    if (l.taxCode) return l.taxCode
    if (taxAddress) return ADDRESS_TAX
    return codes.some(t => t.id === item?.tax_code) ? item.tax_code : ''
  })
  const { data: exemptions } = useView<D>('exemptions')
  const certificate = kind === 'invoice' && destination ? exemptions?.certificates.filter((e: D) => e.active && e.customer_id === customer && e.states.includes(destination.toUpperCase()) && e.valid_from <= issue && e.valid_from <= exemptions.today && e.expires_on >= issue && e.expires_on >= exemptions.today).sort((a: D, b: D) => b.expires_on.localeCompare(a.expires_on))[0] : null
  const effectiveLines = lines.map((l, i) => ({ ...l, taxCode: certificate ? 'exempt'
    : taxChoices[i] === ADDRESS_TAX ? addressRate?.id ?? '' : taxChoices[i] }))
  const { tax, subtotal, missing } = lineTotals(effectiveLines, codes)
  const [due, setDue] = useState<string | null>(invoice?.due_date ?? null)
  const contact = state.contacts.find((c: D) => c.id === customer)
  const effectiveTemplateId = templateId || contact?.invoice_template_id || documents?.settings.default_template_id
  const template = documents?.templates.find((t: D) => t.id === effectiveTemplateId)
  const [reference, setReference] = useState<string>(invoiceFieldValue(customFields, ORDER_REFERENCE.key) ?? '')
  const ownReference = !template?.fields.some((f: D) => f.key === ORDER_REFERENCE.key)
  const terms = contact?.invoice_terms_override ? contact.terms_days : template?.termsDays
  const dueShown = due ?? (customer && terms !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(issue) ? addDays(issue, Number(terms)) : '')
  return <form className="invoice-editor" onSubmit={async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.currentTarget))
    setBusy(true); setError('')
    try { await onDone(await command('invoice.save-draft', { ...f, customerId: customer, kind, taxAddress, releaseExpenseIds: originalExpenseIds.filter(id => !keptExpenseIds.has(id)), creditFor: creditFor?.id ?? invoice?.credit_for, id: invoice?.id, revision: invoice?.revision, templateId: effectiveTemplateId, customFields: { [ORDER_REFERENCE.key]: reference, ...Object.fromEntries((template?.fields ?? []).map((f: D) => [f.key, invoiceFieldValue(customFields, f.key) ?? f.defaultValue])) }, lines })) } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }}>
    <div className="split split-wide-left">
      <div className="stack">
        <Card title={kind === 'credit' ? `Credit for ${creditFor?.number ?? ''}` : 'Invoice details'}>
          <div className="grid-form">
            <Field label="Customer" name="customerId" value={customer} onChange={(e: any) => {
              setCustomer(e.target.value); setTemplateId(''); setCustomFields({}); setReference('')
              setLines(ls => {
                const remaining = ls.filter(l => !l.billableExpenseId)
                return remaining.length ? remaining : [blank(income[0]?.value)]
              })
            }} required disabled={hasSavedExpense} options={contactOptions(state.contacts, 'customer')}
              hint={hasSavedExpense ? 'Remove the linked expenses before changing the customer.' : undefined} />
            <Field label={kind === 'credit' ? 'Credit number' : 'Invoice number'} name="number" key={invoice?.id ?? (kind === 'invoice' ? documents?.nextNumber : 'credit')} defaultValue={invoice?.number ?? (kind === 'invoice' ? documents?.nextNumber ?? '' : nextNumber(invoices, kind))} required hint={invoice ? undefined : 'The next number in sequence; change it if you need to'} />
            {!taxAddress && <Field label="Ship-to / destination state" name="destinationState" value={destination} onChange={(e: any) => setDestination(e.target.value.toUpperCase())} maxLength={2} hint="Two-letter US state code. Required to apply a customer exemption certificate." />}
            <Field label="Issue date" name="issueDate" type="date" value={issue} onChange={(e: any) => setIssue(e.target.value)} required />
            <Field label="Due date" name="dueDate" type="date" value={dueShown} onChange={(e: any) => setDue(e.target.value)} hint={due === null && customer && terms !== undefined ? `${terms} days after the issue date` : undefined} />
            {ownReference && <Field label="Order or reference number" name="orderReference" value={reference} onChange={(e: any) => setReference(e.target.value)} maxLength={300} hint="The customer’s own number, printed near the top" />}
          </div>
        </Card>
        {kind === 'invoice' && <Card title="Sales tax address">
          <div className="grid-form">
            <Field label="Calculate tax from" name="addressSource" value={addressSource} empty="Choose tax by line" options={[{ value: 'service', label: 'Service address' }, { value: 'ship-to', label: 'Ship-to address' }]} onChange={(e: any) => {
              const next = e.target.value
              setAddressSource(next)
              if (next && !addressSource) setLines(ls => ls.map(l => l.taxCode === 'exempt' ? l : { ...l, taxCode: '' }))
              if (!next) setLines(ls => ls.map(l => l.taxCode === ADDRESS_TAX ? { ...l, taxCode: '' } : l))
            }} />
            {taxAddress && <>
              <Field label="Tax address street" name="taxStreet" value={street} onChange={(e: any) => setStreet(e.target.value)} required maxLength={200} />
              <Field label="Tax address city" name="taxCity" value={city} onChange={(e: any) => setCity(e.target.value)} required maxLength={100} />
              <Field label="Tax address state" name="destinationState" value={destination} onChange={(e: any) => setDestination(e.target.value.toUpperCase())} required maxLength={2} />
              <Field label="Tax address ZIP code" name="taxPostalCode" value={postalCode} onChange={(e: any) => setPostalCode(e.target.value)} required maxLength={10} inputMode="numeric" />
            </>}
          </div>
          {taxAddress && <p className="hint" role="status">{addressRate ? `Matched ${addressRate.name} at ${(addressRate.rate_milli_percent / 1000).toFixed(3)}%.`
            : matches.length > 1 ? 'More than one tax code matches this address. Choose a code or exemption on each unresolved line.'
            : 'No tax code matches this address. Check the address or choose the tax treatment by line.'}</p>}
        </Card>}
        <Card title="Invoice presentation">
          <Field label="Invoice template" name="templateId" value={effectiveTemplateId ?? ''} onChange={(e: any) => { setTemplateId(e.target.value); setCustomFields({}) }} required options={(documents?.templates ?? []).map((t: D) => ({ value: t.id, label: t.name }))} />
          {(template?.fields ?? []).map((f: D) => <Field key={f.key} label={f.label} name={`custom-${f.key}`} value={invoiceFieldValue(customFields, f.key) ?? f.defaultValue} onChange={(e: any) => setCustomFields(v => ({ ...v, [f.key]: e.target.value }))} />)}
          <p className="hint">The selected template is saved with this draft. Preview the saved draft before approval.</p>
        </Card>
        {invoice?.id && <InvoiceDocumentPreview invoiceId={invoice.id} />}
        {certificate && <div className="callout" role="status"><strong>{state.actor.role === 'sales' ? 'Customer certificate' : `Certificate ${certificate.certificate_number}`} applies in {destination}</strong><span>Exempt through {certificate.expires_on}. {state.actor.role !== 'sales' && <><a href={`/api/pantry/documents/${certificate.document_id}`}>View certificate</a>. </>}Your line tax choices below are kept for when the certificate no longer applies.</span></div>}
        {invoice?.exemption && !certificate && <div className="callout callout-warn" role="status"><strong>Review tax treatment</strong><span>The earlier certificate no longer applies to these details. Saving uses your original line tax choices.</span></div>}
        {!!waiting?.expenses.length && <Card title="Billable expenses">
          <Table heads={['Expense', 'Cost', 'Markup', 'Charge', '']} figures={[1, 2, 3]}>
            {waiting.expenses.map((expense: D) => <tr key={expense.id}>
              <td><span>{expense.description}</span>{expense.project_name && <small className="sub block">{expense.project_name}</small>}</td>
              <td className="fig">{moneyText(expense.cost_cents)}</td><td className="fig">{expense.markup_bps / 100}%</td>
              <td className="fig">{moneyText(expense.charge_cents)}</td>
              <td><button type="button" className="btn btn-secondary" disabled={keptExpenseIds.has(expense.id)}
                onClick={() => addExpense(expense)}>{keptExpenseIds.has(expense.id) ? 'Added' : 'Add expense'}</button></td>
            </tr>)}
          </Table>
        </Card>}
        {expenseError && <p role="alert" className="error">{expenseError} <button type="button" className="btn btn-link" onClick={() => void reloadExpenses()}>Retry loading expenses</button></p>}
        <ServiceLines lines={lines} setLines={setLines} validateTax={!!invoice} taxPrompt="Choose tax code"
          taxChoices={taxChoices} taxCodes={codes} addressTax={!!taxAddress} addressRate={addressRate} exemptByCertificate={!!certificate} />
        <Card title="Memo"><Field label="Memo on the invoice" name="memo" type="textarea" defaultValue={invoice?.memo} wide /></Card>
      </div>
      <Card title={kind === 'credit' ? 'Credit summary' : 'Invoice summary'}>
        <dl className="summary"><div><dt>Subtotal</dt><dd>{moneyText(subtotal)}</dd></div><div><dt>{taxName(lines.map(l => codes.find(t => t.id === l.taxCode)))}</dt><dd>{moneyText(tax)}</dd></div><div className="total"><dt>Total</dt><dd>{moneyText(subtotal + tax)}</dd></div></dl>
        {missing > 0 && (invoice || lines.some(l => l.description.trim() || l.rate.trim() || l.itemId)) && <div className="callout callout-warn" role="status"><strong>Tax treatment needed before approval</strong><span>{missing} line{missing === 1 ? ' is' : 's are'} missing a sales tax code. Choose a code or mark the line exempt.</span></div>}
        <div className="form-end column"><button className="btn btn-primary btn-block" disabled={busy || !documents}>{busy ? 'Saving…' : 'Save draft'}</button><button type="button" className="btn btn-secondary btn-block" disabled={busy} onClick={onCancel}>Cancel</button>{error && <p role="alert" className="error">{error}</p>}</div>
      </Card>
    </div>
  </form>
}

/** Totals as the server computes them: quantity × rate, tax rounded per line. */
export function lineTotals(lines: Line[], taxCodes: D[]) {
  const amounts = lines.map(l => Math.round(qty(l.quantity) * cents(l.rate)))
  const resolved = lines.map(l => taxCodes.find(t => t.id === l.taxCode))
  const tax = resolved.reduce((sum, code, i) => sum + (code && Number.isSafeInteger(amounts[i])
    ? taxAmount(amounts[i], code.rate_milli_percent, code.jurisdictions ? JSON.parse(code.jurisdictions) : null) : 0), 0)
  return { amounts, tax, subtotal: amounts.reduce((s, a) => s + a, 0), missing: lines.filter((l, i) => l.taxCode !== 'exempt' && !resolved[i]).length }
}

/** The service lines table, shared by invoices and recurring invoices. */
export function ServiceLines({ lines, setLines, validateTax = true, taxPrompt = 'Tax treatment needed', taxChoices, taxCodes, addressTax, addressRate, exemptByCertificate }: {
  lines: Line[]; setLines: (f: (ls: Line[]) => Line[]) => void; validateTax?: boolean; taxPrompt?: string
  taxChoices?: string[]; taxCodes?: D[]; addressTax?: boolean; addressRate?: D; exemptByCertificate?: boolean
}) {
  const { state } = useShared()
  const income = accountOptions(state.accounts, a => a.type === 'income')
  const codes: D[] = taxCodes ?? state.taxCodes
  const { amounts } = lineTotals(lines, codes)
  const set = (i: number, patch: Partial<Line>) => setLines(ls => ls.map((l, j) => j === i ? { ...l, ...patch } : l))
  const items: D[] = state.items ?? []
  // Choosing a product or service fills the line from it (ITEM-001); its income account then stays the item's.
  const pick = (i: number, id: string) => {
    const it = items.find(x => x.id === id)
    set(i, it ? { itemId: it.id, description: it.description || it.name, rate: (it.rate_cents / 100).toFixed(2), accountId: it.income_account_id, taxCode: it.tax_category === 'non-taxable' ? 'exempt' : taxChoices ? '' : it.tax_code ?? '' } : { itemId: undefined })
  }
  return <Card title="Service lines" actions={<button type="button" className="btn btn-secondary" onClick={() => setLines(ls => [...ls, blank(income[0]?.value)])}>Add line</button>}>
    <div className="table-wrap"><table className="ledger lines-editor service-lines"><thead><tr><th>#</th><th>Item and description</th><th className="fig">Quantity</th><th className="fig">Rate</th><th className="fig">Amount</th><th>Account and tax</th><th /></tr></thead>
      <tbody>{lines.map((l, i) => {
        const choice = taxChoices?.[i] ?? l.taxCode
        const hasDecision = choice === 'exempt' || (choice === ADDRESS_TAX ? !!addressRate : codes.some(t => t.id === choice))
        const needsDecision = !exemptByCertificate && !hasDecision && Boolean(validateTax || l.description.trim() || l.rate.trim() || l.itemId)
        return <tr key={i}>
        <td data-label="#">{i + 1}</td>
        <td data-label="Item and description"><div className="stack" style={{ gap: 6 }}>{l.billableExpenseId ? <small>Billable expense</small> : <select aria-label={`Line ${i + 1} product or service`} value={l.itemId ?? ''} onChange={e => pick(i, e.target.value)}><option value="">No item</option>{items.filter(it => it.active || it.id === l.itemId).map(it => <option key={it.id} value={it.id}>{it.name}{it.sku ? ` · ${it.sku}` : ''}{it.active ? '' : ' (inactive)'}</option>)}</select>}<input aria-label={`Line ${i + 1} description`} value={l.description} readOnly={!!l.billableExpenseId} onChange={e => set(i, { description: e.target.value })} required /><DimensionFields line={l} index={i} onChange={patch=>set(i,patch)} /></div></td>
        <td data-label="Quantity"><input aria-label={`Line ${i + 1} quantity`} className="fig narrow" inputMode="decimal" value={l.quantity} readOnly={!!l.billableExpenseId} onChange={e => set(i, { quantity: e.target.value })} required /></td>
        <td data-label="Rate"><input aria-label={`Line ${i + 1} rate`} className="fig narrow" inputMode="decimal" value={l.rate} readOnly={!!l.billableExpenseId} onChange={e => set(i, { rate: e.target.value })} required /></td>
        <td data-label="Amount" className="fig">{moneyText(amounts[i])}</td>
        <td data-label="Account and tax" className="line-account-tax"><div className="stack" style={{ gap: 6 }}><label className="field"><span>Income account</span><select aria-label={`Line ${i + 1} income account`} disabled={!!l.itemId} value={l.accountId} onChange={e => set(i, { accountId: e.target.value })} required><option value="">Choose…</option>{income.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
          <label className="field"><span>Sales tax code</span><select aria-label={`Line ${i + 1} sales tax code`} disabled={items.find(it => it.id === l.itemId)?.tax_category === 'non-taxable'} className={needsDecision ? 'needs-decision' : ''} aria-invalid={needsDecision || undefined} value={choice} onChange={e => set(i, { taxCode: e.target.value })}>
            {!addressTax && <option value="">{taxPrompt}</option>}
            {(addressTax || choice === ADDRESS_TAX) && <option value={ADDRESS_TAX}>{addressRate ? `Use invoice address · ${addressRate.name}` : 'Use invoice address · tax decision needed'}</option>}
            {choice && choice !== 'exempt' && choice !== ADDRESS_TAX && !codes.some(t => t.id === choice) && <option value={choice} disabled>Tax code unavailable</option>}
            <option value="exempt">Exempt / not taxable</option>{codes.map(t => <option key={t.id} value={t.id}>{t.name} ({(t.rate_milli_percent / 1000).toFixed(3)}%)</option>)}
          </select></label></div></td>
        <td>{(lines.length > 1 || l.billableExpenseId) && <button type="button" className="btn btn-link"
          onClick={() => setLines(ls => ls.length === 1 ? [blank(income[0]?.value)] : ls.filter((_, j) => j !== i))}>Remove</button>}</td>
      </tr>})}</tbody></table></div>
  </Card>
}
