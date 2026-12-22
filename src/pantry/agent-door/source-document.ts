// The file a bill or journal came from, sent with the record it supports.
import type { Context } from '../context'
import type { Data } from '../core'
import { one, type Sql } from '../db'
import { sourceDocument } from '../contacts'
import { id, schema } from './tools'

export const file = {
  fileName: id, base64: { type: 'string', minLength: 1, maxLength: 2_000_000, description: 'The file, up to about 700 KB' },
  mediaType: { enum: ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'text/plain', 'text/csv'] },
}
export const source = schema(file)
export const sourced = (b: Data) => b.source ? ' · source ' + b.source.fileName : ' · no source document'

type Facts = { vendor: string | null; invoiceNumber: string | null; date: string; total: number }
export async function sourceStatements(c: Context, sent: Data | undefined, kind: 'bill' | 'journal', recordId: string, facts: Facts): Promise<Sql[]> {
  return sent ? sourceDocument(c, { ...sent, name: sent.fileName }, kind, recordId, facts) : []
}

/** Whether the record now holds a source document, or why the close will still ask for one. */
export async function evidence(db: D1Database, kind: 'bill' | 'journal', recordId: string, sent: boolean) {
  if (!sent) return 'missing'
  return await one(db, 'SELECT 1 FROM pt_documents WHERE linked_kind=? AND linked_id=?', kind, recordId) ? 'attached' : 'duplicate'
}
