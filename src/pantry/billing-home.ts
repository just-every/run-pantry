import type { Bindings } from '../auth.server'
import { fontHead } from '../base/font-head'
import { admitted, baseOwnerClaim } from '../base/setup-state'
import { themeFrame } from '../base/theme-frame'
import { identity } from '../identity'
import { firstRunContent, publicBillingEmail } from './first-run'

export async function billingHome(request: Request, env: Bindings): Promise<Response | null> {
  if (!firstRunContent || env.RER_DEMO === '1' || new URL(request.url).pathname !== '/' ||
    !['GET', 'HEAD'].includes(request.method) || !admitted(request, env.AUTH_ORIGIN) ||
    !await baseOwnerClaim(env.DB)) return null

  const email = await publicBillingEmail(env.DB)
  const address = email && encodeURIComponent(email).replace('%40', '@')
  const frame = await themeFrame({ href: identity.theme, productName: identity.deployment, accentColor: identity.accentColor })
  const help = email ? `<p>For a copy of an invoice or help with a payment, email <a href="mailto:${address}">${email}</a>.</p>`
    : '<p>For a copy of an invoice or help with a payment, contact the business that sent your invoice.</p>'
  const html = `<!doctype html><html lang="en"${frame.htmlClass}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Billing help</title>${fontHead}${frame.head}</head><body><main>${frame.brand}<h1>Billing help</h1><p>Use the link in your invoice email to view the invoice and see payment options.</p>${help}<a href="/signin">Staff sign in</a></main></body></html>`
  return new Response(request.method === 'HEAD' ? null : html, { headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow',
    'content-security-policy': `default-src 'none'; ${frame.policy}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  } })
}
