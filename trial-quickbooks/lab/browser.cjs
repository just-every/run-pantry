// A browser somebody keeps open: node browser.cjs PORT PLAY_PORT [cookie]. The small `web` program talks to it.
const { chromium } = require('playwright'), http = require('node:http'), fs = require('node:fs')
const [port, play, cookie] = [Number(process.argv[2]), Number(process.argv[3]), process.argv[4]]
const origin = `http://127.0.0.1:${play}`
const now = async () => new Date((await (await fetch(`http://127.0.0.1:${play + 1}/now`)).json()).now)
;(async () => {
  const browser = await chromium.launch(), context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'America/New_York', acceptDownloads: true })
  if (cookie) { const [name, ...rest] = cookie.split(';')[0].split('='); await context.addCookies([{ name, value: rest.join('='), url: origin, httpOnly: true, sameSite: 'Lax' }]) }
  const page = await context.newPage(); await page.clock.install({ time: await now() })
  const dialogs = []; page.on('dialog', d => { dialogs.push(d.message()); d.accept() })
  const downloads = []; page.on('download', async d => { const to = `/tmp/play-download-${Date.now()}-${d.suggestedFilename()}`; await d.saveAs(to); downloads.push(to) })
  const seen = async () => {
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {}); await page.waitForTimeout(300)
    const text = await page.evaluate(() => {
      const out = [], walk = n => { for (const c of n.childNodes) {
        if (c.nodeType === 3) { const t = c.textContent.replace(/\s+/g, ' '); if (t.trim()) out.push(t) }
        else if (c.nodeType === 1) {
          const s = getComputedStyle(c); if (s.display === 'none' || s.visibility === 'hidden') continue
          const tag = c.tagName; if (['SCRIPT', 'STYLE', 'SVG', 'svg', 'NOSCRIPT', 'TEMPLATE'].includes(tag)) continue
          const block = !/^inline/.test(s.display)
          if (block) out.push('\n')
          if (tag === 'INPUT' || tag === 'TEXTAREA') out.push(` {${c.type === 'checkbox' || c.type === 'radio' ? (c.checked ? 'x' : ' ') + ' ' + c.type : 'field'} ${c.labels?.[0]?.innerText?.replace(/\s+/g, ' ').slice(0, 60) || c.getAttribute('aria-label') || c.name}: ${c.type === 'password' ? '' : c.value}} `)
          else if (tag === 'SELECT') out.push(` {choice ${c.labels?.[0]?.firstChild?.textContent || c.getAttribute('aria-label') || c.name}: ${c.selectedOptions[0]?.text}; of ${[...c.options].slice(0, 12).map(o => o.text).join(' | ')}} `)
          else if (tag === 'BUTTON') out.push(`[button: ${(c.innerText || c.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim()}${c.disabled ? ' (off)' : ''}] `)
          else if (tag === 'A') { out.push('<'); walk(c); out.push(`→ ${(c.getAttribute('href') || '').slice(0, 120)}>`) }
          else if (tag === 'SUMMARY') { out.push('[button: '); walk(c); out.push(']') }
          else if (tag === 'TD' || tag === 'TH') { walk(c); out.push(' | ') }
          else walk(c)
          if (block) out.push('\n')
        } } }
      walk(document.body); return out.join('').replace(/[ \t]+/g, ' ').replace(/ ?\n[\n ]*/g, '\n').trim()
    })
    return `${page.url()}\n${dialogs.splice(0).map(d => `(a box asked: "${d}", answered OK)\n`).join('')}${downloads.splice(0).map(d => `(downloaded ${d})\n`).join('')}${text.slice(0, 14000)}${text.length > 14000 ? '\n… more: use `web more`' : ''}`
  }
  let last = ''
  const find = async words => {
    for (const make of [w => page.getByRole('button', { name: w, exact: true }), w => page.getByRole('link', { name: w, exact: true }), w => page.getByRole('tab', { name: w, exact: true }), w => page.getByRole('button', { name: w }), w => page.getByRole('link', { name: w }), w => page.getByLabel(w, { exact: true }), w => page.getByText(w, { exact: true }), w => page.getByText(w)]) {
      const all = make(words), n = await all.count(); for (let i = 0; i < n; i++) if (await all.nth(i).isVisible()) return all.nth(i)
    }
    throw new Error(`Nothing on this page is called "${words}"`)
  }
  // The field with exactly this label first: "State" is not "State for Pennsylvania sales tax".
  const field = async label => { for (const f of [page.getByLabel(label, { exact: true }), page.getByLabel(new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)), page.getByLabel(label), page.locator(`[name="${label}"]`)]) { const n = await f.count(); for (let i = 0; i < n; i++) if (await f.nth(i).isVisible()) return f.nth(i) } throw new Error(`No field is called "${label}"`) }
  const verbs = {
    open: async ([where]) => { await page.clock.setSystemTime(await now()); await page.goto(where.startsWith('http') ? where : origin + where, { waitUntil: 'load' }) },
    look: async () => {}, back: async () => { await page.goBack() }, more: async () => {},
    click: async ([words]) => { const target = await find(words); await target.click({ timeout: 8000 }) },
    type: async ([label, value]) => { await (await field(label)).fill(value) },
    choose: async ([label, value]) => { await (await field(label)).selectOption({ label: value }) },
    upload: async ([label, path]) => { await page.getByLabel(label).first().setInputFiles(path) },
    picture: async ([path]) => { await page.screenshot({ path, fullPage: true }) },
  }
  http.createServer(async (req, res) => {
    const parts = []; for await (const p of req) parts.push(p)
    const { verb, args } = JSON.parse(Buffer.concat(parts)); let out
    try { if (!verbs[verb]) throw new Error('No such word: ' + verb); await verbs[verb](args); if (verb === 'more') { const text = await page.evaluate(() => document.body.innerText); out = text.slice(9000, 40000) } else out = await seen() } catch (e) { out = 'Could not: ' + String(e.message).split('\n')[0] }
    fs.appendFileSync(`/root/lab/browser-${port}.jsonl`, JSON.stringify({ at: (await now()).toISOString(), verb, args, answer: out.slice(0, 1500) }) + '\n'); res.end(out)
  }).listen(port, '127.0.0.1', () => console.log('browser ready'))
})()
