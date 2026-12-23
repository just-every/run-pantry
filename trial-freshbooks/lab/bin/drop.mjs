// drop.mjs FROM TO [accounts]: puts the bank's files and the rates for these days in the owner's folder.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
const [from, to, which = 'chequing,usd,card'] = process.argv.slice(2), v = '/root/vault/', out = '/root/studio/owner/can-get/'
const files = { chequing: ['chequing-4410-january.csv', 'chequing-4410-february.csv'], usd: ['usd-7702-january.csv', 'usd-7702-february.csv'], card: ['card-9034-dec-21-jan-31.csv', 'card-9034-february.csv'] }
const names = { chequing: 'chequing-4410', usd: 'usd-7702', card: 'visa-9034' }
for (const a of which.split(',').filter(Boolean)) {
  const texts = files[a].map(f => readFileSync(v + 'bank/' + f, 'utf8').trim().split('\n')), rows = texts.flatMap(t => t.slice(1)).filter(r => r.slice(0, 10) >= from && r.slice(0, 10) <= to)
  const name = `${names[a]}-${from.slice(5)}-to-${to.slice(5)}.csv`
  writeFileSync(out + name, [texts[0][0], ...rows].join('\n') + '\n'); console.log(name, rows.length)
}
try { copyFileSync(`${v}rates/bank-rates-to-${to}.csv`, `${out}bank-rates-to-${to}.csv`); console.log('rates') } catch { console.log('no rates of that day') }
