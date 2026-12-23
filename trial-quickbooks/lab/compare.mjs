// node compare.mjs [AS-OF] [KNOWN]     the store beside the true record: balances, open items, reminders after payment, closed months, tax
import { ACCOUNTS, NO_REMINDERS, TAX, money } from './company.mjs'
import { balancesAt, invoices, openAt, tax } from './months.mjs'
const play = Number(process.env.PLAY_PORT ?? 8790), at = process.argv[2] ?? '2027-03-31', known = process.argv[3] ?? '2099-01-01'
const sql = async (text, ...params) => { const r = await (await fetch(`http://127.0.0.1:${play + 1}/sql`, { method: 'POST', body: JSON.stringify({ sql: text, params }) })).json(); if (r.error) throw new Error(r.error); return r }
const say = (title, list) => console.log(`\n== ${title}: ${list.length}${list.length ? '\n  ' + list.join('\n  ') : ''}`)

const rows = await sql(`select a.code, a.name, sum(l.debit_cents-l.credit_cents) v from pt_journal_lines l join pt_journal_entries e on e.id=l.entry_id join pt_accounts a on a.id=l.account_id where e.status in ('posted','reversed') and e.entry_date<=? group by a.id`, at)
const true_ = balancesAt(at, known), mine = new Map(rows.map(r => [r.code, r.v])), name = Object.fromEntries([...rows.map(r => [r.code, r.name]), ...ACCOUNTS.map(a => [a[0], a[1]])])
const codes = [...new Set([...true_.keys(), ...mine.keys()])].sort()
say(`accounts whose balance differs on ${at}, of ${codes.length}`, codes.filter(c => (mine.get(c) ?? 0) !== (true_.get(c) ?? 0)).map(c => `${c} ${name[c]}: Pantry ${money(mine.get(c) ?? 0)}, true ${money(true_.get(c) ?? 0)}, off by ${money((mine.get(c) ?? 0) - (true_.get(c) ?? 0))}`))

// Open items by party and amount, since numbers differ.
const alloc = kind => `coalesce((select sum(x.amount_cents) from pt_allocations x where x.target_kind='${kind}' and x.target_id=i.id and x.allocation_date<=?2 and (x.voided_on is null or x.voided_on>?2)),0)`
const inv = await sql(`select i.id,i.number,i.kind,i.status,i.issue_date d,i.due_date due,i.total_cents t,i.tax_cents tax,i.opening o,c.name party,${alloc('invoice')} paid from pt_invoices i join pt_contacts c on c.id=i.customer_id where i.issue_date<=?1`, at, at)
const norm = s => s.toLowerCase().replace(/store 14.*|king of prussia flagship/, 'kop').replace(/[^a-z0-9]/g, '')
const same = (a, b) => { const [x, y] = [norm(a), norm(b)]; return x === y || x.endsWith(y) || y.endsWith(x) }
const truth = openAt(at, known), left = inv.filter(i => i.kind === 'invoice' && !['draft', 'void', 'voided'].includes(i.status)).map(i => ({ ...i, open: i.t - i.paid })).filter(i => i.open)
const lost = []
for (const t of truth.invoices) { const k = left.findIndex(i => same(i.party, t.party) && i.open === t.open && i.due === t.due); const j = k >= 0 ? k : left.findIndex(i => same(i.party, t.party) && i.open === t.open); if (j < 0) lost.push(`${t.key} ${t.party} open ${money(t.open)} due ${t.due}`); else { if (left[j].due !== t.due) lost.push(`${t.key} ${t.party}: due ${left[j].due}, true ${t.due}`); left.splice(j, 1) } }
say(`open invoices of the record that Pantry does not show so, of ${truth.invoices.length}`, lost)
say('open invoices in Pantry the record does not know', left.map(i => `${i.number} ${i.party} open ${money(i.open)} due ${i.due}`))
const bills = (await sql(`select i.id,i.reference,i.status,i.bill_date d,i.due_date due,i.total_cents t,c.name party,${alloc('bill')} paid from pt_bills i join pt_contacts c on c.id=i.vendor_id where i.bill_date<=?1`, at, at)).filter(b => !['draft', 'void', 'voided', 'reversed'].includes(b.status)).map(b => ({ ...b, open: b.t - b.paid })).filter(b => b.open)
const gone = truth.bills.filter(t => { const k = bills.findIndex(b => same(b.party, t.party) && b.open === t.total); if (k < 0) return true; bills.splice(k, 1) })
say(`unpaid bills of the record that Pantry does not show, of ${truth.bills.length}`, gone.map(b => `${b.key} ${b.party} ${money(b.total)}`))
say('unpaid bills in Pantry the record does not know', bills.map(b => `${b.reference} ${b.party} ${money(b.open)}`))

