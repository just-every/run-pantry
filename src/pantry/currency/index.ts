// Foreign-amount worksheets and approved month-end bill revaluations use the
// workspace currency. The legacy usd_per_unit column stores book currency per foreign unit.
import { authority,must,who } from '../access'
import type { Command,Context } from '../context'
import { cents,date,now,requireThat,text,uid } from '../core'
import { all,audit,guard,one,q,run } from '../db'
import { invoice } from '../invoices'
import { bill } from '../payables'
import { requireEntity } from '../settings'
import { isClosingRate, revaluationAccounts, revaluationCommands } from './revaluation'
import { currencyReader, homeAmount, RATE_SCALE, savedRate } from './worksheets'
export { homeAmount } from './worksheets'

const CURRENCIES = ['USD', 'CAD', 'EUR', 'GBP', 'AUD', 'NZD', 'CHF']
const BOOK_CURRENCY = "COALESCE((SELECT book_currency FROM pt_entity WHERE id = 1), 'USD')"
async function bookCurrency(db: D1Database) {
  return (await one<{ currency: string }>(db, `SELECT ${BOOK_CURRENCY} AS currency`))!.currency
}

function rateValue(value: unknown, currency: string) {
  const s = String(value)
  requireThat(/^\d{1,4}(\.\d{1,8})?$/.test(s), `Enter ${currency} per one foreign unit, with at most eight decimals`)
  const [whole, fraction = ''] = s.split('.')
  const rate = BigInt(whole) * RATE_SCALE + BigInt(fraction.padEnd(8, '0'))
  requireThat(rate > 0n && rate <= 9999n * RATE_SCALE, 'Rate is outside the supported range')
  return Number(rate)
}
async function document(c:Context,kind:string,id:string){requireThat(['invoice','bill'].includes(kind),'Choose an invoice or bill');return kind==='invoice'?invoice(c.db,id):bill(c.db,id)}
export async function currencyView(c:Context) {
 const actor = currencyReader(c)
 const [currency, documents, rates, accounts, revaluations, billsToConfirm] = await Promise.all([
  bookCurrency(c.db),
  all(c.db, 'SELECT d.*,r.rate_date,r.usd_per_unit,r.source,r.override_reason FROM pt_currency_documents d JOIN pt_currency_rates r ON r.id=d.issue_rate_id ORDER BY d.created_at,d.id'),
  all(c.db, 'SELECT * FROM pt_currency_rates ORDER BY rate_date DESC,created_at DESC,id'),
  revaluationAccounts(c.db),
  all(c.db, `SELECT x.*, r.usd_per_unit, r.source, j.number AS journal_number, v.number AS reversal_number, v.entry_date AS reversal_date,
    (SELECT l.credit_cents - l.debit_cents FROM pt_journal_lines l WHERE l.entry_id = j.id AND l.line_no = 1) AS difference
    FROM pt_currency_bill_revaluations x JOIN pt_currency_rates r ON r.id = x.rate_id
    JOIN pt_journal_entries j ON j.id = x.journal_id JOIN pt_journal_entries v ON v.id = x.reversal_id
    ORDER BY x.as_of DESC`),
  actor.role === 'owner' ? all(c.db, `SELECT b.id, b.reference, b.bill_date, b.revision, b.total_cents, v.name AS vendor
    FROM pt_bills b JOIN pt_contacts v ON v.id = b.vendor_id
    WHERE b.status = 'posted' AND NOT EXISTS (SELECT 1 FROM pt_currency_documents d WHERE d.kind = 'bill' AND d.target_id = b.id)
    ORDER BY b.bill_date DESC, b.reference, b.id`) : [],
 ])
 const items = []
 for (const d of documents) {
  const native = await document(c, d.kind, d.target_id)
  const previews = await all(c.db, 'SELECT * FROM pt_currency_previews WHERE document_id=? ORDER BY created_at,id', d.id)
  items.push({ ...d, nativeNumber: native.number ?? native.reference, currentOpen: native.open_cents, currentRevision: native.revision,
   changed: native.revision !== d.native_revision, canReviewRevaluation: d.kind === 'bill' && native.status === 'posted' && native.revision === d.native_revision && native.open_cents === d.home_cents,
   previews: previews.map(p => ({ ...p, detail: JSON.parse(p.detail) })), revaluations: revaluations.filter(r => r.document_id === d.id) })
 }
 return { homeCurrency: currency, supportedCurrencies: CURRENCIES.filter(code => code !== currency), canAttest: actor.role === 'owner',
  rates: rates.map(r => ({ ...r, monthEnd: isClosingRate(r.rate_date) })), revaluationAccounts: accounts, billsToConfirm, documents: items }
}
export const currencyCommands:Record<string,Command>={
 ...revaluationCommands,
 'currency.rate': { need: 'owner', async run(c, b) {
  must(c.actor, 'owner')
  const currency = text(b.currency, 'Currency')
  const home = (await requireEntity(c.db)).book_currency
  requireThat(CURRENCIES.includes(currency) && currency !== home, 'Choose a supported two-decimal foreign currency other than the book currency')
  const day = date(b.date, 'Rate date'), value = rateValue(b.usdPerUnit, home), id = uid()
  const source = text(b.source, 'Named rate source', 300)
  const reason = b.overrideReason ? text(b.overrideReason, 'Override reason', 500) : ''
  await run(c.db, [
   authority(c.actor, 'owner'),
   guard('EXISTS (SELECT 1 FROM pt_entity WHERE id = 1 AND book_currency = ?)', home),
   q('INSERT INTO pt_currency_rates VALUES(?,?,?,?,?,?,?,?)', id, currency, day, value, source, reason, c.actor.email, now()),
   audit(who(c.actor), 'currency.rate', 'currency-rate', id, { currency, homeCurrency: home, date: day, usdPerUnit: value, source, overrideReason: reason }),
  ])
  return { id, ...await currencyView(c) }
 } },
 'currency.quote': { need: 'read', async run(c, b) {
  currencyReader(c)
  const r = await savedRate(c.db, text(b.rateId, 'Dated rate'))
  const home = await bookCurrency(c.db), foreign = cents(b.amount, 'Foreign amount')
  requireThat(foreign > 0, 'Foreign amount must be positive')
  return { currency: r.currency, foreignCents: foreign, homeCents: homeAmount(foreign, r.usd_per_unit), rate: r, rounding: `Half up to ${home} cents, once per document` }
 } },
 'currency.link': { need: 'owner', async run(c, b) {
  must(c.actor, 'owner')
  const kind = text(b.kind, 'Record type'), native = await document(c, kind, text(b.targetId, 'Native record'))
  const r = await savedRate(c.db, text(b.rateId, 'Issue-date rate')), home = await bookCurrency(c.db)
  const foreign = cents(b.amount, 'Original foreign amount'), day = kind === 'invoice' ? native.issue_date : native.bill_date
  requireThat(foreign > 0 && homeAmount(foreign, r.usd_per_unit) === native.total_cents, `Original foreign amount at this rate must equal the native ${home} total`)
  requireThat(r.rate_date === day, 'Use a source-attested rate on the document issue date')
  requireThat(native.revision === b.revision, 'Native document changed; review it again', 409)
  requireThat(b.confirm === true, 'Explicitly confirm the original foreign amount and exact native record')
  const id = uid(), target = kind === 'invoice' ? 'pt_invoices' : 'pt_bills'
  await run(c.db, [
   authority(c.actor, 'owner'),
   guard(`EXISTS(SELECT 1 FROM ${target} WHERE id=? AND revision=? AND total_cents=?)`, native.id, b.revision, native.total_cents),
   q('INSERT INTO pt_currency_documents VALUES(?,?,?,?,?,?,?,?,?,?,?)', id, kind, native.id, kind === 'invoice' ? native.customer_id : native.vendor_id,
    r.currency, foreign, native.total_cents, r.id, native.revision, c.actor.email, now()),
   audit(who(c.actor), 'currency.link', 'currency-document', id, { kind, targetId: native.id, currency: r.currency,
    homeCurrency: home, foreignCents: foreign, homeCents: native.total_cents, rateId: r.id, preexistingBookCurrencyRecord: true }),
  ])
  return currencyView(c)
 } },
 'currency.preview':{need:'read',async run(c,b){currencyReader(c);const d=await one(c.db,'SELECT * FROM pt_currency_documents WHERE id=?',text(b.id,'Foreign amount worksheet'));requireThat(d,'Worksheet is missing',404);const native=await document(c,d.kind,d.target_id),r=await savedRate(c.db,text(b.rateId,'Dated rate')),day=date(b.date,'Settlement or period-end date');requireThat(native.revision===d.native_revision&&native.total_cents===d.home_cents,'Native document changed since the foreign amount was confirmed',409);requireThat(r.currency===d.currency&&r.rate_date===day,'Choose a same-currency rate for this exact date');requireThat(day>=(d.kind==='invoice'?native.issue_date:native.bill_date),'The selected date precedes the document');requireThat(native.open_cents>0,'This document has no open balance',409)
 // A partial book-currency allocation cannot establish remaining foreign units.
 requireThat(native.open_cents===d.home_cents,'A partial settlement needs explicit foreign allocation support; no amount is guessed',409)
 const converted=homeAmount(d.foreign_cents,r.usd_per_unit),difference=converted-d.home_cents,gain=d.kind==='invoice'?difference:-difference,next=new Date(day+'T12:00:00Z');next.setUTCDate(next.getUTCDate()+1)
 const detail={currency:d.currency,foreignCents:d.foreign_cents,carryingHomeCents:d.home_cents,newHomeCents:converted,realizedGainCents:gain,unrealizedGainCents:gain,rateId:r.id,source:r.source,overrideReason:r.override_reason,rounding:`Half up to ${await bookCurrency(c.db)} cents, once per document`,date:day,revaluation:{status:'preview only · no journal created',controlSide:d.kind==='invoice'?(difference>=0?'debit':'credit'):(difference>=0?'credit':'debit'),amountCents:Math.abs(difference),reversesOn:next.toISOString().slice(0,10)},postsNothing:true}
 if(b.retain===true){must(c.actor,'owner');const id=uid();await run(c.db,[authority(c.actor,'owner'),guard(`EXISTS(SELECT 1 FROM ${d.kind==='invoice'?'pt_invoices':'pt_bills'} WHERE id=? AND revision=? AND total_cents=?)`,native.id,native.revision,native.total_cents),q('INSERT INTO pt_currency_previews VALUES(?,?,?,?,?,?,?,?,?)',id,d.id,r.id,day,native.revision,native.open_cents,JSON.stringify(detail),c.actor.email,now()),audit(who(c.actor),'currency.preview','currency-document',d.id,{previewId:id,rateId:r.id,date:day,postsNothing:true})])}
 return detail}}
}
