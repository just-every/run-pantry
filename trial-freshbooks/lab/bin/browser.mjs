// A browser that stays open. One window per person: owner is signed in, others are not.
import http from 'node:http'
import { createRequire } from 'node:module'
import { readFileSync, readdirSync } from 'node:fs'
const { chromium } = createRequire('/root/run-pantry/package.json')('@playwright/test')
const port = Number(process.env.LAB_PORT ?? 8787), origin = `http://127.0.0.1:${port}`, windows = {}
const ctl = async (route, body = {}) => (await fetch(`http://127.0.0.1:${port + 3}/${route}`, { method: 'POST', body: JSON.stringify(body) })).json()
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-sandbox'], proxy: undefined, env: { HOME: process.env.HOME, PATH: process.env.PATH } })
async function win(who) {
  if (!windows[who]) { const context = await browser.newContext({ baseURL: origin, viewport: { width: 1280, height: 1600 }, acceptDownloads: true })
    if (who === 'owner') { const { cookie } = await ctl('cookie'); const [name, ...v] = cookie.split('='); await context.addCookies([{ name, value: v.join('='), url: origin }]) }
    const page = await context.newPage(); page.on('dialog', d => d.accept()); windows[who] = { page, context, downloads: [] }; page.on('download', async d => { const to = `/root/lab/downloads/${who}/${d.suggestedFilename()}`; await d.saveAs(to); windows[who].downloads.push(to) }) }
  const w = windows[who]; const { now } = await ctl('clock'); await w.page.clock.setFixedTime(new Date(now)); return w }
// An owner whose session ended asks for the emailed link and opens it.
const OWNER = process.env.LAB_OWNER ?? 'maren@larkspur.example.com', box = (process.env.LAB_DATA_DIR ?? '/root/lab/data') + '/mail/' + OWNER
async function signIn(p, back) {
  await p.goto(origin + '/signin', { waitUntil: 'domcontentloaded' }); if (!p.url().includes('/signin')) return p.goto(origin + back)
  await p.getByLabel('Email').fill(OWNER); await p.getByRole('button', { name: 'Email a sign-in link' }).click(); await p.waitForTimeout(1500)
  const last = JSON.parse(readFileSync(`${box}/${readdirSync(box).filter(f => f.endsWith('.json')).sort().at(-1)}`)); const link = /http\S+\/auth\/confirm\S+/.exec(last.text)[0]
  await p.goto(link, { waitUntil: 'domcontentloaded' }); const b = p.getByRole('button').first(); if (await b.count()) await b.click(); await p.waitForTimeout(1200)
  const c = (await p.context().cookies()).find(c => c.name.includes('session') || c.httpOnly); await ctl('setCookie', { cookie: `${c.name}=${c.value}` }); await p.goto(origin + back, { waitUntil: 'domcontentloaded' })
}
const read = async p => { await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {}); await p.waitForTimeout(250); return p.evaluate(() => {
  const seen = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width && r.height && s.visibility !== 'hidden' }
  const label = e => (e.labels?.[0]?.innerText || e.getAttribute('aria-label') || e.placeholder || e.name || '').trim().replace(/\s+/g, ' ')
  const ctrls = [...document.querySelectorAll('button,a[href],input,select,textarea,summary')].filter(seen).map(e => e.tagName === 'A' ? `link "${e.innerText.trim().replace(/\s+/g, ' ')}" ${e.getAttribute('href')}` : ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.tagName) ? `${e.type} field "${label(e)}" = ${e.type === 'checkbox' || e.type === 'radio' ? e.checked : JSON.stringify(e.tagName === 'SELECT' ? e.selectedOptions[0]?.text : e.value)}${e.tagName === 'SELECT' ? ' choices: ' + [...e.options].slice(0, 60).map(o => o.text).join(' | ') : ''}` : `${e.tagName === 'SUMMARY' ? 'fold' : 'button'} "${(e.innerText || e.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ')}"${e.disabled ? ' (off)' : ''}`)
  return { url: location.pathname + location.search, text: document.body.innerText.slice(0, 16000), ctrls: [...new Set(ctrls)] } }) }
http.createServer((req, res) => { let raw = ''; req.on('data', c => raw += c); req.on('end', async () => { try {
  const { who, verb, a, b } = JSON.parse(raw), w = await win(who), p = w.page; w.downloads.length = 0
  const find = async (text, kinds) => { for (const k of kinds) { const l = k === 'field' ? p.getByLabel(text) : p.getByRole(k, { name: text }); for (const exact of [true, false]) { const e = k === 'field' ? p.getByLabel(text, { exact }) : p.getByRole(k, { name: text, exact }); const n = await e.count(); for (let i = 0; i < n; i++) if (await e.nth(i).isVisible()) return e.nth(i) } } const t = p.getByText(text, { exact: true }).first(); if (await t.count()) return t; throw new Error('Nothing on this page is called ' + text) }
  if (verb === 'open') await p.goto(a.startsWith('http') ? a : origin + a, { waitUntil: 'domcontentloaded' })
  if (who === 'owner' && verb === 'open' && (p.url().includes('/signin') || await p.getByText('Sign in to see').count())) await signIn(p, a)
  if (verb === 'press') await (await find(a, ['button', 'link', 'tab', 'checkbox', 'radio'])).click({ timeout: 8000 })
  else if (verb === 'fill') { const e = await find(a, ['field']); const tag = await e.evaluate(x => x.tagName + ':' + x.type); if (tag.startsWith('SELECT')) await e.selectOption({ label: b }); else if (/checkbox|radio/.test(tag)) await e.setChecked(b !== 'off'); else if (tag.endsWith(':file')) await e.setInputFiles(b.split(',')); else await e.fill(b) }
  else if (verb === 'picture') { await p.screenshot({ path: a, fullPage: true }) }
  const out = await read(p); res.end(JSON.stringify({ ...out, downloads: w.downloads })) } catch (e) { res.end(JSON.stringify({ error: String(e.message ?? e).slice(0, 600) })) } }) }).listen(port + 4, '127.0.0.1', () => console.log('browser ready'))
