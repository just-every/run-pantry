import type { InvoiceLogo } from './invoice-logo'
// The invoice as a PDF: the same facts the customer page shows, set in the
// standard Helvetica fonts so the file needs no embedded font. Text outside
// Windows-1252 is replaced; long invoices continue onto further pages.
export type InvoiceDocument = {
  templateId?: string
  templateName?: string
  layout?: 'classic' | 'banner'
  accentColor?: string
  textColor?: string
  logo?: InvoiceLogo | null
  /** The currency of every amount here, when it is not the book currency. */
  currency?: string
  business: string
  title: string
  facts: [string, string][]
  /** `price` is one unit, and `rate` the line's VAT or GST. A document saved before 0.3.35 has neither and stays as it was. */
  lines: { description: string; quantity: string; amount: string; price?: string; rate?: string }[]
  /** What the rates are of: VAT or GST. */
  rateName?: string
  totals: [string, string][]
  notes: string[]
}

// Windows-1252 bytes for the punctuation an invoice uses outside Latin-1.
const CP1252: Record<string, number> = { '€': 0x80, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '…': 0x85, '−': 0x2d }

function encode(text: string): number[] {
  const out: number[] = []
  for (const ch of text) {
    const code = ch.codePointAt(0)!
    out.push(CP1252[ch] ?? (code >= 0x20 && code <= 0xff && (code < 0x7f || code >= 0xa0) ? code : 0x3f))
  }
  return out
}

/** A PDF string literal: (…) with its delimiters escaped. */
function literal(text: string) {
  return '(' + encode(text).map(b => b === 0x28 || b === 0x29 || b === 0x5c ? '\\' + String.fromCharCode(b) : b < 0x80 ? String.fromCharCode(b) : '\\' + b.toString(8).padStart(3, '0')).join('') + ')'
}

// Advance widths (per 1000 em) of the characters amounts use; Helvetica and
// Helvetica-Bold agree on these. Right-aligned text is otherwise approximate.
const FIGURE: Record<string, number> = { '0': 556, '1': 556, '2': 556, '3': 556, '4': 556, '5': 556, '6': 556, '7': 556, '8': 556, '9': 556, '$': 556, ',': 278, '.': 278, '-': 333, ' ': 278 }
const figureWidth = (text: string, size: number, widths = FIGURE) => [...text].reduce((w, ch) => w + (widths[ch] ?? 600), 0) * size / 1000
// A rate can be a word, "Exempt" or "Reverse charge", which has to clear the price beside it.
const RATE = { ...FIGURE, '%': 889, E: 667, R: 722, a: 556, c: 500, e: 556, g: 556, h: 556, m: 833, p: 556, r: 333, s: 500, t: 278, v: 500, x: 500 }

// An IBAN, and a number written in groups (an account, a sort code, a phone), is read and copied as one piece.
const GROUPED = /\b[A-Z]{2}\d{2}(?: [A-Z0-9]{4}){2,7}(?: (?=[A-Z]*\d)[A-Z0-9]{1,3})?\b|\b\d{2,6}(?: \d{2,6})+\b/g
const HELD = '\u00a0'

/** The lines as they were typed, each wrapped at roughly `max` characters on word boundaries. */
function wrap(text: string, max: number): string[] {
  return text.trim().split(/\r?\n/).flatMap(typed => {
    const words = typed.replace(GROUPED, number => number.replaceAll(' ', HELD)).split(/[^\S\u00a0]+/).filter(Boolean), lines: string[] = []
    let line = ''
    for (const w of words) {
      if (line && (line + ' ' + w).length > max) { lines.push(line); line = '' }
      line = line ? line + ' ' + w : w.slice(0, max * 2)
    }
    if (line) lines.push(line)
    return lines.length ? lines.map(l => l.replaceAll(HELD, ' ')) : ['']
  })
}

