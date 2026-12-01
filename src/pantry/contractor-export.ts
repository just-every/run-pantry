import type { Context } from './context'
import { authority, must, who, tinAuthority } from './access'
import { audit, one, run } from './db'
import { requireThat, type Data } from './core'
import { necRows, necCell, necFilingReport, necFilingRecipients } from './contractors'
import { IRIS_NEC_YEARS, irisNecHeader } from './iris-nec-template'
import { requireEntity } from './settings'
import { STATES } from './states'
import { reportPdf } from './report-pdf'
import { xlsxResponse } from './xlsx'
import { recordReportIssue } from './effects/issues'

/** Every filing format shares the same masked default and explicit disclosure gate. */
export async function contractorFormExport(ctx:Context,year:number,format:string,fullTin=false){
 const checks = fullTin ? await tinAuthority(ctx) : (must(ctx.actor,'post'), [authority(ctx.actor,'post')])
 requireThat(Number.isInteger(year)&&year>=2000&&year<=2100,'Choose a tax year')
 requireThat(['csv','pdf','xlsx'].includes(format),'Choose CSV, PDF or Excel')
 const rows=await necRows(ctx.db,year,fullTin?{env:ctx.env,checks}:undefined),entity=await one(ctx.db,'SELECT legal_name FROM pt_entity WHERE id=1')
 let response:Response
 if(format==='csv')response=new Response(rows.map(r=>r.map(necCell).join(',')).join('\r\n')+'\r\n',{headers:{'content-type':'text/csv; charset=utf-8','content-disposition':`attachment; filename="pantry-1099-nec-${year}.csv"`,'cache-control':'no-store'}})
 else if(format==='xlsx')response=xlsxResponse([rows[0],...rows.slice(1).map(r=>r.map((v,i)=>i===12||i===13?Number(v):v))],`pantry-1099-nec-${year}`,{'x-pantry-basis':'Payment basis'})
 else response=new Response(reportPdf({business:entity?.legal_name??'Pantry',title:`1099-NEC filing data · ${year}`,basis:'Payment basis',range:`${year}-01-01 to ${year}-12-31`,rows:rows.slice(1).flatMap(r=>[{description:`${r[5]} · Box 1 nonemployee compensation`,amount:Math.round(Number(r[12])*100)},{description:`${r[5]} · Box 4 federal income tax withheld`,amount:Math.round(Number(r[13])*100)}]),notes:rows.slice(1).map(r=>r.map((v,i)=>`${rows[0][i]}: ${v}`).join(' · '))}),{headers:{'content-type':'application/pdf','content-disposition':`attachment; filename="pantry-1099-nec-${year}.pdf"`,'cache-control':'no-store','x-pantry-basis':'Payment basis'}})
 await run(ctx.db,[...checks,audit(who(ctx.actor),format==='csv'?'contractor.1099-csv':'contractor.1099-export','tax-year',String(year),{format,fullTin,forms:rows.length-1})])
 if(format==='csv')await recordReportIssue(ctx.db,who(ctx.actor),{kind:'report',name:`1099-NEC · ${year}`,from:`${year}-01-01`,to:`${year}-12-31`,basis:'cash',report:'contractors'})
 response.headers.set('cache-control','no-store')
 response.headers.set('x-pantry-tin',fullTin?'full':'masked')
 return response
}

