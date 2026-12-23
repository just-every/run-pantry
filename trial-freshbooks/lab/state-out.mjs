// state-out.mjs DATA OUT: the lab's state without its signing key and session. state-in.mjs makes new ones.
import { readFileSync, writeFileSync } from 'node:fs'
const { priv, pub, cookie, ...state } = JSON.parse(readFileSync(process.argv[2] + '/state.json'))
writeFileSync(process.argv[3], JSON.stringify(state) + '\n')