export function invoicePdf(doc: InvoiceDocument): Uint8Array<ArrayBuffer> {
  const W = 612, H = 792, M = 54, pages: string[][] = [[]]
  let y = H - M
  const page = () => pages[pages.length - 1]
  const rgb = (hex: string) => [1, 3, 5].map(p => (parseInt(hex.slice(p, p + 2), 16) / 255).toFixed(3)).join(' ')
  const ink = rgb(doc.textColor ?? '#202234'), accent = rgb(doc.accentColor ?? '#433b65')
  let textColor = ink
  const text = (x: number, size: number, value: string, bold = false) => page().push(`${textColor} rg BT /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td ${literal(value)} Tj ET`)
  const right = (xr: number, size: number, value: string, bold = false) => text(xr - figureWidth(value, size), size, value, bold)
  const rule = () => page().push(`${accent} RG 0.75 w ${M} ${y.toFixed(2)} m ${W - M} ${y.toFixed(2)} l S`)
  const room = (needed: number) => { if (y - needed < M) { pages.push([]); y = H - M } }

  if (doc.layout === 'banner') {
    page().push(`${accent} rg 0 ${H - 125} ${W} 125 re f`)
    textColor = '1 1 1'
  } else textColor = accent
  for (const row of wrap(doc.business, 44)) { text(M, 12, row, true); y -= 16 }
  if (doc.logo) {
    const w = Math.min(100, 55 * doc.logo.width / doc.logo.height), h = w * doc.logo.height / doc.logo.width
    page().push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${(W - M - w).toFixed(2)} ${(H - M - h + 10).toFixed(2)} cm /Logo Do Q`)
  }
  y -= 10
  text(M, 22, doc.title, true); y -= doc.layout === 'banner' ? 55 : 30
  textColor = ink
  for (const [k, v] of doc.facts) {
    const rows = wrap(String(v), 65)
    room(rows.length * 14 + 8)
    text(M, 10, k, true)
    for (const row of rows) { text(M + 115, 10, row); y -= 14 }
    y -= 4
  }
  y -= 16
  const priced = doc.lines.some(l => l.price), rated = !!doc.rateName, atPrice = W - M - (rated ? 175 : 100), atQuantity = priced ? atPrice - 90 : W - M - 110
  text(M, 9, 'Description', true); right(atQuantity, 9, 'Quantity', true)
  if (priced) right(atPrice, 9, 'Unit price', true)
  if (rated) right(W - M - 95, 9, doc.rateName!, true)
  right(W - M, 9, 'Amount', true); y -= 6; rule(); y -= 16
  for (const l of doc.lines) {
    const rows = wrap(l.description, rated ? 36 : priced ? 50 : 62)
    room(rows.length * 13 + 6)
    rows.forEach((r, i) => { text(M, 10, r); if (i === 0) { right(atQuantity, 10, l.quantity); if (l.price) right(atPrice, 10, l.price); if (l.rate) text(W - M - 95 - figureWidth(l.rate, 10, RATE), 10, l.rate); right(W - M, 10, l.amount) } y -= 13 })
    y -= 4
  }
  room(24 + doc.totals.length * 16); y += 6; rule(); y -= 18
  for (const [k, v] of doc.totals) { const last = k === 'Amount due' || k === 'Amount credited'; text(W - M - 230, 10, k, last); right(W - M, 10, v, last); y -= 16 }
  y -= 12
  for (const n of doc.notes) for (const r of wrap(n, 95)) { room(13); text(M, 9, r); y -= 13 }

  // Objects: 1 catalog, 2 pages, 3 Helvetica, 4 Helvetica-Bold, then page + content pairs.
  const objects: string[] = []
  const font = (name: string) => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`
  const pageBase = doc.logo ? 6 : 5
  const kids = pages.map((_, i) => `${pageBase + i * 2} 0 R`).join(' ')
  objects.push('<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`, font('Helvetica'), font('Helvetica-Bold'))
  if (doc.logo) {
    const bytes = atob(doc.logo.base64)
    objects.push(`<< /Type /XObject /Subtype /Image /Width ${doc.logo.width} /Height ${doc.logo.height} /ColorSpace /${doc.logo.components === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n${bytes}\nendstream`)
  }
  for (const [i, ops] of pages.entries()) {
    const stream = ops.join('\n')
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> ${doc.logo ? '/XObject << /Logo 5 0 R >>' : ''} >> /Contents ${pageBase + 1 + i * 2} 0 R >>`)
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
  }
  let body = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'
  const offsets: number[] = []
  for (const [i, o] of objects.entries()) { offsets.push(body.length); body += `${i + 1} 0 obj\n${o}\nendobj\n` }
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  // Every character above is one byte (literals escape non-ASCII as octal).
  return Uint8Array.from(body, ch => ch.charCodeAt(0))
}
