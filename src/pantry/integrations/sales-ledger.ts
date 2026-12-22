// The three calls any billing tool uses. docs/sales-ledger.md is their contract.
import type { Context as HonoContext, Hono } from 'hono'
import { authority, type Integration } from '../access'
import type { Context } from '../context'
import { Fault, requireThat, type Data } from '../core'
import { run } from '../db'
import { books, publicBooks } from '../sales-ledger/books'
import { checkEntries } from '../sales-ledger/check'
import { recordEntries } from '../sales-ledger/record'

const SCOPES = ['contacts:write', 'invoices:write', 'payments:write', 'post']

export function registerSalesLedger(app: Hono<any>) {
  const context = async (c: HonoContext): Promise<Context & { actor: Integration }> => {
    const credential = c.get('integration') as Integration & { scopes: string[] }, missing = SCOPES.filter(s => !credential.scopes.includes(s))
    requireThat(!missing.length, `The sales ledger needs a credential that also has ${missing.join(', ')}. Ask the owner for one.`, 403)
    const actor = { ...credential, scope: 'invoices:write' }
    await run(c.env.DB, [authority(actor, 'post')])
    return { db: c.env.DB, env: c.env, request: c.req.raw, actor }
  }
  const body = async (c: HonoContext): Promise<Data> => {
    const raw = await c.req.text()
    requireThat(raw.length <= 8_000_000, 'Request too large', 413)
    let value: Data
    try { value = JSON.parse(raw) } catch { throw new Fault(400, 'Send a JSON object') }
    requireThat(value && typeof value === 'object' && !Array.isArray(value), 'Send a JSON object')
    return value
  }
  app.get('/sales-ledger', async c => c.json(publicBooks(await books((await context(c)).db))))
  app.post('/sales-ledger', async c => c.json(await recordEntries(await context(c), await body(c))))
  app.post('/sales-ledger/check', async c => c.json(await checkEntries((await context(c)).db, await body(c))))
}
