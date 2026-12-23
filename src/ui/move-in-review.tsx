// What no export or spreadsheet carries, typed at review on every way in: each
// bank account's last reconciled statement with the items it does not show yet,
// and the customers who asked for no reminders.
import { Field } from './kit'

export type ReviewBank = { account: string; institution: string; last4: string; statementBalance: string; statementDate: string; outstanding: string }
export const blankReviewBank = (): ReviewBank => ({ account: '', institution: '', last4: '', statementBalance: '', statementDate: '', outstanding: '' })

/** `nth` numbers the labels where several accounts stand in one form. */
export function ReviewBankFields({ bank, index, accountLabel, nth = '', onChange }: { bank: ReviewBank; index: number; accountLabel: string; nth?: string; onChange: (bank: ReviewBank) => void }) {
  const set = (key: keyof ReviewBank) => (e: any) => onChange({ ...bank, [key]: e.target.value })
  return <div className="grid-form line">
    <Field label={accountLabel + nth} name={`b-account-${index}`} value={bank.account} onChange={set('account')} />
    <Field label={`Bank${nth}`} name={`b-inst-${index}`} value={bank.institution} onChange={set('institution')} />
    <Field label={`Last four digits${nth}`} name={`b-last4-${index}`} value={bank.last4} inputMode="numeric" onChange={set('last4')} />
    <Field label={`Reconciled statement balance${nth}`} name={`b-bal-${index}`} value={bank.statementBalance} inputMode="decimal" onChange={set('statementBalance')} />
    <Field label={`Statement date${nth}`} name={`b-date-${index}`} type="date" value={bank.statementDate} hint="Leave empty if the statement ends on the cutover date and shows everything." onChange={set('statementDate')} />
    <Field label={`Not on that statement yet${nth}`} name={`b-out-${index}`} value={bank.outstanding} type="textarea" hint="One per line: date (2026-10-30), description, amount. Money out is negative." onChange={set('outstanding')} />
  </div>
}

export function NoReminders({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <Field label="Customers who asked for no reminders" name="stop" value={value} type="textarea" hint="One name per line, as in the customer list. The files do not carry this." onChange={(e: any) => onChange(e.target.value)} />
}
export const stopNames = (value: string) => value.split('\n').map(s => s.trim()).filter(Boolean)
