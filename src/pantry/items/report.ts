import { inDimension, type DimensionScope } from '../dimensions/scope'
// Sales by item (ITEM-001, REPORT-004): income grouped by the item each
// invoice or credit line was sold as, on the accrual or cash basis. Income that
// carries no item (lines typed without one, direct postings) stays visible as
// one row, so the total ties to the profit and loss income for the same range.
import { all } from '../db'
import { cashLines, sameOnCash, type Basis } from '../basis'
import type { Data } from '../core'

/** The item an income line was sold as; the report and its drill-through share it. */
export async function itemGrouping(db: D1Database) {
  const items = new Map((await all(db, 'SELECT id, name, sku, active FROM pt_items')).map(i => [i.id, i]))
  // An issued document posts its receivable on line 1 and its Nth sale line on journal line N + 1; a reversal keeps that order.
  const sold = new Map((await all(db, `SELECT i.journal_id, l.line_no, l.account_id, l.item_id FROM pt_invoice_lines l JOIN pt_invoices i ON i.id = l.invoice_id
    WHERE i.journal_id IS NOT NULL AND l.item_id IS NOT NULL`)).map(r => [`${r.journal_id}:${r.line_no + 1}`, r]))
  // Receipts post the clearing debit first, then each line's nonzero income
  // and tax credits in order. Use the same numbering for their reversals.
  const receipts = await all(db, `WITH posting_order AS (
    SELECT r.journal_id, l.item_id, l.amount_cents, 2 + COALESCE(SUM((l.amount_cents > 0) + (l.tax_cents > 0))
      OVER (PARTITION BY r.id ORDER BY l.line_no ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS posting_no
    FROM pt_sales_receipts r JOIN pt_sales_receipt_lines l ON l.receipt_id = r.id
  )
  SELECT p.*, j.account_id FROM posting_order p JOIN pt_journal_lines j ON j.entry_id = p.journal_id AND j.line_no = p.posting_no
  WHERE p.amount_cents > 0`)
  for (const receipt of receipts) sold.set(`${receipt.journal_id}:${receipt.posting_no}`, receipt)
  const corrections=new Map((await all(db,'SELECT r.correcting_entry_id,l.entry_id,l.line_no FROM pt_reclassifications r JOIN pt_journal_lines l ON l.id=r.document_line_id WHERE r.document_line_id IS NOT NULL')).map(r=>[r.correcting_entry_id,r]))
  return {
    of: (line: Data) => {
      const root=corrections.get(line.reverses_id??line.entry_id)
      const posted = sold.get(root?`${root.entry_id}:${root.line_no}`:`${line.reverses_id ?? line.entry_id}:${line.line_no}`)
      const itemId: string | null = String(line.id).startsWith('cash-') ? line.item_id ?? null : posted && posted.account_id === line.account_id ? posted.item_id : null
      return itemId && items.has(itemId) ? itemId : 'unassigned'
    },
    item: (id: string) => items.get(id) ?? null,
  }
}

export async function salesByItem(db: D1Database, from: string, to: string, basis: Basis, dimension?: DimensionScope) {
  const grouping = await itemGrouping(db)
  const groups = new Map<string, { id: string; name: string; sku: string | null; amount: number }>()
  const lines:Data[]=await all(db,`SELECT l.id,l.account_id,l.line_no,l.entry_id,l.debit_cents,l.credit_cents,e.reverses_id
    FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id=l.entry_id JOIN pt_accounts a ON a.id=l.account_id
    WHERE e.status='posted' AND e.entry_date BETWEEN ? AND ? AND a.type='income' ${basis==='cash'?`AND ${sameOnCash()}`:''} ${dimension?`AND l.${dimension.kind}_name=?`:''}`,from,to,...(dimension?[dimension.value]:[]))
  if(basis==='cash') {
    const income=new Set((await all(db,"SELECT id FROM pt_accounts WHERE type='income'")).map(a=>a.id))
    for(const [i,line] of (await cashLines(db,from,to)).entries())if(income.has(line.accountId)&&inDimension(line,dimension))
      lines.push({id:`cash-${i}`,account_id:line.accountId,item_id:line.itemId??null,debit_cents:Math.max(line.net,0),credit_cents:Math.max(-line.net,0)})
  }
  for (const line of lines) {
    const id = grouping.of(line), it = grouping.item(id)
    const group = groups.get(id) ?? { id, name: it ? it.name : 'No item (other income)', sku: it?.sku ?? null, amount: 0 }
    group.amount += line.credit_cents - line.debit_cents
    groups.set(id, group)
  }
  const rows = [...groups.values()].filter(r => r.amount !== 0).sort((a, b) => a.id === 'unassigned' ? 1 : b.id === 'unassigned' ? -1 : a.name.localeCompare(b.name))
  return { basis, from, to, ...(dimension ? { dimension } : {}), rows, total: rows.reduce((sum, r) => sum + r.amount, 0) }
}
