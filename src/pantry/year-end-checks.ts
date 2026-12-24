// Fiscal boundaries and readiness of records Pantry currently holds. These
// checks never claim that an external return or payroll filing was verified.
import { missingW9 } from './w9'
import { all } from './db'
import { contractors } from './contractors'
import { cancelled, namedEntry } from './gusto/questions'
import { isQuarterEnd, payrollTieOut } from './payroll-tie-out'
import { prevDay } from './reports'
import { requireThat, type Data } from './core'

export function yearBounds(year: number, startMonth: number) {
  requireThat(Number.isInteger(year) && year >= 2000 && year <= 9998, 'Choose the year in which the fiscal year ends')
  const firstYear = startMonth === 1 ? year : year - 1
  const start = `${firstYear}-${String(startMonth).padStart(2, '0')}-01`
  const next = `${firstYear + 1}-${String(startMonth).padStart(2, '0')}-01`, end = prevDay(next)
  const periods = Array.from({ length: 12 }, (_, i) => {
    const month = startMonth - 1 + i
    return `${firstYear + Math.floor(month / 12)}-${String(month % 12 + 1).padStart(2, '0')}`
  })
  return { year, start, end, periods, finalPeriod: end.slice(0, 7) }
}

export const YEAR_END_TASKS = ['Review 1099 classifications and filing readiness', 'Review payroll year-end totals with provider reports']

export async function yearEndChecks(db: D1Database, year: number, startMonth: number, currency: string) {
  const bounds = yearBounds(year, startMonth)
  // The one calendar year ending in this fiscal year. 1099s always use calendar years.
  const taxYear = Number(bounds.end.slice(0, 4)) - (bounds.end.slice(5) === '12-31' ? 0 : 1)
  const tax = await contractors(db, taxYear)
  const filingVendors = new Set([...tax.forms, ...tax.miscForms].filter(f => !f.ready).map(f => f.id))
  const missing = tax.contractors.filter(c => filingVendors.has(c.id) && c.missing.length)
  const unknown = tax.contractors.filter(c => c.unrecorded > 0)
  const withholding = tax.contractors.filter(c => c.backupWithholding)
  const payrolls = await all(db, `SELECT p.*, e.status AS entry_status, e.reversed_by_id, ${namedEntry} AS named, ${cancelled} AS cancelled FROM pt_gusto_payrolls p LEFT JOIN pt_journal_entries e ON e.id = p.entry_id WHERE p.check_date BETWEEN ? AND ? ORDER BY p.check_date, p.uuid`, bounds.start, bounds.end)
  const lines = await all(db, `SELECT l.*, p.uuid FROM pt_journal_lines l JOIN pt_gusto_payrolls p ON p.entry_id = l.entry_id WHERE p.check_date BETWEEN ? AND ?`, bounds.start, bounds.end)
  const payroll: Data[] = payrolls.map(p => {
    const own = lines.filter(l => l.uuid === p.uuid), net = (where: (l: Data) => boolean) => own.filter(where).reduce((sum, l) => sum + l.debit_cents - l.credit_cents, 0)
    const gross = net(l => l.memo === 'Gross wages'), employerTax = net(l => l.memo === 'Employer payroll taxes'), bankDebit = -net(l => l.memo.startsWith('Gusto '))
    return { ...p, journalGross: gross, journalEmployerTax: employerTax, journalDebit: bankDebit,
      ties: !!p.cancelled || p.status === 'booked' && p.entry_status === 'posted' && !p.reversed_by_id && !p.reason && (!!p.named || gross === p.gross_cents && employerTax === p.employer_tax_cents && bankDebit === p.debit_cents) && net(() => true) === 0 }
  })
  const totals = { gross: 0, employerTax: 0, withheld: 0, net: 0, debit: 0 }
  for (const p of payroll.filter(p => !p.cancelled)) { totals.gross += p.gross_cents; totals.employerTax += p.employer_tax_cents; totals.withheld += p.withheld_cents; totals.net += p.net_cents; totals.debit += p.debit_cents }
  // A W-9 is a US form. Other companies have no supplier who could sign one.
  const w9 = currency === 'USD' ? await missingW9(db,taxYear) : []
  const payrollQuarters = currency === 'USD' ? await Promise.all(bounds.periods.filter(isQuarterEnd).map(period => payrollTieOut(db, period))) : []
  const payrollExceptions = payrollQuarters.filter(q => !q.check.ok)
  const activeQuarters = payrollQuarters.filter(q => q.active)
  const checks = [
    {key:'year-end-w9',title:'Paid vendors without a W-9',ok:w9.length===0,detail:`${w9.length} paid vendors lack a certified W-9. Review classification with the accountant.`,items:w9.map(v=>({kind:'vendor',id:v.id,label:`${v.name}: W-9 ${v.w9.status}`}))},
    { key: 'year-end-1099', title: `1099 readiness · calendar ${taxYear}`, ok: missing.length === 0 && unknown.length === 0 && tax.otherBoxes.length === 0 && withholding.length === 0,
      detail: `${tax.forms.length} 1099-NEC forms and ${tax.miscForms.length} 1099-MISC forms. ${missing.length} vendors are missing filing details, ${unknown.length} have unknown payment methods, ${withholding.length} have backup-withholding flags and ${tax.otherBoxes.length} need separate MISC box review. ${tax.unmarked.length} paid vendors to review for classification. External filing and recipient delivery require separate confirmation.`,
      items: [...tax.otherBoxes.map(c => ({ kind: 'vendor', id: c.id, label: `${c.name}: ${c.taxBox} needs separate filing review` })),
        ...withholding.map(c => ({ kind: 'vendor', id: c.id, label: `${c.name} (${c.taxBox}): review backup withholding` })),
        ...missing.map(c => ({ kind: 'vendor', id: c.id, label: `${c.name} (${c.taxBox}): missing ${c.missing.join(' and ')}` })),
        ...unknown.map(c => ({ kind: 'vendor', id: c.id, label: `${c.name}: payment methods unknown` }))] },
    { key: 'year-end-payroll', title: 'Payroll year-end totals tied to journals', ok: payroll.every(p => p.ties),
      detail: payroll.length ? `${payroll.length} imported Gusto payrolls; ${payroll.filter(p => !p.ties).length} held, reversed, changed in Gusto or not tied.${payroll.some(p => p.named) ? ` ${payroll.filter(p => p.named).length} recorded by an entry a person named.` : ''} Compare these recorded totals with the provider’s year-end reports; no external filing is certified.` : 'No imported payroll records in this fiscal year. Review any payroll outside Pantry against provider reports; this is not verification that no payroll occurred.',
      items: payroll.filter(p => !p.ties).map(p => ({ kind: 'gusto-payroll', id: p.uuid, label: p.reason || 'Posted payroll does not tie to its imported totals' })) },
  ]
  if (activeQuarters.length) checks.push({
    key: 'year-end-payroll-tie-out', title: 'Quarterly payroll evidence reviewed for the fiscal year',
    ok: payrollExceptions.length === 0,
    detail: payrollExceptions.length ? payrollExceptions.map(q => `${q.period} · ${q.check.detail}`).join(' ')
      : `${activeQuarters.length} quarters with payroll activity tie to provider evidence.`,
    items: payrollExceptions.flatMap(q => q.check.items.length ? q.check.items : [{ kind: 'payroll-quarter', id: q.period, label: q.check.detail }]),
  })
  return { ...bounds, taxYear, tax, payroll, payrollTotals: totals, payrollQuarters, checks }
}
