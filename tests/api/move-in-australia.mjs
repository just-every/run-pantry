// An Australian organisation leaves Xero: its exports write the day first, its
// dates of 12 and under read either way, and its books are in Australian dollars.
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { xeroExports } from './xero.mjs'

/** The recorded exports as an Australian organisation's Xero writes them. */
async function australian() {
  const pkg = await xeroExports()
  for (const file of Object.values(pkg.files)) file.content = file.content.replace(/\b(\d\d)\/(\d\d)\/(\d{4})\b/g, '$2/$1/$3')
  return pkg
}

export async function australianXero(t) {
  const h = await harness(); t.after(() => h.close())
  await h.command('entity.save', { legalName: 'Juniper Lane Design Pty Ltd', entityType: 'other', currency: 'AUD', fiscalYearStart: 7, taxMethod: 'cash', booksStart: '2026-09-01' })
  const pkg = await australian(), preview = await h.command('move-in.preview', pkg)
  assert.deepEqual([preview.refused, preview.checks.filter(c => !c.ok)], [[], []])
  assert.deepEqual([preview.counts.openInvoices.accepted, preview.counts.unpaidBills.accepted], [2, 2])
  await h.command('move-in.commit', { ...pkg, fingerprint: preview.fingerprint })
  const { results } = await h.db.prepare("SELECT number, issue_date, due_date FROM pt_invoices ORDER BY number").all()
  assert.deepEqual(results.map(i => [i.number, i.issue_date, i.due_date]), [['INV-0112', '2026-07-15', '2026-08-14'], ['INV-0118', '2026-08-10', '2026-09-09']])

  // Two orders in one move cannot both be right. Nothing is guessed.
  const mixed = await australian()
  mixed.files.bills = (await xeroExports()).files.bills
  assert.match(JSON.stringify(await h.command('move-in.preview', mixed, undefined, 400)), /only reads day first and .* only month first/)
}
