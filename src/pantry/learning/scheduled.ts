import { standingAuthority, standingFence } from '../access-policy/banks'
import { Fault } from '../core'
import { all, guard, one } from '../db'
import { writeRecognition } from '../recognition/commands'
import { learnedPrepaid, learnedScheduler, recordApplication } from './prepaid'

// The source must be a single posted bank payment funded in full by one prepaid
// line. Prefer an explicitly recorded contact, otherwise require a unique exact
// name or confirmed alias. The approval event sets the cutoff for new funding.
const eligiblePayments = `
  WITH eligible AS (
    SELECT p.*, vendor.name AS vendor_name, m.id AS match_id, l.bank_account_id,
      j.id AS source_journal_id, j.entry_date, fund.id AS source_line_id, fund.debit_cents AS funded_cents,
      COUNT(*) OVER (PARTITION BY fund.id) AS matching_scopes
    FROM pt_learned_recognition p
    JOIN pt_contacts vendor ON vendor.id = p.vendor_id
    JOIN pt_journal_lines fund ON fund.account_id = p.balance_account_id
    JOIN pt_journal_entries j ON j.id = fund.entry_id
    JOIN pt_journal_lines bank ON bank.entry_id = j.id AND bank.credit_cents = fund.debit_cents AND bank.debit_cents = 0
    JOIN pt_match_postings mp ON mp.journal_line_id = bank.id AND mp.active = 1
    JOIN pt_matches m ON m.id = mp.match_id AND m.status = 'approved'
    JOIN pt_match_bank_lines mb ON mb.match_id = m.id AND mb.active = 1
    JOIN pt_bank_lines l ON l.id = mb.bank_line_id AND l.amount_cents = -fund.debit_cents
    JOIN pt_bank_accounts ba ON ba.id = l.bank_account_id AND ba.id = m.bank_account_id AND ba.account_id = bank.account_id
    WHERE p.status = 'approved' AND p.approved_revision = p.revision
      AND fund.credit_cents = 0 AND fund.debit_cents BETWEEN p.months AND p.max_cents
      AND j.status = 'posted' AND j.reversed_by_id IS NULL AND j.reverses_id IS NULL AND j.entry_date <= ?
      AND j.posted_at > (SELECT MAX(a.at) FROM pt_audit a WHERE a.actor_email = p.approved_by
        AND a.subject_kind = 'learned-recognition' AND a.subject_id = p.id AND a.action = 'learned-recognition.approve')
      AND fund.id = COALESCE(?, fund.id)
      AND l.removed_at IS NULL AND l.excluded_at IS NULL AND l.posted_date <= ?
      AND NOT EXISTS (SELECT 1 FROM pt_match_bank_lines x WHERE x.match_id = m.id AND x.active = 1 AND x.bank_line_id <> l.id)
      AND NOT EXISTS (SELECT 1 FROM pt_match_postings x WHERE x.match_id = m.id AND x.active = 1 AND x.journal_line_id <> bank.id)
      AND NOT EXISTS (SELECT 1 FROM pt_journal_lines x WHERE x.entry_id = j.id AND x.id NOT IN (fund.id, bank.id))
      AND NOT EXISTS (SELECT 1 FROM pt_recognition_schedules s WHERE s.source_line_id = fund.id)
      AND NOT EXISTS (SELECT 1 FROM pt_learned_applications x WHERE x.proposal_id = p.id AND x.source_journal_id = j.id)
      AND (fund.contact_id IS NULL OR bank.contact_id IS NULL OR fund.contact_id = bank.contact_id)
      AND p.vendor_id = (
        SELECT CASE WHEN COUNT(*) = 1 THEN MIN(v.id) END FROM pt_contacts v
        WHERE v.kind = 'vendor' AND v.active = 1
          AND (v.id = COALESCE(fund.contact_id, bank.contact_id)
            OR (COALESCE(fund.contact_id, bank.contact_id) IS NULL AND (
              lower(trim(v.name)) IN (lower(trim(l.payee)), lower(trim(l.description)))
              OR EXISTS (SELECT 1 FROM pt_vendor_aliases a WHERE a.vendor_id = v.id
                AND lower(trim(a.alias)) IN (lower(trim(l.payee)), lower(trim(l.description)))
                AND trim(a.alias) <> '')
            )))
      )
  )
`

export async function prepareDueLearnedRecognition(db: D1Database, today: string) {
  const payments = await all(db, eligiblePayments + 'SELECT * FROM eligible WHERE matching_scopes = 1 ORDER BY entry_date, source_line_id', today, null, today)
  for (const p of payments) {
    const live = standingAuthority(p.approved_by, 'journal', [p.bank_account_id], [p.balance_account_id, p.recognition_account_id], p.funded_cents)
    if (!await one(db, `SELECT 1 WHERE ${live.sql}`, ...live.params)) continue
    // Recompute scope, vendor identity and unallocated funding inside the same
    // batch as draft creation so revocation and concurrent preparation are safe.
    const eligible = guard(`EXISTS (${eligiblePayments}
      SELECT 1 FROM eligible WHERE matching_scopes = 1 AND id = ? AND revision = ? AND match_id = ?)`,
      today, p.source_line_id, today, p.id, p.revision, p.match_id)
    try {
      await writeRecognition(db, learnedScheduler, learnedPrepaid(p, p, p.entry_date),
        () => [eligible, standingFence(live)], schedule => recordApplication(learnedScheduler, p, schedule))
    } catch (error) {
      // An ineligible source or a lost claim must leave other payments runnable.
      if (!(error instanceof Fault && [400, 409].includes(error.status))) throw error
    }
  }
}
