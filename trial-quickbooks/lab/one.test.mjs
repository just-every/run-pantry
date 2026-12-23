// REPO=/root/mend ONE=tests/api/move-in-guards.mjs#moveInExports node --test one.test.mjs     runs single journeys of the repository
import test from 'node:test'
const root = process.env.REPO ?? '/root/mend'; process.chdir(root)
for (const one of process.env.ONE.split(' ')) { const [file, name] = one.split('#'); test(one, async t => { await (await import(`${root}/${file}`))[name](t, process.env.ARG) }) }
