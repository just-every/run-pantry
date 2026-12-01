import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { runtimeBindings, type Bindings } from '../../auth.server'
import { requireThat, text } from '../core'
import { attachCardholderReceipt, cardholderUploadRequest, isCardholderReceipt, receiptFileLimit } from './cardholders'

export const cardholderUpload = new Hono<{ Bindings: Bindings }>()
cardholderUpload.use('/receipt-request/*', async (c, next) => {
  await next()
  c.header('cache-control', 'no-store')
  c.header('referrer-policy', 'no-referrer')
  c.header('x-content-type-options', 'nosniff')
  c.header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
})

function page(title: string, body: string) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
    <style>body{font:16px system-ui;color:#173530;background:#f8f7f2;margin:0;padding:24px}main{max-width:480px;margin:auto}label,input{display:block;margin:16px 0}button{font:inherit;background:#173f36;color:white;padding:10px 16px;border:0;border-radius:6px}</style>
    <main><h1>${title}</h1>${body}</main></html>`
}

cardholderUpload.get('/receipt-request/:token', async c => {
  await cardholderUploadRequest(c.env, c.req.param('token'))
  return c.html(page('Send your receipt', `<form method="post" enctype="multipart/form-data">
    <label for="receipt">Choose a photo or PDF up to 1.5 MB</label>
    <input id="receipt" name="receipt" type="file" accept="${['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/gif'].join(',')}" required>
    <button type="submit">Send receipt</button></form>`))
})

cardholderUpload.post('/receipt-request/:token',
  bodyLimit({ maxSize: receiptFileLimit + 16_000, onError: c => c.text('Receipt upload is too large', 413) }),
  async c => {
    requireThat(c.req.header('origin') === runtimeBindings(c.env).AUTH_ORIGIN, 'Invalid origin', 403)
    const { qn, card } = await cardholderUploadRequest(c.env, c.req.param('token'))
    const form = await c.req.formData().catch(() => null), file = form?.get('receipt')
    requireThat(file instanceof File, 'Choose a receipt file')
    requireThat(file.size > 0 && file.size <= receiptFileLimit, 'Choose a file up to 1.5 MB', 413)
    const bytes = new Uint8Array(await file.arrayBuffer())
    requireThat(isCardholderReceipt(bytes, file.type), 'Upload a valid photo or PDF')
    await attachCardholderReceipt(c.env.DB, qn, card, {
      name: text(file.name, 'File name', 200), mediaType: file.type, bytes,
    }, 'app')
    return c.html(page('Receipt sent', '<p>Pantry attached your receipt to the charge.</p>'))
  })
