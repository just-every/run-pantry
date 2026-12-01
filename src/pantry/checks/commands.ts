import type { Command } from '../context'
import { saveSettings } from './settings'
import { approveCheckHold, issueChecks } from './issue'
import { cancelCheckHold, recordCheckCallback, setFirstCheckThreshold } from './holds'
import { voidCheck } from './void'
import { exportPositivePay } from './positive-pay'

export { checksView } from './views'
export const checkCommands: Record<string, Command> = {
  'check.settings': saveSettings,
  'check.issue': issueChecks,
  'check.first-payment-settings': setFirstCheckThreshold,
  'check.record-callback': recordCheckCallback,
  'check.approve-hold': approveCheckHold,
  'check.cancel-hold': cancelCheckHold,
  'check.void': voidCheck,
  'check.export-positive-pay': exportPositivePay,
}
