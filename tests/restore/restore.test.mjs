// Backup, fresh restore and start-over through the documented rer commands.
import test from 'node:test'
import { businessAuthorityRestore } from './business-authority.mjs'
import { roundTripRestore } from './journey.mjs'
import { runJourneys } from '../related-journeys.mjs'
import { restoreForeignBillRevaluation } from './currency-archive.mjs'

test('BILL-001/INVOICE-001/AUDIT-001/REPORT-006/ERASURE-001 books and receipts restore, occupied books stay protected, and known erasures fence older archives', t => runJourneys(t, [
  ['Books and receipts restore with occupied-book and erasure protections', roundTripRestore],
  ['A different native owner must authorize Business agents afresh after restore', businessAuthorityRestore],
  ['CURRENCY-001 FX archive preserves every field and both linked journals', restoreForeignBillRevaluation],
]))
