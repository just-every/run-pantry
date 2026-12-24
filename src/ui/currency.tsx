import { useState, type ChangeEvent } from 'react'
import { Action, Card, Details, Field, Form, Loading, PageHead, Table, amountText, command, currencyKnown, day, moneyText, useView, type D } from './kit'

type Option = { value: string; label: string }
type RateOption = Option & { currency: string; date: string; monthEnd: boolean }

const rateText = (value: number) => (value / 100000000).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')
const gainLoss = (difference: number) => difference
  ? `${moneyText(Math.abs(difference))} ${difference > 0 ? 'loss' : 'gain'}`
  : 'No exchange gain or loss'

function ConfirmForeignAmount({ bills, currency, rates, reload }: { bills: D[]; currency: string; rates: RateOption[]; reload: () => Promise<void> }) {
  const [kind, setKind] = useState('bill'), [selected, setSelected] = useState('')
  const bill = bills.find(b => b.id === selected)
  return <Card title="Confirm an existing record">
    <p>Use the original foreign amount and its issue-date rate. The existing record keeps its {currency} total. Invoice PDFs and approval limits still use {currency}.</p>
    <Form label="Confirm foreign amount worksheet" submit={b => command('currency.link', {
      ...b, kind, ...(kind === 'bill' ? { targetId: selected, revision: bill?.revision } : {}), confirm: b.confirm === 'on',
    })} onDone={async () => { setSelected(''); await reload() }}>
      <Field label="Record type" name="kind" required value={kind} onChange={(e: ChangeEvent<HTMLSelectElement>) => setKind(e.target.value)}
        options={[{ value: 'invoice', label: 'Invoice' }, { value: 'bill', label: 'Bill' }]} />
      {kind === 'bill' ? <Field label="Recorded bill" name="bill" required value={selected} onChange={(e: ChangeEvent<HTMLSelectElement>) => setSelected(e.target.value)}
        options={bills.map(b => ({ value: b.id, label: `${b.reference} · ${b.vendor} · ${b.bill_date} · ${moneyText(b.total_cents)}` }))}
        empty={bills.length ? 'Choose…' : 'No unconfirmed recorded bills'} /> : kind === 'invoice' && <>
        <Field label="Record reference" name="targetId" required />
        <Field label="Current version" name="revision" required />
      </>}
      <Field key={kind + selected} label="Issue-date rate" name="rateId" required options={kind === 'bill' ? rates.filter(r => r.date === bill?.bill_date) : rates} />
      <Field label="Original foreign total" name="amount" required />
      <label><input type="checkbox" name="confirm" required /> I confirm the original amount, source rate and original record.</label>
    </Form>
  </Card>
}

function ReviewJournal({ date, title, lines, accounts }: { date: string; title: string; lines: D[]; accounts: D[] }) {
  return <>
    <h4>{title} · {day(date)}</h4>
    <Table heads={['Account', 'Debit', 'Credit']} figures={[1, 2]} caption={title}>
      {lines.map((line, i) => <tr key={line.accountId}>
        <td>{accounts[i].code} · {accounts[i].name}</td>
        <td className="fig">{line.debit ? moneyText(line.debit) : '—'}</td>
        <td className="fig">{line.credit ? moneyText(line.credit) : '—'}</td>
      </tr>)}
    </Table>
  </>
}

function BillRevaluation({ bill, rates, accounts, reload }: { bill: D; rates: RateOption[]; accounts: Option[]; reload: () => Promise<void> }) {
  const [review, setReview] = useState<D | null>(null)
  const [rateId, setRateId] = useState(''), [accountId, setAccountId] = useState('')
  const closingRates = rates.filter(r => r.monthEnd && r.date >= bill.rate_date && !bill.revaluations.some((p: D) => p.as_of === r.date))
  const pending = review?.rate.id === rateId && review?.accounts[1].id === accountId ? review : null
  return <>
    <h3>Month-end revaluation</h3>
    {bill.canReviewRevaluation ? closingRates.length > 0 && accounts.length > 0 ?
      <Form label="Review revaluation" submit={b => command('currency.revaluation-review', { ...b, id: bill.id })} onDone={setReview}>
        <Field label="Saved month-end rate" name="rateId" value={rateId} onChange={(e: ChangeEvent<HTMLSelectElement>) => { setRateId(e.target.value); setReview(null) }} required options={closingRates} />
        <Field label="Unrealized exchange gain or loss account" name="accountId" value={accountId} onChange={(e: ChangeEvent<HTMLSelectElement>) => { setAccountId(e.target.value); setReview(null) }} required options={accounts} />
      </Form> : <p>{closingRates.length ? 'Add an income or expense account for unrealized exchange gains and losses to the chart.' : 'There is no unused saved month-end rate for this bill. An owner can save one under Dated source rate.'}</p>
      : <p>Revaluation requires a recorded bill whose confirmed foreign balance is still fully open.</p>}
    {pending && <section aria-label="Revaluation review">
      <p>{moneyText(pending.carryingCents)} at issue · {moneyText(pending.revaluedCents)} at month end · <strong>{gainLoss(pending.loss - pending.gain)}</strong></p>
      <p>{pending.rate.source}{pending.rate.override_reason ? ` · ${pending.rate.override_reason}` : ''}</p>
      {(pending.loss || pending.gain) > 0 && <>
        <p role="status">{pending.canApprove ? 'Waiting for approval' : pending.approvalBlock}</p>
        <ReviewJournal date={pending.date} title="Revaluation journal" lines={pending.lines} accounts={pending.accounts} />
        <ReviewJournal date={pending.reversalDate} title="Reversal journal" lines={pending.reversalLines} accounts={pending.accounts} />
        {pending.canApprove && <Action key={pending.revision} tone="primary" run={async () => {
          await command('currency.revaluation-approve', { id: bill.id, rateId: pending.rate.id, accountId: pending.accounts[1].id, revision: pending.revision })
          setReview(null)
          setRateId('')
          await reload()
        }}>Approve revaluation and reversal</Action>}
      </>}
    </section>}
    {bill.revaluations.length > 0 && <Table heads={['Month end', 'Rate source', 'Exchange difference', 'Revaluation', 'Reversal']} caption="Approved revaluations">
      {bill.revaluations.map((p: D) => <tr key={p.id}>
        <td>{day(p.as_of)}</td><td>{p.source}</td><td>{gainLoss(p.difference)}</td>
        <td><a href={`/app/reports?record=entry:${p.journal_id}`}>Posted journal {p.journal_number}</a></td>
        <td>{day(p.reversal_date)} · <a href={`/app/reports?record=entry:${p.reversal_id}`}>Posted reversal {p.reversal_number}</a></td>
      </tr>)}
    </Table>}
  </>
}