const BUSINESS_NAME = /^[A-Za-z0-9][A-Za-z0-9 #()&'\-]*$/
const BUSINESS_LINE_2 = /^[A-Za-z0-9 #()&'/\-%]+$/
const PERSON_NAME = /^[A-Za-z][A-Za-z -]*$/
const STREET = /^[A-Za-z0-9][A-Za-z0-9 /-]*$/
const CITY = /^[A-Za-z][A-Za-z ]*$/

function filingField(value: unknown, label: string, max: number, pattern: RegExp, required = true) {
  const field = typeof value === 'string' ? value.trim() : ''
  requireThat((!required && !field) || (field.length <= max && pattern.test(field) && !field.includes('  ')),
    `${label} must meet IRS formatting rules (up to ${max} characters)`, 409)
  return field
}

function filingName(person: boolean, input: Data, label: string) {
  if (person) return ['I', '', '',
    filingField(input.firstName, `${label} first name`, 20, PERSON_NAME),
    filingField(input.middleName, `${label} middle name`, 20, PERSON_NAME, false),
    filingField(input.lastName, `${label} last name`, 20, PERSON_NAME),
    filingField(input.suffix, `${label} suffix`, 20, PERSON_NAME, false)]
  return ['B', filingField(input.legalName, `${label} business name`, 40, BUSINESS_NAME),
    filingField(input.legalName2, `${label} business name line 2`, 40, BUSINESS_LINE_2, false), '', '', '', '']
}

function filingAddress(input: Data, label: string) {
  const state = typeof input.state === 'string' ? input.state.trim().toUpperCase() : ''
  const zip = typeof input.zip === 'string' ? input.zip.trim().replace(/^(\d{5})-(\d{4})$/, '$1$2') : ''
  requireThat(STATES.includes(state) && /^(\d{5}|\d{9}|\d{12})$/.test(zip), `Enter a US state and ZIP code for ${label}`, 409)
  return ['US', filingField(input.address, `${label} street address`, 35, STREET),
    filingField(input.address2, `${label} street address line 2`, 35, STREET, false),
    filingField(input.city, `${label} city`, 40, CITY), state, zip]
}

function irisAmount(cents: number) {
  requireThat(Number.isSafeInteger(cents) && cents >= 0, 'Review the 1099-NEC amount before filing', 409)
  // Publication 5717 directs filers to leave zero-dollar amount cells blank.
  if (cents === 0) return ''
  const digits = String(cents).padStart(3, '0')
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`
}

export async function irisNecExport(ctx: Context, year: number) {
  const checks = await tinAuthority(ctx)
  requireThat(IRIS_NEC_YEARS.some(supported => supported === year), 'Pantry has no IRS 1099-NEC template layout for this tax year', 409)
  await requireEntity(ctx.db)
  const report = await necFilingReport(ctx.db, year)
  const unknown = report.contractors.filter(c => c.taxBox === 'NEC-1' && (c.mayReach || c.overThreshold && c.unrecorded !== 0))
  requireThat(!unknown.length, `Set payment methods before filing for ${unknown.map(c => c.name).join(', ')}`, 409)
  requireThat(report.forms.length, `No 1099-NEC forms are due for ${year}`, 409)
  requireThat(report.forms.length <= 250, 'The IRIS upload limit is 250 forms per CSV', 409)

  // Payer filing details exist only in this request and in the downloaded file.
  const body = await ctx.request.json<Data>().catch(() => null)
  requireThat(body && typeof body === 'object' && !Array.isArray(body), 'Send the template and payer filing details')
  const { line, hasBox3 } = irisNecHeader(body.template, year)
  const payer = body.payer ?? {}
  const payerTinType = payer.tinType
  const payerTinInput = typeof payer.tin === 'string' ? payer.tin.trim() : ''
  const formattedTin = payerTinType === 'EIN' ? /^\d{2}-\d{7}$/ : /^\d{3}-\d{2}-\d{4}$/
  requireThat(['SSN', 'EIN'].includes(payerTinType) && (/^\d{9}$/.test(payerTinInput) || formattedTin.test(payerTinInput)),
    'Enter the payer TIN type and nine-digit TIN', 409)
  const payerTin = payerTinInput.replace(/-/g, '')
  requireThat(['I', 'B'].includes(payer.nameType), 'Choose the payer name type', 409)
  const payerIdentity = payerTinType === 'EIN' ? `${payerTin.slice(0, 2)}-${payerTin.slice(2)}`
    : `${payerTin.slice(0, 3)}-${payerTin.slice(3, 5)}-${payerTin.slice(5)}`
  const payerPhone = typeof payer.phone === 'string' ? payer.phone.trim() : ''
  requireThat(!payerPhone || /^(\d{10}|\d{3}-\d{3}-\d{4}|\(\d{3}\) \d{3}-\d{4})$/.test(payerPhone),
    'Enter a ten-digit US phone number for the payer', 409)
  const payerColumns = ['1099-NEC', String(year), payerTinType, payerIdentity,
    ...filingName(payer.nameType === 'I', payer, 'Payer'), ...filingAddress(payer, 'payer'),
    payerPhone ? 'D' : '', payerPhone.replace(/\D/g, '')]
  const rows: string[][] = [], identities = new Set<string>()
  for (const { form, tax, identity } of await necFilingRecipients(ctx.db, report.forms, { env: ctx.env, checks })) {
    const details = body.recipients?.[form.id] ?? {}
    const label = `Recipient ${form.name}`
    const tinType = tax.tin_kind === 'ein' ? 'EIN' : details.tinType
    requireThat(tax.tin_kind === 'ein' || ['SSN', 'ITIN'].includes(tinType), `Choose SSN or ITIN for ${label}`, 409)
    const identityKey = (tinType === 'EIN' ? 'EIN:' : 'Individual:') + identity
    requireThat(!identities.has(identityKey), 'Review duplicate recipient tax identities before filing', 409)
    identities.add(identityKey)
    const person = tinType !== 'EIN' || Boolean(details.firstName || details.middleName || details.lastName || details.suffix)
    const name = filingName(person, person ? details : { legalName: tax.legal_name, legalName2: details.legalName2 }, label)
    rows.push([...payerColumns, tinType, identity, ...name, ...filingAddress({ ...tax, address2: details.address2 }, label),
      '', '', 'N', irisAmount(form.box1), 'N', ...(hasBox3 ? [''] : []), irisAmount(form.box4),
      ...Array<string>(13).fill('')])
  }
  const actor = who(ctx.actor)
  await run(ctx.db, [...checks, audit(actor, 'contractor.1099-csv', 'tax-year', String(year),
    { format: 'iris-csv', fullTin: true, forms: report.forms.length })])
  await recordReportIssue(ctx.db, actor, { kind: 'report', name: `IRIS 1099-NEC · ${year}`, from: `${year}-01-01`, to: `${year}-12-31`, basis: 'cash', report: 'contractors' })
  const csv = [line, ...rows.map(row => row.map(necCell).join(',')), ''].join('\r\n')
  return new Response(csv, { headers: {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="pantry-1099-nec-iris-${year}.csv"`,
    'cache-control': 'no-store',
    'x-pantry-tin': 'full',
  } })
}