const sent = await sql(`select d.kind,d.step,d.at,d.status,d.recipient,i.number,i.total_cents t,i.issue_date dt,i.opening o,c.name party from pt_deliveries d join pt_invoices i on i.id=d.invoice_id join pt_contacts c on c.id=i.customer_id order by d.at`)
const find = d => invoices.find(i => same(i.party, d.party) && i.total === d.t && i.date === d.dt) ?? invoices.find(i => same(i.party, d.party) && i.total === d.t)
const paidOn = i => { let open = i.total; for (const s of [...i.settled].sort((a, b) => a.paid.localeCompare(b.paid))) { open -= s.amount; if (open <= 0) return s } }
const reminders = sent.filter(d => d.kind === 'reminder' || /remind/.test(d.kind))
say('mails to customers by kind', Object.entries(Object.groupBy(sent, d => `${d.kind} ${d.status}`)).map(([k, v]) => `${k}: ${v.length}`))
const flag = [], wanted = []
for (const d of reminders) { const i = find(d), day = new Date(typeof d.at === 'number' ? d.at * 1000 : /^\d+$/.test(d.at) ? d.at * 1000 : d.at).toISOString().slice(0, 10); if (!i) { flag.push(`${day} ${d.number} ${d.party}: not in the record`); continue }
  const p = paidOn(i); if (p && p.paid <= day) flag.push(`${day} ${d.party} ${i.key} ${money(i.total)} step ${d.step}: paid ${p.paid}, on the bank ${p.date}, in the office ${p.known}`)
  if (NO_REMINDERS.some(n => same(n, d.party))) wanted.push(`${day} ${d.party} ${i.key}`) }
say(`reminders (${reminders.length}) sent after the customer had paid`, flag); say('reminders to somebody who wanted none', wanted)

const periods = await sql(`select start_date s,end_date e,status,locked_at l from pt_periods order by s`)
say('months', periods.map(p => `${p.s} ${p.status} ${p.l ?? ''}`))
const late = await sql(`select e.number,e.entry_date d,e.memo,e.posted_at p,x.locked_at l from pt_journal_entries e join pt_periods x on e.entry_date between x.start_date and x.end_date where x.locked_at is not null and e.posted_at>x.locked_at`)
say('entries posted into a month after it was locked', late.map(e => `${e.number} ${e.d} ${e.memo} posted ${e.p}, locked ${e.l}`))
say('entries dated after the clock', (await sql(`select number,entry_date d,memo from pt_journal_entries where entry_date>?`, at > '2027-03-31' ? at : '2027-04-30')).map(e => `${e.number} ${e.d} ${e.memo}`))
for (const month of ['2027-02', '2027-03']) { const charged = await sql(`select a.code, -sum(l.debit_cents-l.credit_cents) v from pt_journal_lines l join pt_journal_entries e on e.id=l.entry_id join pt_accounts a on a.id=l.account_id where a.code in ('2200','2210') and e.entry_date like ? and e.source_kind in ('invoice','credit','credit_note') group by a.code`, month + '%')
  console.log(`\n== sales tax charged in ${month}: Pantry PA ${money(charged.find(c => c.code === TAX.PA)?.v ?? 0)}, NJ ${money(charged.find(c => c.code === TAX.NJ)?.v ?? 0)}; true PA ${money(tax[month].PA)}, NJ ${money(tax[month].NJ)}`) }
console.log('\nsource kinds:', (await sql(`select source_kind k,count(*) n from pt_journal_entries group by k`)).map(r => `${r.k} ${r.n}`).join(', '))
