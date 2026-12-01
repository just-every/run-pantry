import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { AUD_BOOKS_LIMITS, ENTITY_TYPES, GST_LIMITS, TAX_PROFILES } from '../pantry/book-region'
import { Card, command, Field, Form, day, useShared } from './kit'
import { Icon } from './icons'

const COUNTRY_LABELS = { US: 'United States', AU: 'Australia' }
const AU_REGION_LABELS: Record<string, string> = { ACT: 'Australian Capital Territory', NSW: 'New South Wales', NT: 'Northern Territory', QLD: 'Queensland', SA: 'South Australia', TAS: 'Tasmania', VIC: 'Victoria', WA: 'Western Australia' }
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }))

export function Business() {
  const { state, reload } = useShared(), e = state.settings.entity, owner = state.actor.can.owner, choices = state.settings.choices
  const [start, setStart] = useState<string | undefined>(e?.books_start)
  const [country, setCountry] = useState<'US' | 'AU'>(e?.address_country ?? 'US')
  const [region, setRegion] = useState<string>(e?.state ?? '')
  const [currency, setCurrency] = useState<string>(e?.currency ?? 'USD')
  const [taxProfile, setTaxProfile] = useState<string>(e?.tax_profile ?? 'us-sales-tax')
  return <Card title={<><Icon name="building" /> Accounting details</>}>
    {!owner && !e && <p>The owner sets up the business.</p>}
    {owner ? <Form label={e ? 'Save business' : 'Set up the business'} submit={b => command('entity.save', { ...b, revision: e?.revision })} onDone={reload} className="grid-form">
      <Field label="Legal name" name="legalName" defaultValue={e?.legal_name ?? state.settings.business?.legalName ?? state.settings.business?.name} required />
      <Field label="Entity type" name="entityType" defaultValue={e?.entity_type} required options={options(ENTITY_TYPES)} />
      <Field label="Business address country" name="addressCountry" value={country} onChange={(ev: any) => { setCountry(ev.target.value); setRegion('') }} required options={options(COUNTRY_LABELS)} />
      <Field label="Business address region" name="state" value={region} onChange={(ev: any) => setRegion(ev.target.value)} required options={choices.addressRegions[country]?.map((value: string) => ({ value, label: country === 'AU' ? AU_REGION_LABELS[value] : value })) ?? []} />
      <Field label="Book currency" name="currency" value={currency} onChange={(ev: any) => setCurrency(ev.target.value)} required options={choices.currencies.map((value: string) => ({ value, label: value }))} hint={currency === 'AUD' ? AUD_BOOKS_LIMITS : 'Choose the currency these books use. The chart of accounts locks this choice.'} />
      <Field label="Tax profile" name="taxProfile" value={taxProfile} onChange={(ev: any) => setTaxProfile(ev.target.value)} required options={options(TAX_PROFILES)} hint={taxProfile === 'au-gst' ? GST_LIMITS : 'The profile controls the tax treatment available on sales invoices. Tax codes or invoices lock this choice.'} />
      <Field label="Fiscal year starts" name="fiscalYearStart" defaultValue={e?.fiscal_year_start ?? 1} required options={MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))} />
      <Field label="Books start" name="booksStart" type="date" defaultValue={e?.books_start} required onChange={(ev: any) => setStart(ev.target.value)} hint={start ? <>{day(start)} · the first day Pantry keeps the ledger</> : 'The first day Pantry keeps the ledger'} />
      <Field label="Tax accounting method (declared with your accountant)" name="taxMethod" defaultValue={e?.tax_method ?? 'undeclared'} required options={[{ value: 'undeclared', label: 'Not yet declared' }, { value: 'cash', label: 'Cash' }, { value: 'accrual', label: 'Accrual' }]} hint="Pantry keeps accrual books. Your declared tax method is recorded separately." />
      <Field label="Book and report policies" name="policies" type="textarea" defaultValue={e?.policies} wide hint="For example: capitalization threshold, revenue recognized when invoiced, accountant contact" />
    </Form> : e && <dl className="facts"><div><dt>Legal name</dt><dd>{e.legal_name}</dd></div><div><dt>Entity</dt><dd>{ENTITY_TYPES[e.entity_type as keyof typeof ENTITY_TYPES]}</dd></div><div><dt>Business address</dt><dd>{e.state}, {COUNTRY_LABELS[e.address_country as keyof typeof COUNTRY_LABELS]}</dd></div><div><dt>Fiscal year</dt><dd>Starts in {MONTHS[e.fiscal_year_start - 1]}</dd></div><div><dt>Books</dt><dd>Accrual, {e.currency}, from {day(e.books_start)}</dd></div><div><dt>Tax profile</dt><dd>{TAX_PROFILES[e.tax_profile as keyof typeof TAX_PROFILES]} · {e.tax_method}</dd></div></dl>}
  </Card>
}

/** Business details (/app/settings/business): the shared Business, then these books' accounting details. */
export function BusinessDetails() {
  const { state } = useShared()
  const business = state.settings.business
  return <>
    <Card title="Your shared Business">
      {business ? <p><strong><a href={business.url} target="_blank" rel="noreferrer">{business.name}</a></strong> · {new URL(business.origin).host}</p> : <p>Already use a Business in another Run Edit Run app? Open that same Business here.</p>}
      <a className="btn btn-secondary" href={business ? business.origin + '/business' : 'https://app.runeditrun.com/business'} target="_blank" rel="noreferrer">Use your existing Business</a>
      <p>Business opens in a new tab and may ask you to sign in.</p>
    </Card>
    <Business />
    <p><Link className="btn btn-secondary" to="/app">Continue to setup steps</Link></p>
  </>
}
