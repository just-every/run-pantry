import { expireReplayCalls } from '../modules/agent-door/index.ts'
import { expireBusinessApprovals } from './agent-door/maintenance'
import { drainDocumentObjects } from './document-objects.mjs'
import { runHostedBackup } from './hosted-backup.mjs'
import { upgradeTins } from './contractor-tin'
import type { Bindings } from '../auth.server'
import { runDue } from './feeds/sync'
import { runDueWork } from './due'
import { runAgent, takeUpWaiting } from './questions/run'
import { runWebhooks } from './webhooks/deliver'
import { loadHomeCurrency } from './settings'

/** Minute delivery ticks preserve the existing half-hour accounting schedule. */
export async function runScheduled(controller:{cron:string;scheduledTime:number},env:Bindings) {
  await upgradeTins(env)
  await loadHomeCurrency(env)
  await drainDocumentObjects(env.DB,env.PANTRY_DOCUMENTS)
  const deliveries=runWebhooks(env,controller.scheduledTime)
  if(controller.cron!=='*/30 * * * *'){await Promise.all([deliveries,runHostedBackup(env,controller.scheduledTime,{resumeOnly:true})]);return}
  await expireBusinessApprovals(env.DB)
  await expireReplayCalls({ options: { db: env.DB }, now: Date.now })
  await runDue(env,10)
  await Promise.all([runHostedBackup(env,controller.scheduledTime),deliveries,runDueWork(env,{scheduled:true,reportAt:new Date(controller.scheduledTime)}),takeUpWaiting(env).then(()=>runAgent(env,{scheduled:true}))])
}
