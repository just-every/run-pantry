// VAT and GST: a company's codes, and what a period owes with the entries behind it.
import { Fragment, useState } from 'react'
import { Action, Card, Chip, command, day, Field, Form, Loading, moneyText, Table, useShared, useView, accountOptions, type D } from './kit'

const TREATMENT: Record<string, string> = { standard: 'Standard rate', reduced: 'Reduced rate', zero: 'Zero-rated', exempt: 'Exempt', 'reverse-charge': 'Reverse charge' }
const RECORD: Record<string, string> = { invoice: 'Invoice', credit: 'Credit', 'sales-receipt': 'Sales receipt', refund: 'Refund', bill: 'Bill', 'vendor-credit': 'Vendor credit', journal: 'Journal' }
const percent = (t: D) => `${(t.treatment === 'reverse-charge' ? t.reverse_rate_milli_percent : t.rate_milli_percent) / 1000}%`

/** The codes a purchase can take. */
export const purchaseTaxOptions = (codes: D[]) => codes.filter(t => t.country).map(t => ({ value: t.id as string, label: `${t.name} (${percent(t)})` }))

/** The codes that can go on a journal line for this account: those that charge tax and post to it. */
const lineTaxOptions = (codes: D[], accountId: string) => codes.filter(t => t.account_id === accountId && t.rate_milli_percent > 0).map(t => ({ value: t.id as string, label: `${t.name} (${percent(t)})` }))

/** The tax a journal line books. Shown on a line to a tax account, or on one that carries a code already. */
export function LineTaxFields({ line, index, onChange }: { line: D; index: number; onChange: (patch: D) => void }) {
  const { state } = useShared(), options = lineTaxOptions(state.taxCodes, line.accountId), label = `Line ${index + 1}`
  if (!options.length && !line.taxCode) return null
  return <><Field label={`${label} tax code`} name={`line-${index}-taxCode`} value={line.taxCode ?? ''} onChange={(e: any) => onChange(e.target.value ? { taxCode: e.target.value } : { taxCode: '', taxSide: '', taxNet: '' })}
    options={[{ value: '', label: 'Not in the tax reports' }, ...options, ...(line.taxCode && !options.some(o => o.value === line.taxCode) ? [{ value: line.taxCode, label: 'Not a code for this account' }] : [])]} />
    {line.taxCode && <><Field label={`${label} counts as`} name={`line-${index}-taxSide`} value={line.taxSide ?? ''} onChange={(e: any) => onChange({ taxSide: e.target.value })} required empty="Choose…" options={[{ value: 'sales', label: 'Tax on sales' }, { value: 'purchases', label: 'Tax on purchases' }]} />
      <Field label={`${label} amount before tax`} name={`line-${index}-taxNet`} inputMode="decimal" value={line.taxNet ?? ''} onChange={(e: any) => onChange({ taxNet: e.target.value })} required /></>}</>
}

/** A journal line's tax in words. */
export function LineTax({ code, side, net }: { code?: string | null; side?: string; net?: number }) {
  const { state } = useShared()
  if (!code) return null
  return <small className="sub block">{(state.taxCodes as D[]).find(t => t.id === code)?.name ?? 'Retired tax code'} · tax on {side} of {moneyText(net ?? 0)} before tax</small>
}

/** Sales tax, VAT or GST, by the codes in use. */
export const taxName = (codes: (D | undefined)[]) => {
  const names = [...new Set(codes.filter(Boolean).map(t => t!.tax_name ?? 'Sales tax'))]
  return names.length === 1 ? names[0] as string : 'Sales tax'
}

export function VatCodes() {
  const { state, reload } = useShared(), codes = (state.taxCodes as D[]).filter(t => t.country)
  return <Card title="VAT and GST codes">
    <p className="hint">For a business outside the US. Add one code for each rate and treatment your accountant confirms, then choose it on sales and bills. A rate never changes: retire the code and add another.</p>
    <Table heads={['Code', 'Tax', 'Treatment', 'Rate', 'Tax account', '']} figures={[3]} empty="No VAT or GST codes.">
      {codes.map(t => <tr key={t.id}><td>{t.name}</td><td>{t.tax_name} {t.country}</td><td>{TREATMENT[t.treatment]}</td><td className="fig">{percent(t)}</td><td>{state.accounts.find((a: D) => a.id === t.account_id)?.name}</td>
        <td>{state.actor.can.post && <Action run={async () => { await command('tax-code.save', { id: t.id, revision: t.revision, retire: true }); await reload() }}>Retire</Action>}</td></tr>)}
    </Table>
    {state.actor.can.post && <Form label="Add VAT or GST code" submit={b => command('tax-code.save', b)} onDone={reload} className="grid-form">
      <Field label="VAT or GST code name" name="name" required />
      <Field label="Country" name="country" required minLength={2} maxLength={2} hint="Two letters, like IE or AU" />
      <Field label="Tax" name="taxName" required options={[{ value: 'VAT', label: 'VAT' }, { value: 'GST', label: 'GST' }]} />
      <Field label="Treatment" name="treatment" required options={Object.entries(TREATMENT).map(([value, label]) => ({ value, label }))} />
      <Field label="VAT or GST rate (%)" name="rate" inputMode="decimal" hint="Blank for zero-rated and exempt. For a reverse charge, the rate you account for yourself" />
      <Field label="Tax account" name="accountId" required options={accountOptions(state.accounts, a => a.subtype === 'tax')} />
    </Form>}
  </Card>
}

