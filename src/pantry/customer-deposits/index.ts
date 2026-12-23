import { authority } from '../access'
import { requireThat, text } from '../core'
import { run } from '../db'
import type { Command } from '../context'
import { depositApplicationStatements } from './applications'
import { recordDeposit } from './record'
import { customerDeposit } from './store'
export { customerDepositsView } from './store'

const record: Command = { need: 'post', async run(c, b) {
  requireThat(c.actor.kind === 'person', 'A person records a customer deposit', 403)
  return customerDeposit(c.db, (await recordDeposit(c, b)).id)
} }
const apply:Command={need:'post',async run(c,b){
  requireThat(c.actor.kind==='person','A person applies a customer deposit',403)
  const prepared=await depositApplicationStatements(c.db,c.actor,b)
  await run(c.db,[authority(c.actor,'post'),...prepared.statements])
  return customerDeposit(c.db,text(b.depositId,'Customer deposit'))
}}
export const customerDepositCommands:Record<string,Command>={'customer-deposit.record':record,'customer-deposit.apply':apply}
