// Erasure fences before and after reset, through the same documented commands.
import test from 'node:test'
import { runJourneys } from '../related-journeys.mjs'
import { businessAuthorityRestore } from './business-authority.mjs'
import { erasureRestore } from './journey.mjs'

// The books round trip and FX already run together in the other job.
// Check fresh owner authority here, after disposing of the erasure installs.
test('ERASURE-001 restored books retain redactions and known erasures fence older archives', t => runJourneys(t, [
  ['Erasure fences before and after reset', erasureRestore],
  ['A different native owner must authorize Business agents afresh after restore', businessAuthorityRestore],
]))
