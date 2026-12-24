// Checks and deposits the old books hold but no reconciled statement shows yet.
// They come in as lines of the opening entry, and count from their own date
// once a statement is reconciled: the entry's date is the day of the move.
import type { Data } from '../core'

const MARK = 'Not yet on a statement '
export const openingMemo = (x: Data) => `${MARK}${x.from}${x.what ? ` · ${x.what}` : ''}${x.date === x.from ? '' : ` · dated ${x.date}`}`
export const waitsForStatement = (memo: string) => memo.startsWith(MARK)
/** The same for ledger line `l` of entry `e`, in SQL. */
export const waitsSql = `(e.source_kind = 'opening' AND substr(l.memo, 1, ${MARK.length}) = '${MARK}')`
/** Whether a bank line's words name the check such a memo carries. Its dates are not numbers of a check. */
export function namesWaiting(memo: string, words: string) {
  const numbers = (text: string) => (text.match(/\d{3,}/g) ?? []).map(n => n.replace(/^0+/, ''))
  const own = numbers(memo.slice(MARK.length + 10).replace(/ · dated \d{4}-\d\d-\d\d$/, ''))
  return numbers(words).some(n => own.includes(n))
}

/** The day a bank account's ledger line `l` of entry `e` counts from, in SQL. */
export const bankDay = `(CASE WHEN e.source_kind = 'opening' AND EXISTS (SELECT 1 FROM pt_cutovers bc WHERE bc.opening_entry_id = e.id)
  THEN CASE WHEN substr(l.memo, 1, ${MARK.length}) = '${MARK}' THEN substr(l.memo, ${MARK.length + 1}, 10)
    ELSE min(e.entry_date, coalesce((SELECT ba.opening_date FROM pt_bank_accounts ba WHERE ba.account_id = l.account_id), e.entry_date)) END
  ELSE e.entry_date END)`
