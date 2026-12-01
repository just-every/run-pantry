import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { capturePhoto } from '../capture-fixtures.mjs'
import { selectablePdf } from '../app/capture-fixtures.mjs'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
export async function captureForRestore(context, origin) {
  const original = await readFile(new URL('../../fixtures/capture/synthetic-pantry-2.png', import.meta.url))
  const headers = { origin }, regions = [{x:0,y:0,width:.5,height:1},{x:.5,y:0,width:.5,height:1}]
  const created = await context.request.post(origin+'/api/pantry/receipts/captures', { headers, multipart: {
    file:{name:'synthetic-pantry-30.png',mimeType:'image/png',buffer:original},source:'camera',regions:JSON.stringify(regions),
  } })
  assert.equal(created.status(),200,await created.text());const capture=await created.json()
  const files=[{id:capture.originalDocumentId,bytes:original}],ids=[]
  for (let index=0;index<2;index++) {
    const bytes=capturePhoto(31+index)
    const result=await context.request.post(`${origin}/api/pantry/receipts/captures/${capture.id}/parts/${index}`,{headers,multipart:{captureRevision:capture.revision,file:{name:`synthetic-pantry-${31+index}.jpg`,mimeType:'image/jpeg',buffer:bytes}}})
    assert.equal(result.status(),200,await result.text());ids.push((await result.json()).id)
    const receipt=(await (await context.request.get(origin+'/api/pantry/receipts')).json()).review.find(r=>r.id===ids[index])
    files.push({id:receipt.document_id,bytes})
  }
  const pdf = selectablePdf([[[30, 350, 'Vendor: Archive Stationery'], [30, 320, 'Date: 2026-09-18'], [30, 280, 'Total $18.75']],
    [[30, 280, 'Grand Total $27.50']]])
  const saved = await context.request.post(origin+'/api/pantry/receipts/capture', { headers, multipart: {
    file: { name: 'archive-receipt.pdf', mimeType: 'application/pdf', buffer: pdf }, source: 'upload',
  } })
  assert.equal(saved.status(), 200)
  const { id: pdfId } = await saved.json()
  const reading = (await (await context.request.get(origin+'/api/pantry/receipts')).json()).review.find(r => r.id === pdfId)
  assert.equal(reading.read_vendor, 'Archive Stationery')
  assert.deepEqual(reading.pdfEvidence.confirm, ['total'])
  files.push({ id: reading.document_id, bytes: pdf })
  return {capture,files,ids,pdfId,reading}
}
export async function assertCaptureRestored(context,origin,{capture,files,ids,pdfId,reading}) {
  const { review } = await (await context.request.get(origin+'/api/pantry/receipts')).json()
  const receipts = review.filter(r=>r.capture?.id===capture.id).sort((a,b)=>a.capture.index-b.capture.index)
  assert.deepEqual(receipts.map(r=>r.id),ids)
  for(const receipt of receipts) {
    assert.equal(receipt.capture.originalDocumentId,capture.originalDocumentId)
    assert.equal(receipt.capture.originalSha256,sha(files[0].bytes))
  }
  for(const file of files) {
    const response=await context.request.get(origin+'/api/pantry/documents/'+file.id)
    assert.equal(response.status(),200);assert.deepEqual(await response.body(),file.bytes)
  }
  const restored = review.find(r => r.id === pdfId)
  for (const key of ['read_match_fields', 'read_vendor', 'read_date', 'read_total_cents', 'read_currency', 'pdfEvidence']) {
    assert.deepEqual(restored[key], reading[key], `restored PDF receipt preserves ${key}`)
  }
  const repeated=await context.request.post(`${origin}/api/pantry/receipts/captures/${capture.id}/parts/0`,{headers:{origin},multipart:{captureRevision:capture.revision,file:{name:'synthetic-pantry-31.jpg',mimeType:'image/jpeg',buffer:files[1].bytes}}})
  assert.equal(repeated.status(),200);assert.equal((await repeated.json()).id,ids[0],'restored provenance keeps part retries idempotent')
}
