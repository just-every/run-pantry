import type { Context } from '../context'
import { requireThat } from '../core'
import { one } from '../db'

export const RATE_SCALE = 100_000_000n

export function currencyReader(c: Context) {
  const actor = c.actor
  requireThat(actor.kind === 'person' && ['owner', 'accountant'].includes(actor.role) && actor.policy?.bankAccounts == null && !actor.policy?.maskBank && !actor.policy?.maskTin,
    'An owner or unrestricted accountant reviews foreign amount worksheets', 403)
  return actor
}

export function homeAmount(foreign: number, rate: number) {
  const n = (BigInt(foreign) * BigInt(rate) + RATE_SCALE / 2n) / RATE_SCALE
  requireThat(n <= BigInt(Number.MAX_SAFE_INTEGER), 'Converted amount is too large')
  return Number(n)
}

export async function savedRate(db: D1Database, id: string) {
  const rate = await one(db, 'SELECT * FROM pt_currency_rates WHERE id = ?', id)
  requireThat(rate, 'Dated rate is missing', 404)
  return rate
}