function RateComparison({ worksheet, rates, canAttest, reload }: {
  worksheet: D; rates: RateOption[]; canAttest: boolean; reload: () => Promise<void>
}) {
  const [comparison, setComparison] = useState<D | null>(null)
  return <>
    <Form label={canAttest ? 'Retain rate comparison' : 'Preview rate comparison'} submit={b =>
      command('currency.preview', { ...b, id: worksheet.id, retain: canAttest })
    } onDone={async result => {
      if (canAttest) await reload()
      else setComparison(result)
    }}>
      <Field label="Comparison date" name="date" type="date" required />
      <Field label="New dated rate" name="rateId" required options={rates} />
    </Form>
    {comparison && <p role="status">{day(comparison.date)} · {moneyText(comparison.newHomeCents)} at the saved rate · {gainLoss(-comparison.unrealizedGainCents)} · {comparison.source}</p>}
  </>
}

export function Currency() {
  const view = useView<D>('currency'), [quote, setQuote] = useState<D | null>(null)
  if (!view.data) return <Loading error={view.error} what="foreign amount worksheets" />
  if (!currencyKnown()) return <PageHead title="Foreign amount worksheets" lead="Worksheets start once the business details name the currency of the books." />
  const data = view.data, currency = data.homeCurrency
  const rates: RateOption[] = data.rates.map((r: D) => ({
    value: r.id, currency: r.currency, date: r.rate_date, monthEnd: r.monthEnd,
    label: `${r.currency} · ${r.rate_date} · ${rateText(r.usd_per_unit)} ${currency} · ${r.source}`,
  }))
  const accounts: Option[] = data.revaluationAccounts.map((a: D) => ({ value: a.id, label: `${a.code} · ${a.name}` }))
  return <>
    <PageHead title="Foreign amount worksheets" lead={`Use saved exchange rates to review foreign amounts in ${currency} and approve month-end revaluations of open bills.`} />
    {data.canAttest && <Card title="Dated source rate">
      <Form label="Retain dated rate" submit={b => command('currency.rate', b)} onDone={view.reload}>
        <Field label="Foreign currency" name="currency" options={data.supportedCurrencies.map((value: string) => ({ value, label: value }))} />
        <Field label="Rate date" name="date" type="date" required />
        <Field label={`${currency} per foreign unit`} name="usdPerUnit" required />
        <Field label="Named rate source" name="source" required />
        <Field label="Override reason, if overridden" name="overrideReason" />
      </Form>
    </Card>}
    <Card title="Convert an original amount">
      <Form label={`Calculate ${currency} equivalent`} submit={b => command('currency.quote', b)} onDone={setQuote}>
        <Field label="Dated rate" name="rateId" required options={rates} />
        <Field label="Original foreign amount" name="amount" required />
      </Form>
      {quote && <p>{quote.currency} {amountText(quote.foreignCents)} = {moneyText(quote.homeCents)} {currency}. {quote.rounding}.</p>}
    </Card>
    {data.canAttest && <ConfirmForeignAmount bills={data.billsToConfirm} currency={currency} rates={rates} reload={view.reload} />}
    {data.documents.map((d: D) => {
      const matchingRates = rates.filter(r => r.currency === d.currency)
      return <Card key={d.id} title={`${d.currency} ${amountText(d.foreign_cents)} · ${d.nativeNumber}`}>
        <p>{moneyText(d.home_cents)} {currency} at issue · {moneyText(d.currentOpen)} currently due · {d.source}, {day(d.rate_date)}.
          {d.changed && ' The original record changed since confirmation.'}</p>
        <a href={`/app/reports?record=${d.kind}:${d.target_id}`}>Open original record</a>
        {d.kind === 'bill' && <BillRevaluation bill={d} rates={matchingRates} accounts={accounts} reload={view.reload} />}
        <RateComparison worksheet={d} rates={matchingRates} canAttest={data.canAttest} reload={view.reload} />
        {d.previews.length > 0 && <><Table heads={['Comparison date', `${currency} at new rate`, 'Gain / loss', 'Reversal date']} caption="Retained rate comparisons">
          {d.previews.map((p: D) => <tr key={p.id}><td>{day(p.as_of)}</td><td>{moneyText(p.detail.newHomeCents)}</td><td>{gainLoss(-p.detail.unrealizedGainCents)}</td><td>{day(p.detail.revaluation.reversesOn)}</td></tr>)}
        </Table>{d.previews.map((p: D) => <Details key={p.id} facts={p.detail} />)}</>}
      </Card>
    })}
  </>
}
