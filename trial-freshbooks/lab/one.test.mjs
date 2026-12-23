// WANT=regex: run chosen bookkeeping journeys of a tree
import test from 'node:test'
const { bookkeepingJourneys } = await import((process.env.TREE ?? '/root/cure') + '/tests/api/bookkeeping-journeys.mjs')
for (const [name, run] of bookkeepingJourneys.filter(([n]) => new RegExp(process.env.WANT).test(n))) test(name, run)
