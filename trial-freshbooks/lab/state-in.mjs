// state-in.mjs STATE DATA: puts the lab's state back with a new signing key of the stand-in Business.
import { readFileSync, writeFileSync } from 'node:fs'
import { webcrypto } from 'node:crypto'
const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const state = JSON.parse(readFileSync(process.argv[2]))
writeFileSync(process.argv[3] + '/state.json', JSON.stringify({ ...state, priv: await webcrypto.subtle.exportKey('jwk', pair.privateKey), pub: await webcrypto.subtle.exportKey('jwk', pair.publicKey), cookie: 'none=none' }))
