import type { PDFPageProxy, PageViewport } from 'unpdf/pdfjs'
import { date as realDate } from '../core'
import { amountCents } from './reader'

export type PdfField = 'vendor' | 'date' | 'total'
export type PdfRegion = { field: PdfField; page: number; text: string; left: number; top: number; width: number; height: number }
export type PdfEvidence = { regions: PdfRegion[]; confirm: (PdfField | 'currency')[] }

type Box = Omit<PdfRegion, 'field' | 'text'>
type Line = { text: string; page: number; boxFor: (value: string) => Box | null }
type Candidate<T> = { value: T; text: string; box: Box }
type TextItem = Extract<Awaited<ReturnType<PDFPageProxy['getTextContent']>>['items'][number], { str: string }>

const MAX_PAGES = 20
const MAX_TEXT_ITEMS = 12_000
const DATE = /^(?:(?:invoice|purchase|receipt|transaction|order) date\s*:?\s*|date\s*:?\s*)?(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{4})(?=$|\s+(?:at\s+)?\d{1,2}:)/i
const TOTAL = /^(?:grand total|(?:invoice |order )?total(?: amount| due| paid| charged)?|amount (?:due|paid|charged)|balance due)\b\s*:?\s*(.+)$/i
const AMOUNT = /^([A-Z]{3})?\s*((?:AU?|CA?|HK|NZ|SG?|US)?\$|[€£])?\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?\s*([A-Z]{3})?$/
const SYMBOL_CURRENCY: Record<string, string> = {
  'A$': 'AUD', 'AU$': 'AUD', 'C$': 'CAD', 'CA$': 'CAD', 'HK$': 'HKD',
  'NZ$': 'NZD', 'S$': 'SGD', 'SG$': 'SGD', 'US$': 'USD', '€': 'EUR', '£': 'GBP',
}
const VENDOR = /^(?:vendor|merchant|sold by|supplier|from)\s*:\s*(.+)$/i
const DOCUMENT_TITLE = /^(?:(?:tax |sales |payment )?receipt|(?:tax )?invoice|order confirmation)\s*[:#]?$/i
const HEADING = /^[\p{L}][\p{L}\p{N} &'’.,-]{1,79}$/u
const bound = (n: number) => Math.max(0, Math.min(1, n))

function validDate(raw: string) {
  try { return realDate(raw) } catch { return undefined }
}

function readDate(raw: string, usProfile: boolean) {
  const numeric = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(raw)
  if (!numeric) return validDate(raw)
  const [, first, second, year] = numeric
  const monthFirst = validDate(`${year}-${first.padStart(2, '0')}-${second.padStart(2, '0')}`)
  const dayFirst = validDate(`${year}-${second.padStart(2, '0')}-${first.padStart(2, '0')}`)
  if (!usProfile && monthFirst && dayFirst && monthFirst !== dayFirst) return null
  return monthFirst ?? dayFirst
}

function lineCandidates(lines: Line[], usProfile: boolean) {
  const vendors: Candidate<string>[] = [], dates: Candidate<string | null>[] = []
  const totals: (Candidate<number> & { currency: string | null; ambiguousDollar: boolean })[] = []
  for (const { text, boxFor } of lines) {
    const vendor = VENDOR.exec(text)?.[1]?.trim()
    if (vendor && vendor.length <= 200 && /\p{L}/u.test(vendor)) {
      const box = boxFor(vendor)
      if (box) vendors.push({ value: vendor, text: vendor, box })
    }
    const printedDate = DATE.exec(text)?.[1]
    const day = printedDate ? readDate(printedDate, usProfile) : undefined
    if (printedDate && day !== undefined) {
      const box = boxFor(printedDate)
      if (box) dates.push({ value: day, text: printedDate, box })
    }
    const printedAmount = TOTAL.exec(text)?.[1]?.trim()
    const parts = printedAmount && AMOUNT.exec(printedAmount)
    if (!parts || !printedAmount) continue
    const [, leading, symbol, whole, fraction, trailing] = parts
    const amount = amountCents(whole + (fraction ?? ''), true)
    const currency = leading ?? trailing ?? SYMBOL_CURRENCY[symbol] ?? (usProfile && symbol === '$' ? 'USD' : null)
    const box = boxFor(printedAmount)
    if (box && amount !== null && (!leading || !trailing || leading === trailing)) {
      totals.push({ value: amount, text: printedAmount, box, currency, ambiguousDollar: symbol === '$' && !currency })
    }
  }
  return { vendors, dates, totals }
}

function region(runs: TextItem[], page: number, viewport: PageViewport): Box | null {
  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity
  for (const item of runs) {
    const [, , , , x, y] = item.transform
    left = Math.min(left, x)
    right = Math.max(right, x + item.width)
    bottom = Math.min(bottom, y - item.height * .25)
    top = Math.max(top, y + item.height)
  }
  const [x1, y1] = viewport.convertToViewportPoint(left, bottom)
  const [x2, y2] = viewport.convertToViewportPoint(right, top)
  const x = bound(Math.min(x1, x2) / viewport.width), y = bound(Math.min(y1, y2) / viewport.height)
  const width = bound(Math.max(x1, x2) / viewport.width) - x, height = bound(Math.max(y1, y2) / viewport.height) - y
  return width > 0 && height > 0 ? { page, left: x, top: y, width, height } : null
}

/** Group horizontal PDF text runs by their baseline before interpreting labels. */
function pageLines(items: TextItem[], page: number, viewport: PageViewport): Line[] {
  const runs = items.filter(i => i.str.trim() && i.width > 0 && i.height > 0 && Math.abs(i.transform[1]) < .01 && i.transform[0] > 0)
    .sort((a, b) => b.transform[5] - a.transform[5])
  const rows: TextItem[][] = []
  for (const run of runs) {
    const row = rows.at(-1)
    if (row && Math.abs(row[0].transform[5] - run.transform[5]) <= Math.min(row[0].height, run.height) * .2) row.push(run)
    else rows.push([run])
  }
  return rows.map(row => {
    row.sort((a, b) => a.transform[4] - b.transform[4])
    let text = ''
    const spans = row.map(item => {
      if (text) text += ' '
      const start = text.length
      text += item.str.trim().replace(/\s+/g, ' ')
      return { item, start, end: text.length }
    })
    return { text, page, boxFor(value) {
      const start = text.lastIndexOf(value)
      const end = start + value.length
      return region(spans.filter(span => span.end > start && span.start < end).map(span => span.item), page, viewport)
    } }
  })
}

function unique<T>(candidates: Candidate<T>[]) {
  return new Set(candidates.map(c => c.value)).size === 1 ? candidates[0].value : null
}

/** Read only printed text. Guesses and competing values stay in receipt review. */
export async function readPdf(bytes: Uint8Array, usProfile: boolean) {
  if (!new TextDecoder().decode(bytes.subarray(0, 1024)).includes('%PDF-')) return null
  let task: ReturnType<typeof import('unpdf/pdfjs')['getDocument']> | undefined
  try {
    const { getDocument } = await import('unpdf/pdfjs')
    // PDF.js may take ownership of its input buffer. The upload still owns the original.
    task = getDocument({ data: bytes.slice(), verbosity: 0, useWasm: false })
    const pdf = await task.promise
    if (pdf.numPages > MAX_PAGES) return null
    const lines: Line[] = []
    let items = 0
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number)
      const content = await page.getTextContent()
      items += content.items.length
      if (items > MAX_TEXT_ITEMS) return null
      lines.push(...pageLines(content.items.filter((item): item is TextItem => 'str' in item), number, page.getViewport({ scale: 1 })))
      page.cleanup()
    }
    const { vendors, dates, totals } = lineCandidates(lines, usProfile)
    if (!vendors.length && !dates.length && !totals.length) return null
    // The first printed heading may be a business name, so offer it for review.
    const heading = lines.slice(0, 4).find(line => !DOCUMENT_TITLE.test(line.text))
    const inferredVendor = !vendors.length && heading?.page === 1 && HEADING.test(heading.text) &&
      !/^(?:receipt|invoice|order|transaction|statement|tax invoice|payment|date|total)\b/i.test(heading.text)
    if (inferredVendor) {
      const box = heading.boxFor(heading.text)
      if (box) vendors.push({ value: heading.text, text: heading.text, box })
    }

    const vendor = unique(vendors), date = unique(dates)
    const currencies = new Set(totals.map(t => t.currency).filter(Boolean))
    const amount = unique(totals)
    const confirmCurrency = currencies.size > 1 ||
      (amount === null && currencies.size === 1 && totals.some(t => !t.currency)) ||
      (currencies.size === 0 && totals.some(t => t.ambiguousDollar))
    const currency = confirmCurrency ? null : totals.find(t => t.currency)?.currency ?? null
    const total = confirmCurrency ? null : amount || null
    const evidence: PdfEvidence = { regions: [], confirm: [] }
    for (const [field, candidates, confirm] of [
      ['vendor', vendors, inferredVendor || !vendor], ['date', dates, !date], ['total', totals, !total],
    ] as const) {
      if (!candidates.length) continue
      if (confirm) evidence.confirm.push(field)
      const seen = new Set<string>()
      for (const { box, text } of candidates) {
        if (seen.has(text)) continue
        evidence.regions.push({ field, text, ...box })
        seen.add(text)
        if (seen.size === 8) break
      }
    }
    if (confirmCurrency) evidence.confirm.push('currency')
    return { vendor, date, total, currency, evidence }
  } catch {
    // Password-protected, damaged and unsupported PDFs still enter manual review.
    return null
  } finally {
    await task?.destroy().catch(() => {})
  }
}
