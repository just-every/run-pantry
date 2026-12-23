/** Entries of money a payout carried out of a bank account into clearing: the record and the entry that moved it.
 *  The bank saw neither, only the payout, so no statement line is ever one of them. */
export const carriedByPayout = `SELECT i.entry_id FROM pt_stripe_clearing_items i JOIN pt_journal_entries moved ON moved.id = i.fee_entry_id AND moved.reversed_by_id IS NULL WHERE i.account_id LIKE 'payouts:%' AND i.status = 'posted' AND i.entry_id IS NOT NULL
  UNION ALL SELECT i.fee_entry_id FROM pt_stripe_clearing_items i WHERE i.account_id LIKE 'payouts:%' AND i.status = 'posted' AND i.fee_entry_id IS NOT NULL`
