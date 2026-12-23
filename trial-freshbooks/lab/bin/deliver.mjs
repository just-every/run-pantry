// deliver.mjs PACKAGE: moves the clock to each mail of a package and puts it in the mailbox.
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
const vault = process.env.HOME + '/vault/', port = Number(process.env.LAB_PORT ?? 8787) + 3
const ctl = async (route, body) => { const r = await fetch(`http://127.0.0.1:${port}/${route}`, { method: 'POST', body: JSON.stringify(body) }); const v = await r.json(); if (v.error) throw new Error(JSON.stringify(v.error)); return v }
for (const [at, to, from, subject, text, files] of JSON.parse(readFileSync(vault + 'mail.json'))[process.argv[2].split(':')[0]].filter((_, i) => !process.argv[2].includes(':') || i === Number(process.argv[2].split(':')[1]))) {
  const { now } = await ctl('clock', {}); if (Date.parse(at + ':00Z') > Date.parse(now)) await ctl('clock', { to: at + ':00Z', step: 360 })
  await ctl('deliver', { to, from, subject, text, attachments: files.map(f => ({ filename: basename(f), base64: readFileSync(vault + f).toString('base64') })) }); console.log(at, to, subject)
}
if (process.argv[3]) console.log(await ctl('clock', { to: process.argv[3], step: 360 }))
