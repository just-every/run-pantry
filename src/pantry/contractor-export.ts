import type { Context } from './context'
import { authority, must, who, tinAuthority } from './access'
import { audit, guard, run } from './db'
import { requireThat } from './core'
import { contractorFormRows, type ContractorForm } from './contractors'
import { reportPdf } from './report-pdf'
import { xlsxResponse } from './xlsx'
import { recordReportIssue } from './effects/issues'
import { spreadsheetText } from './portability/format'
import { requireEntity } from './settings'

function csvCell(value: string) {
  const cell = spreadsheetText(value)
  return /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell
}

/** Every filing format shares the same masked default and explicit disclosure gate. */
export async function contractorFormExport(ctx: Context, year: number, form: ContractorForm, format: 'csv' | 'pdf' | 'xlsx', fullTin = false) {
  const checks = fullTin ? await tinAuthority(ctx) : (must(ctx.actor, 'post'), [authority(ctx.actor, 'post')])
  requireThat(Number.isInteger(year) && year >= 2000 && year <= 2100, 'Choose a tax year')
  const entity = await requireEntity(ctx.db)
  requireThat(entity.book_currency === 'USD', 'US 1099 filing exports require books kept in USD', 409)
  checks.push(guard("EXISTS (SELECT 1 FROM pt_entity WHERE id = 1 AND book_currency = 'USD')"))
  const { rows, payer } = await contractorFormRows(ctx.db, year, form, fullTin ? { env: ctx.env, checks } : undefined)
  const file = `pantry-${form.toLowerCase()}-${year}`, recipients = rows.slice(1)
  let response: Response
  if (format === 'csv') {
    response = new Response(rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n', {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${file}.csv"` },
    })
  } else if (format === 'xlsx') {
    response = xlsxResponse([rows[0], ...recipients.map(r => r.map((v, i) => i === 12 || i === 13 ? Number(v) : v))], file, { 'x-pantry-basis': 'Payment basis' })
  } else {
    response = new Response(reportPdf({ business: payer, title: `${form} filing data · ${year}`, basis: 'Payment basis', range: `${year}-01-01 to ${year}-12-31`, currency: 'USD',
      rows: recipients.flatMap(r => [12, 13].map(i => ({ description: `${r[5]} · ${rows[0][i]}`, amount: Math.round(Number(r[i]) * 100) }))),
      notes: recipients.map(r => r.map((v, i) => `${rows[0][i]}: ${v}`).join(' · ')),
    }), { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${file}.pdf"`, 'x-pantry-basis': 'Payment basis' } })
  }
  await run(ctx.db, [...checks, audit(who(ctx.actor), format === 'csv' ? 'contractor.1099-csv' : 'contractor.1099-export', 'tax-year', String(year), { form, format, fullTin, forms: recipients.length })])
  if (format === 'csv') await recordReportIssue(ctx.db, who(ctx.actor), { kind: 'report', name: `${form} · ${year}`, from: `${year}-01-01`, to: `${year}-12-31`, basis: 'cash', report: 'contractors' })
  response.headers.set('cache-control', 'no-store')
  response.headers.set('x-pantry-tin', fullTin ? 'full' : 'masked')
  return response
}
