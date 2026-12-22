import { createMailSender } from './modules/mail/index.mjs'

// Mail off (MAIL_PROVIDER=none, set only by rer's mail-off deploy): nothing is ever sent. Every send is refused at
// once with code mail_off, so each flow records why nothing was delivered. The owner signs in with `rer signin`.
const mailOffSender = { send: async () => ({ status: 'rejected', provider: 'none', providerMessageId: null, code: 'mail_off' }) }
export const mailOff = env => env.MAIL_PROVIDER === 'none'

// The shared sender answers every refusal with one general code. The relay's 4xx body says which refusal it was, and
// its 429 whose limit, so keep those names. The rest of an error body never leaves this function.
// The answers are in https://app.runeditrun.com/agents/mail-relay.md.
const named = value => typeof value === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(value) ? value : undefined
async function relay(config, message) {
 let refusal
 const result = await createMailSender(config, { fetch: async (...request) => {
  const response = await fetch(...request)
  if (response.status >= 400 && response.status < 500) {
   const body = await response.clone().json().catch(() => null)
   refusal = { code: named(body?.code), reason: named(body?.reason), limit: named(body?.limit) }
  }
  return response
 } }).send(message)
 if (result.status === 'rate_limited') return { ...result, reason: refusal?.limit ?? 'company' }
 return refusal?.code && result.status === 'rejected' ? { ...result, code: refusal.code, ...(refusal.reason ? { reason: refusal.reason } : {}) } : result
}

// Demo and local development suppress mail; operator-auth reports the link as
// sent. Construct the provider only on a send: setup never needs mail credentials.
export function operatorMail(env) {
 if (mailOff(env)) return mailOffSender
 if (env.RER_DEMO === '1' || (env.MAIL_PROVIDER === 'development' && env.AUTH_LOCAL === 'true')) return createMailSender({ provider: 'development', mode: 'development' })
 if (!env.MAIL_PROVIDER || env.MAIL_PROVIDER === 'development') return undefined
 if (env.MAIL_PROVIDER === 'rer') return { send: message => relay({ provider: 'rer', mode: 'production', apiKey: env.MAIL_API_KEY, relayUrl: env.MAIL_RELAY_URL }, message) }
 return { send: message => createMailSender({ provider: env.MAIL_PROVIDER, mode: 'production', apiKey: env.MAIL_API_KEY, ...(env.MAIL_PROVIDER === 'cloudflare' ? { accountId: env.MAIL_ACCOUNT_ID } : {}) }).send(message) }
}
