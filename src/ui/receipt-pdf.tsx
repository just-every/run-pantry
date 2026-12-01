import { useEffect, useId, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'unpdf/pdfjs'
import type { PdfEvidence } from '../pantry/receipts/pdf-reading'

const LABEL = { vendor: 'Vendor', date: 'Date', total: 'Total' }

function HighlightedPages({ href, evidence }: { href: string; evidence: PdfEvidence }) {
  const pages = [...new Set(evidence.regions.map(region => region.page))].sort((a, b) => a - b)
  const [number, setNumber] = useState(pages[0]), [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [shown, setShown] = useState(0), [error, setError] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const pagePicker = useId()

  useEffect(() => {
    const controller = new AbortController()
    let destroy: (() => Promise<void>) | undefined
    async function open() {
      const { getDocument } = await import('unpdf/pdfjs')
      const response = await fetch(href, { signal: controller.signal, cache: 'no-store' })
      if (!response.ok) throw new Error('PDF unavailable')
      const data = new Uint8Array(await response.arrayBuffer())
      if (controller.signal.aborted) return
      const task = getDocument({ data, verbosity: 0, useWasm: false, maxImageSize: 16_000_000 })
      destroy = () => task.destroy()
      const document = await task.promise
      if (!controller.signal.aborted) setPdf(document)
    }
    void open().catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => { controller.abort(); void destroy?.().catch(() => {}) }
  }, [href])

  useEffect(() => {
    const target = canvas.current
    if (!pdf || !target) return
    let cancelled = false, cancel: (() => void) | undefined
    async function draw(document: PDFDocumentProxy, target: HTMLCanvasElement) {
      const page = await document.getPage(number)
      if (cancelled) return
      const size = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: 1000 / Math.max(size.width, size.height) })
      target.width = Math.ceil(viewport.width)
      target.height = Math.ceil(viewport.height)
      const task = page.render({ canvas: target, viewport, annotationMode: 0 })
      cancel = () => task.cancel()
      await task.promise
      if (!cancelled) setShown(number)
    }
    void draw(pdf, target).catch(() => { if (!cancelled) setError(true) })
    return () => { cancelled = true; cancel?.() }
  }, [pdf, number])

  const regions = evidence.regions.filter(region => region.page === number)
  return <>
    {pages.length > 1 && <div className="receipt-pdf-page-picker"><label htmlFor={pagePicker}>Page</label><select id={pagePicker} value={number} onChange={event => { setError(false); setNumber(Number(event.target.value)) }}>
      {pages.map(page => <option key={page} value={page}>{page}</option>)}
    </select></div>}
    {error ? <p className="hint" role="status">The PDF preview is unavailable. Open the original to check the printed values.</p>
      : shown !== number && <p className="hint" role="status">Loading page {number}…</p>}
    <figure className="receipt-pdf-figure" aria-label={`Highlighted PDF page ${number}`}>
      <div className="receipt-pdf-page" hidden={error || shown !== number}>
        <canvas ref={canvas} aria-hidden="true" />
        {shown === number && regions.map((region, i) => <span key={i} aria-hidden="true" data-field={region.field}
          className={`receipt-pdf-highlight${evidence.confirm.includes(region.field) ? ' needs-confirmation' : ''}`}
          style={{ left: `${region.left * 100}%`, top: `${region.top * 100}%`, width: `${region.width * 100}%`, height: `${region.height * 100}%` }} />)}
      </div>
      <figcaption>
        <ul className="receipt-pdf-sources">
          {regions.map((region, i) => <li key={i}><strong>{LABEL[region.field]}</strong> · {region.text}<small className="sub">{evidence.confirm.includes(region.field) ? 'Low confidence · Confirm' : 'High confidence'}</small></li>)}
        </ul>
      </figcaption>
    </figure>
  </>
}

export function ReceiptPdf({ href, evidence }: { href: string; evidence: PdfEvidence }) {
  const [open, setOpen] = useState(false)
  return <details className="receipt-pdf" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>View highlighted PDF</summary>
    {open && <HighlightedPages href={href} evidence={evidence} />}
  </details>
}
