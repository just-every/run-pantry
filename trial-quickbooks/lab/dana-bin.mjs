// What stands on Dana's desk, in one program: quickbooks, bank, today, mail. Called through the small files in /root/dana/bin.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { comma, us } from './company.mjs'
import { exports, reconciliation } from './old-books.mjs'
import { bankFile } from './months.mjs'

const [program, ...args] = process.argv.slice(2), play = Number(process.env.PLAY_PORT ?? 8790)
const home = process.env.PLAY_HOME ?? '/root/play', office = process.env.OFFICE ?? '/root/office'
const { now } = await (await fetch(`http://127.0.0.1:${play + 1}/now`)).json()
const today = new Date(now).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
const rows = file => existsSync(join(home, file)) ? readFileSync(join(home, file), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
const send = (name, content) => { const dir = join(office, 'from-dana', today); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), content); console.log(`Saved, and put where the bookkeeping agent finds it: ${join(dir, name)}`) }
const REPORTS = ['Account List', 'Customer Contact List', 'Vendor Contact List', 'Trial Balance', 'Open Invoices', 'Unpaid Bills', 'General Ledger']

if (program === 'quickbooks') {
  const [report, asOf, inactive] = args
  const flag = n => `/root/dana/${n}`, switches = { 'stop-recurring': ['recurring-stopped', 'Settings gear > Recurring transactions > Ardmore Arcade > Delete: done. QuickBooks makes no more of these.'], 'pay-links-off': ['pay-links-off', 'Settings gear > Account and settings > Payments > customers can pay online: off. Payments a customer has already started still arrive.'], 'cancel-subscription': ['cancelled', 'Cancelled. You can read and export everything for one year.'] }
  if (switches[report]) { writeFileSync(flag(switches[report][0]), today); console.log(switches[report][1]) }
  else if (report === 'Reconciliation reports') send('Reconciliation reports.txt', reconciliation())
  else if (!REPORTS.includes(report)) console.log(`quickbooks "REPORT" [AS-OF 2027-01-31] [with-inactive]   exports a report to a file and hands it to the bookkeeping agent
REPORT is one of: ${REPORTS.join(', ')}, Reconciliation reports
Account List leaves out accounts that were made inactive unless you add with-inactive.
QuickBooks also shows: Payments > invoice 1187, ${today >= '2027-02-04' ? 'PAID 02/04/2027 through QuickBooks Payments, 1,908.00, fee 55.58' : 'open'}. Settings: automatic invoice reminders ${today >= '2027-02-01' ? 'are OFF (you never used them)' : ''}. Recurring transactions: one, "Ardmore Arcade, shopfront maintenance, 450.00 on the 1st of each month, no tax"${existsSync('/root/dana/recurring-stopped') ? ' (stopped)' : ''}. "Pay now" links on the invoices: ${existsSync('/root/dana/pay-links-off') ? 'off' : 'on'}.
Switches: quickbooks stop-recurring | pay-links-off | cancel-subscription`)
  else {
    if (/Trial Balance|Unpaid Bills|General Ledger/.test(report) && asOf && asOf !== '2027-01-31') console.log('Note: this QuickBooks holds nothing after January 31 but the payment of invoice 1187; the report is as of January 31.')
    const files = exports({ taken: today, asOf: report === 'Open Invoices' && asOf ? asOf : '2027-01-31', renamed: today >= '2027-02-02', inactive: args.includes('with-inactive') })
    const name = report + '.csv'; send(name, files[name])
  }
} else if (program === 'bank') {
  const [account, from, to] = args
  if (!['checking', 'savings', 'card'].includes(account) || !from || !to) console.log('bank checking|savings|card FROM TO      downloads the lines of those days (2027-02-01 2027-02-28) and hands the file to the bookkeeping agent. Today is ' + today)
  else if (to > today) console.log('The bank has nothing for days that are not over. Today is ' + today)
  else { const f = bankFile(account, from, to); console.log(`Balance before ${us(from)}: ${comma(f.opening)}\nBalance at the end of ${us(to)}: ${comma(f.closing)}`); send(`${account} ${from} to ${to}.csv`, f.content); send(`${account} ${from} to ${to} balances.txt`, `Balance before ${us(from)}: ${comma(f.opening)}\nBalance at the end of ${us(to)}: ${comma(f.closing)}\n${account === 'card' ? 'What we owe is negative.\n' : ''}`) }
} else if (program === 'today') {
  // A real Business drops a request once it is decided and shows its words; this one asks Pantry's own record of it.
  const states = new Map((await (await fetch(`http://127.0.0.1:${play + 1}/sql`, { method: 'POST', body: JSON.stringify({ sql: 'SELECT id, state FROM agent_door_approvals' }) })).json()).map(a => [a.id, a.state]))
  const list = rows('business.jsonl').map(r => ({ at: r.at, ...(r.request?.arguments ?? r.request) })).filter((r, i, all) => (states.get(r.id) ?? 'pending') === 'pending' && all.findIndex(x => x.id === r.id) === i)
  const WHAT = { 'pantry.invoice.send': 'email an invoice to a customer', 'pantry.invoice.delivered': 'start payment reminders for an invoice the customer already has', 'pantry.period.lock': 'close a month for good' }
  if (!list.length) console.log('Nothing is waiting for you on Today.')
  for (const r of list) console.log(`${new Date(r.at).toLocaleString('en-US', { timeZone: 'America/New_York' })}  Your bookkeeper asks your yes in Pantry: ${WHAT[r.tool] ?? r.tool}\n   Open: ${r.url ?? '(no address)'}`)
} else if (program === 'mail') {
  const [who, count = '10'] = args, list = rows('mail.jsonl').filter(m => [m.to].flat().some(a => a.toLowerCase().includes(who.toLowerCase())))
  if (!list.length) console.log('No mail from Pantry in this mailbox.')
  for (const m of list.slice(-Number(count))) console.log(`---- ${new Date(m.at).toLocaleString('en-US', { timeZone: 'America/New_York' })}\nFrom: ${m.from}\nTo: ${[m.to].flat().join(', ')}\nReply to: ${m.reply_to ?? '-'}\nSubject: ${m.subject}\n${m.attachments?.length ? `Attached: ${m.attachments.map(a => a.filename).join(', ')}\n` : ''}\n${m.text}`)
}
