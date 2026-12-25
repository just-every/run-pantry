// The PDF a customer gets, as a file somebody can attach to a mail of their own:
// an issued invoice or credit, a sales receipt, or an estimate that was sent.
// Reading one changes nothing: it does not count as sent, viewed or delivered.
import { Fault, longDay, sha256, type Data } from './core'
import { creditedMoney, customerMoney, showsWrongCurrency } from './currency/own-invoice'
import { one } from './db'
import { acceptedEstimatePdf, estimatePreview } from './estimates/documents'
import { currentCopy, issuedDocument, pdfName, statesOpen } from './invoice-documents'
import { invoicePdf } from './invoice-pdf'
import { invoice } from './invoices'
import { salesReceiptFile } from './sales-receipts'
import { toolInvoices } from './sales-ledger/links'

export type FileKind = 'invoice' | 'credit' | 'sales-receipt' | 'estimate'
/** `left-to-pay` is the copy the customer page offers once something was paid or credited. */
export type Shows = 'as-issued' | 'left-to-pay'
export type FileRef = { kind: FileKind; id: string; shows: Shows }
export type IssuedFile = FileRef & { number: string; customer: string | null; date: string; fileName: string; bytes: Uint8Array<ArrayBuffer>; sha256: string
  /** The version that was not chosen, when there are two. */
  also?: Shows; notes: string[] }

/** Why there is no file, and what to do instead. */
export class NoFile extends Fault {
  constructor(message: string, public next: string, status = 409) { super(status, message) }
}
const refuse = (when: unknown, message: string, next: string) => { if (when) throw new NoFile(message, next) }

const RECEIPT = /^SR-0*([1-9]\d*)$/i

/** The invoice, credit or sales receipt with this ID or number. An ID wins over a number, and an invoice over a receipt. */
export async function findBill(db: D1Database, key: string): Promise<{ kind: FileKind; id: string } | null> {
  const bill = await one<{ kind: 'invoice' | 'credit'; id: string }>(db, 'SELECT kind, id FROM pt_invoices WHERE id = ?1 OR number = ?1 ORDER BY id <> ?1 LIMIT 1', key)
  if (bill) return bill
  const receipt = await one<{ id: string }>(db, 'SELECT id FROM pt_sales_receipts WHERE id = ?1 OR number = ?2 ORDER BY id <> ?1 LIMIT 1', key, Number(RECEIPT.exec(key)?.[1] ?? -1))
  return receipt && { kind: 'sales-receipt', id: receipt.id }
}

export const findEstimate = async (db: D1Database, key: string): Promise<{ kind: FileKind; id: string } | null> => {
  const row = await one<{ id: string }>(db, 'SELECT id FROM pt_estimates WHERE id = ?1 OR number = ?1 ORDER BY id <> ?1 LIMIT 1', key)
  return row && { kind: 'estimate', id: row.id }
}

async function billFile(db: D1Database, { id, kind, shows }: FileRef, day?: string): Promise<IssuedFile> {
  const inv = await invoice(db, id), what = kind === 'credit' ? 'credit' : 'invoice'
  refuse(inv.void_date || inv.status === 'void', `This ${what} is void.`, 'Do not send it. Send the one that replaced it, if there is one.')
  refuse(inv.status !== 'issued', `This ${what} is a draft, so it has no PDF for the customer yet.`, 'A person approves and issues a draft in Sales & bills. Read the file after that.')
  refuse(inv.write_off, 'This credit writes off money the customer did not pay. It is a record for the books, not a document for the customer.', 'Do not send it.')
  refuse(await showsWrongCurrency(db, id), 'Pantry’s copy of this document shows the book currency, and the sale was agreed in another one.', 'Do not send it. Ask the owner for the one in its own currency.')
  const issued = await issuedDocument(db, id)
  const copy = await currentCopy(db, inv, issued, day), chosen = shows === 'left-to-pay' ? copy : null
  const imported = issued.basis === 'import', notes: string[] = []
  if (imported) notes.push('It came in with a move from earlier records. This PDF is a summary, not the invoice the customer first got.')
  if ((await toolInvoices(db, [id])).size) notes.push('A billing tool made this invoice and sends its own PDF. Ask the owner before you send this one as well.')
  if (what === 'invoice' && !chosen) {
    const money = await customerMoney(db, inv, issued.document)
    if (money.open === null) notes.push('Something was settled on it, and what is left in its own currency is not known. The PDF asks for the amount as issued.')
    else if (money.open <= 0 && !statesOpen(issued.document, money.text(0))) notes.push(`${await creditedMoney(db, inv, money.foreign) ? 'It is settled, at least in part by a credit' : 'It is paid'}. The PDF still asks for the amount as issued, so say in the mail that nothing is left to pay.`)
    else if (copy) notes.push('Something was paid or credited since. This PDF still asks for the amount as issued.')
  }
  const bytes = new Uint8Array(chosen ? invoicePdf(chosen) : issued.pdf)
  return { kind, id, shows: chosen ? 'left-to-pay' : 'as-issued', number: inv.number, customer: inv.customer_name, date: inv.issue_date, fileName: pdfName(inv.number, !!chosen), bytes,
    sha256: chosen ? await sha256(bytes) : issued.sha256, ...(copy && (chosen ? !imported : true) ? { also: chosen ? 'as-issued' : 'left-to-pay' } : {}), notes }
}

async function receiptFile(db: D1Database, bucket: R2Bucket | undefined, { id }: FileRef): Promise<IssuedFile> {
  const { receipt, number, bytes } = await salesReceiptFile(db, bucket, id)
  refuse(receipt.reversed_by_id, 'This sale was reversed.', 'Do not send its receipt. If the sale took place, ask the owner to record it again.')
  return { kind: 'sales-receipt', id, shows: 'as-issued', number, customer: receipt.customer_name, date: receipt.sale_date, fileName: `${number}.pdf`, bytes, sha256: await sha256(bytes), notes: [] }
}

async function estimateFile(db: D1Database, { id }: FileRef): Promise<IssuedFile> {
  const row = (await one<Data>(db, 'SELECT e.number, e.status, e.issue_date, e.accepted_at, c.name AS customer FROM pt_estimates e JOIN pt_contacts c ON c.id = e.customer_id WHERE e.id = ?', id))!
  refuse(row.status === 'draft', 'This estimate is a draft, so it has no PDF for the customer yet.', 'A person sends an estimate in Pantry. Read the file after that.')
  const accepted = row.status === 'accepted', bytes = new Uint8Array(accepted ? await acceptedEstimatePdf(db, id) : (await estimatePreview(db, id)).pdf)
  return { kind: 'estimate', id, shows: 'as-issued', number: row.number, customer: row.customer, date: row.issue_date, fileName: pdfName(row.number, false), bytes, sha256: await sha256(bytes),
    notes: accepted ? [`The customer accepted it on ${longDay(String(row.accepted_at).slice(0, 10))}. This is the accepted PDF.`] : [] }
}

/** `day` holds a copy to the day it was first made, so that its bytes stay the same past midnight. */
export const issuedFile = (db: D1Database, bucket: R2Bucket | undefined, ref: FileRef, day?: string): Promise<IssuedFile> =>
  ref.kind === 'sales-receipt' ? receiptFile(db, bucket, ref) : ref.kind === 'estimate' ? estimateFile(db, ref) : billFile(db, ref, day)