/** Tax on sales less tax on purchases. Shown only when the company has a VAT or GST code. */
export function VatOwed({ from, to, basis }: { from: string; to: string; basis: string }) {
  const { state } = useShared(), used = (state.taxCodes as D[]).some(t => t.country)
  const [purchases, setPurchases] = useState('')
  const { data: r, error } = useView<D>(used ? `tax-owed?from=${from}&to=${to}&basis=${basis}${purchases ? `&purchasesBasis=${purchases}` : ''}` : null)
  if (!used) return null
  if (!r) return <Loading error={error} what="VAT and GST for the period" />
  const names = new Map((r.codes as D[]).map(c => [c.id, c.name])), missing = r.withoutCode
  return <section className="gl-account"><h3>VAT and GST for the period {r.ledger && (r.ledger.ties ? <Chip tone="good">Ties to the ledger</Chip> : <Chip tone="bad">Does not tie to the ledger</Chip>)}</h3>
    <Field label="Count purchases" name="purchasesBasis" value={purchases} onChange={(e: any) => setPurchases(e.target.value)} empty="On the same basis as sales" options={[{ value: 'accrual', label: 'When billed' }, { value: 'cash', label: 'When paid' }]} />
    <Table heads={['', 'Amount']} figures={[1]}>
      <tr><td>Tax on sales</td><td className="fig">{moneyText(r.taxOnSales)}</td></tr>
      {r.reverseChargeDue !== 0 && <tr><td>Reverse charge due on purchases</td><td className="fig">{moneyText(r.reverseChargeDue)}</td></tr>}
      <tr><td>Less tax on purchases</td><td className="fig">{moneyText(r.taxOnPurchases)}</td></tr>
      <tr className="total"><td>{r.owed < 0 ? 'Owed to the business' : 'Owed by the business'}</td><td className="fig">{moneyText(Math.abs(r.owed))}</td></tr>
    </Table>
    <Table heads={['Code', 'Sales before tax', 'Tax on sales', 'Purchases before tax', 'Tax on purchases']} figures={[1, 2, 3, 4]}>
      {(r.codes as D[]).map(c => <tr key={c.id}><td>{c.name}</td><td className="fig">{moneyText(c.sales.net)}</td><td className="fig">{moneyText(c.sales.tax)}</td><td className="fig">{moneyText(c.purchases.net)}</td><td className="fig">{moneyText(c.purchases.tax)}</td></tr>)}
    </Table>
    <details><summary>{r.entries.length} {r.entries.length === 1 ? 'entry' : 'entries'} behind these figures</summary>
      <Table heads={['Date', 'Record', 'Code', 'Before tax', 'Tax']} figures={[3, 4]} empty="No sales or purchases with a VAT or GST code in this period.">
        {(r.entries as D[]).map((e, i) => <tr key={i}><td>{day(e.date)}</td><td>{RECORD[e.record.kind] ?? e.record.kind} {e.record.number}</td><td>{names.get(e.code)}</td><td className="fig">{moneyText(e.net)}</td><td className="fig">{moneyText(e.tax)}</td></tr>)}
      </Table></details>
    {(missing.sales !== 0 || missing.bills.length > 0 || missing.otherExpenses !== 0 || missing.waitingBills > 0) && <div className="callout callout-warn"><div><strong>Not in these figures</strong>
      {missing.sales !== 0 && <span>{moneyText(missing.sales)} of sales marked exempt without a code. </span>}
      {missing.bills.length > 0 && <span>{missing.bills.length} {missing.bills.length === 1 ? 'bill has' : 'bills have'} lines without a code: {missing.bills.map((b: D, i: number) => <Fragment key={b.id}>{i ? ', ' : ''}{b.number}</Fragment>)}. </span>}
      {missing.processorFees > 0 && <span>{moneyText(missing.processorFees)} of card processor fees without a code. </span>}
      {missing.otherExpenses !== 0 && <span>{moneyText(missing.otherExpenses)} of expenses recorded without a bill. </span>}
      {missing.waitingBills > 0 && <span>{missing.waitingBills} {missing.waitingBills === 1 ? 'bill waits' : 'bills wait'} to be posted.</span>}</div></div>}
    {r.movedIn && <details><summary>{r.movedIn.items.length} {r.movedIn.items.length === 1 ? 'payment' : 'payments'} on items from the earlier books, tax not included</summary>
      <p className="hint">The <a href="/app/move-in">Move in</a> page says what each of these still waits for. Then their tax counts here.</p>
      <Table heads={['Date', 'Record', 'With', 'Paid']} figures={[3]}>
        {(r.movedIn.items as D[]).map((e, i) => <tr key={i}><td>{day(e.date)}</td><td>{RECORD[e.kind]} {e.number}</td><td>{e.party}</td><td className="fig">{moneyText(e.amount)}</td></tr>)}
      </Table></details>}
    <ul className="hint">{(r.restsOn as string[]).map(line => <li key={line}>{line}</li>)}</ul>
  </section>
}
