import { who } from './access'
import { approvalAuthority } from './access-policy/approvals'
import { bankAuthority } from './access-policy/banks'
import { financialSourceAllowed, narrow } from './access-policy/doors'
import type { Command, Context } from './context'
import { date, Fault, list, longDay, optionalText, quantity, requireThat, scale, sha256, text, uid, type Data } from './core'
import { all, assertOpen, audit, guard, one, q, run } from './db'
import { dimensionTags } from './dimensions'
import { documentFile, documentStatements } from './documents'
import { bytesBase64 } from './invoice-logo'
import { invoicePdf, type InvoiceDocument } from './invoice-pdf'
import { customValues, documentSettings, selectedTemplate } from './invoice-templates'
import { item } from './items/commands'
import { entryStatements, type Line } from './journal'
import { pdfAmountFormatter, reportPdf } from './report-pdf'

const clearingId = 'sales-payments-to-deposit'
const available = `NOT EXISTS (
  SELECT 1 FROM pt_sales_deposit_receipts dr
  JOIN pt_sales_deposits d ON d.id = dr.deposit_id
  JOIN pt_journal_entries dj ON dj.id = d.journal_id
  WHERE dr.receipt_id = r.id AND dj.reversed_by_id IS NULL
)`
const receiptNumber = (number: number) => `SR-${String(number).padStart(5, '0')}`

function salesAccess(c: Context) {
  requireThat(!narrow(c.actor) && financialSourceAllowed(c.actor, 'profit-and-loss'), 'Sales receipts require access to the full books', 403)
}

function receiptInput(b: Data) {
  const day = date(b.date, 'Sale date'), method = text(b.method, 'Payment method')
  requireThat(method === 'cash' || method === 'check', 'Choose cash or check')
  const reference = method === 'check' ? text(b.reference, 'Check number', 80) : optionalText(b.reference, 'Payment reference', 80)
  const customerId = optionalText(b.customerId, 'Customer', 80) || null
  const selected = list<Data>(b.lines, 'Receipt items', 20).map((line, i) => {
    requireThat(line && typeof line === 'object', `Choose an item for line ${i + 1}`)
    return { itemId: text(line.itemId, 'Product or service', 80), qty: quantity(line.quantity) }
  })
  const coding = dimensionTags(b)
  const templateId = optionalText(b.templateId, 'Receipt template', 80)
  const documentValues = b.documentValues
  return { day, method, reference, customerId, selected, coding,
    ...(templateId ? { templateId } : {}), ...(documentValues === undefined ? {} : { documentValues }) }
}

async function prepareReceipt(c: Context, input: ReturnType<typeof receiptInput>) {
  const { day, method, reference, customerId, selected, templateId, documentValues } = input
  await assertOpen(c.db, day)
  const entity = await one(c.db, 'SELECT legal_name, revision, book_currency FROM pt_entity WHERE id = 1')
  requireThat(entity, 'Set up the business before recording a sale')
  const customer = customerId && await one(c.db, "SELECT name, revision, billing_address, invoice_template_id FROM pt_contacts WHERE id = ? AND active = 1 AND kind = 'customer'", customerId)
  requireThat(!customerId || customer, 'Choose an active customer or a walk-in')
  const settings = await documentSettings(c.db)
  const effectiveTemplateId = templateId || (customer && customer.invoice_template_id) || settings.default_template_id
  const template = await selectedTemplate(c.db, customer || {}, effectiveTemplateId)
  const values = customValues(template, documentValues)
  const catalog = await Promise.all(selected.map(async ({ itemId, qty }) => {
    const product = await item(c.db, itemId)
    requireThat(product.active, `${product.name} is inactive`)
    const income = await one(c.db, "SELECT id, revision FROM pt_accounts WHERE id = ? AND active = 1 AND type = 'income'", product.income_account_id)
    requireThat(income, `Choose an active income account for ${product.name}`)
    const code = product.tax_category === 'taxable' ? await one(c.db, `SELECT t.* FROM pt_tax_codes t JOIN pt_accounts a ON a.id = t.account_id
      WHERE t.id = ? AND t.active = 1 AND a.active = 1 AND a.subtype = 'tax'`, product.tax_code) : null
    requireThat(product.tax_category !== 'taxable' || code, `Choose an active sales tax code for ${product.name} in Products & services`)
    const amount = scale(product.rate_cents, qty, 1000)
    requireThat(Number.isSafeInteger(amount), `Amount is too large for ${product.name}`)
    const tax = code ? scale(amount, code.rate_milli_percent, 100000) : 0
    return { product, income, code, qty, amount, tax }
  }))
  const subtotal = catalog.reduce((sum, line) => sum + line.amount, 0)
  const tax = catalog.reduce((sum, line) => sum + line.tax, 0), total = subtotal + tax
  requireThat(Number.isSafeInteger(total) && subtotal > 0, 'Receipt subtotal must be positive and within the supported amount')
  const approval = approvalAuthority(c.actor, 'payment', total, 'post')
  const money = pdfAmountFormatter(entity.book_currency)
  const document: InvoiceDocument = {
    business: entity.legal_name, title: 'Sales receipt preview', templateId: template.id, templateName: template.name,
    layout: template.layout, accentColor: template.accentColor, textColor: template.textColor, logo: template.logo,
    facts: [
      ['Customer', customer ? customer.name : 'Walk-in customer'],
      ['Sale date', longDay(day)], ['Payment method', method === 'cash' ? 'Cash' : 'Check'],
      ...(reference ? [[method === 'check' ? 'Check number' : 'Payment reference', reference] as [string, string]] : []),
      ...(template.address ? [['Business address', template.address] as [string, string]] : []),
      ...(customer && customer.billing_address ? [['Billing address', customer.billing_address] as [string, string]] : []),
      ...template.fields.map((field: Data) => [field.label, values[field.key]] as [string, string]),
    ],
    lines: catalog.map(({ product, code, qty, amount }) => ({
      description: [product.name, product.description, money(product.rate_cents) + ' per unit', code?.name].filter(Boolean).join(' · '),
      quantity: String(qty / 1000), amount: money(amount),
    })),
    totals: [['Subtotal', money(subtotal)], ['Sales tax', money(tax)], ['Total paid', money(total)]],
    notes: [template.message, template.footer].filter(Boolean),
  }
  const revision = await sha256(JSON.stringify([input, document, entity.revision, customer && customer.revision, template.revision,
    catalog.map(({ product, income, code }) => [product.revision, income.revision, code?.revision])]))
  return { entity, customer, settings, template, catalog, subtotal, tax, total, approval, document, revision }
}

const preview: Command = { need: 'post', async run(c, b) {
  salesAccess(c)
  const { document, revision } = await prepareReceipt(c, receiptInput(b))
  return { document: { title: document.title, totals: document.totals }, revision, pdfBase64: bytesBase64(invoicePdf(document)) }
} }

const record: Command = { need: 'post', async run(c, b) {
  salesAccess(c)
  const id = text(b.requestId, 'Receipt request', 36)
  requireThat(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id), 'Receipt request must be a UUID')
  const input = receiptInput(b)
  const { day, method, reference, customerId, coding } = input
  const hash = await sha256(JSON.stringify(input))
  const existingReceipt = async () => {
    const existing = await one(c.db, 'SELECT number, request_hash FROM pt_sales_receipts WHERE id = ?', id)
    if (!existing) return null
    requireThat(existing.request_hash === hash, 'This request already recorded a different receipt', 409)
    return { id, number: receiptNumber(existing.number) }
  }
  const replay = await existingReceipt()
  if (replay) return replay

  const { entity, customer, settings, template, catalog, subtotal, tax, total, approval, document, revision } = await prepareReceipt(c, input)
  requireThat(!b.previewRevision || b.previewRevision === revision, 'The receipt changed after previewing it. Preview it again before recording.', 409)
  const next = 'SELECT COALESCE(MAX(number), 0) + 1 AS number FROM pt_sales_receipts'
  const { number } = (await one<{ number: number }>(c.db, next))!
  const label = receiptNumber(number)
  const journalId = uid()
  const file = await documentStatements(c.actor.email, {
    name: `${label}.pdf`, mediaType: 'application/pdf', bytes: invoicePdf({ ...document, title: `Sales receipt ${label}` }),
    linkedKind: 'journal', linkedId: journalId,
  })
  const lines: Line[] = [
    { ...coding, accountId: clearingId, debit: total, credit: 0, contactId: customerId },
    ...catalog.flatMap(({ product, income, amount, tax, code }) => [
      ...(amount ? [{ ...coding, accountId: income.id, debit: 0, credit: amount, contactId: customerId, memo: product.name }] : []),
      ...(tax ? [{ ...coding, accountId: code!.account_id, debit: 0, credit: tax, contactId: customerId, memo: code!.name }] : []),
    ]),
  ]
  try {
    await run(c.db, [
      ...approval,
      guard(`(${next}) = ?`, number),
      guard('EXISTS (SELECT 1 FROM pt_entity WHERE id = 1 AND revision = ?)', entity.revision),
      ...(customer ? [guard('EXISTS (SELECT 1 FROM pt_contacts WHERE id = ? AND revision = ?)', customerId, customer.revision)] : []),
      guard('EXISTS (SELECT 1 FROM pt_invoice_document_settings WHERE id = 1 AND revision = ?)', settings.revision),
      guard('EXISTS (SELECT 1 FROM pt_invoice_templates WHERE id = ? AND revision = ?)', template.id, template.revision),
      ...catalog.flatMap(({ product, income, code }) => [
        guard('EXISTS (SELECT 1 FROM pt_items WHERE id = ? AND revision = ?)', product.id, product.revision),
        guard('EXISTS (SELECT 1 FROM pt_accounts WHERE id = ? AND revision = ?)', income.id, income.revision),
        ...(code ? [guard(`EXISTS (SELECT 1 FROM pt_tax_codes t JOIN pt_accounts a ON a.id = t.account_id
          WHERE t.id = ? AND t.revision = ? AND a.active = 1 AND a.subtype = 'tax')`, code.id, code.revision)] : []),
      ]),
      // Provision the clearing account only once, including for existing installations.
      q(`INSERT INTO pt_accounts (id, code, name, type, subtype, revision)
         SELECT ?, CASE WHEN EXISTS (SELECT 1 FROM pt_accounts WHERE code = 'PAYMENTS-TO-DEPOSIT')
           THEN ? ELSE 'PAYMENTS-TO-DEPOSIT' END, 'Payments to deposit', 'asset', 'other', ?
         WHERE NOT EXISTS (SELECT 1 FROM pt_accounts WHERE id = ?)`, clearingId, 'PTD-' + journalId.slice(0, 12), uid(), clearingId),
      guard("EXISTS (SELECT 1 FROM pt_accounts WHERE id = ? AND type = 'asset' AND subtype = 'other' AND active = 1)", clearingId),
      ...file.statements,
      ...entryStatements({ id: journalId, date: day, memo: 'Sales receipt', sourceKind: 'bank', sourceId: id, documentId: file.id, preparedBy: c.actor.email, preparedKind: 'person', lines }, c.actor.email),
      q(`INSERT INTO pt_sales_receipts (id, number, request_hash, sale_date, customer_id, method, reference, business_name, clearing_account_id, subtotal_cents, tax_cents, total_cents, journal_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, number, hash, day, customerId, method, reference, entity.legal_name, clearingId, subtotal, tax, total, journalId),
      ...catalog.map(({ product, qty, amount, tax, code }, i) => q(`INSERT INTO pt_sales_receipt_lines
        (receipt_id, line_no, item_id, name, quantity_milli, rate_cents, amount_cents, tax_code, tax_name, tax_cents)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, i + 1, product.id, product.name, qty, product.rate_cents, amount, code?.id ?? null, code?.name ?? null, tax)),
      audit(who(c.actor), 'sales-receipt.record', 'sales-receipt', id, { journalId, documentId: file.id, pdfSha256: file.sha256, templateId: template.id, templateRevision: template.revision, method, subtotal, tax, total }),
    ])
  } catch (error) {
    if (error instanceof Fault && error.status === 409) {
      const concurrent = await existingReceipt()
      if (concurrent) return concurrent
    }
    throw error
  }
  return { id, number: label }
} }

const deposit: Command = { need: 'record', async run(c, b) {
  salesAccess(c)
  const day = date(b.date, 'Deposit date'), bankId = text(b.bankAccountId, 'Bank account', 80)
  const ids = [...new Set(list<unknown>(b.receiptIds, 'Receipts to deposit', 50).map(id => text(id, 'Receipt', 36)))]
  const query = `SELECT r.id, r.total_cents FROM pt_sales_receipts r
    JOIN pt_journal_entries j ON j.id = r.journal_id
    WHERE r.id IN (SELECT value FROM json_each(?)) AND r.sale_date <= ?
      AND j.reversed_by_id IS NULL AND ${available}
      AND NOT EXISTS (
        SELECT 1 FROM pt_sales_deposit_receipts dr
        JOIN pt_sales_deposits d ON d.id = dr.deposit_id JOIN pt_journal_entries dj ON dj.id = d.journal_id
        JOIN pt_journal_entries reversal ON reversal.id = dj.reversed_by_id
        WHERE dr.receipt_id = r.id AND reversal.entry_date > ?
      )`
  const args = [JSON.stringify(ids), day, day]
  const receipts = await all(c.db, query, ...args)
  requireThat(receipts.length === ids.length, 'Choose undeposited receipts and a date on or after each sale and any prior deposit reversal', 409)
  const bank = await one(c.db, `SELECT b.account_id, b.revision, a.revision AS account_revision FROM pt_bank_accounts b
    JOIN pt_accounts a ON a.id = b.account_id WHERE b.id = ? AND a.active = 1 AND a.type = 'asset' AND a.subtype = 'bank'`, bankId)
  requireThat(bank, 'Choose an active checking or savings account')
  await assertOpen(c.db, day)

  const total = receipts.reduce((sum, r) => sum + r.total_cents, 0)
  requireThat(Number.isSafeInteger(total), 'The deposit amount is too large')
  const id = uid(), journalId = uid(), coding = dimensionTags(b)
  const lines: Line[] = [
    { ...coding, accountId: bank.account_id, debit: total, credit: 0 },
    { ...coding, accountId: clearingId, debit: 0, credit: total },
  ]
  await run(c.db, [
    ...bankAuthority(c.actor, [bankId]), ...approvalAuthority(c.actor, 'journal', total, 'record'),
    guard(`(SELECT COUNT(*) FROM (${query})) = ?`, ...args, ids.length),
    guard(`EXISTS (SELECT 1 FROM pt_bank_accounts b JOIN pt_accounts a ON a.id = b.account_id
      WHERE b.id = ? AND b.revision = ? AND a.revision = ?)`, bankId, bank.revision, bank.account_revision),
    ...entryStatements({ id: journalId, date: day, memo: 'Sales receipts deposit', sourceKind: 'bank', sourceId: id, preparedBy: c.actor.email, preparedKind: 'person', lines }, c.actor.email),
    q('INSERT INTO pt_sales_deposits VALUES (?, ?, ?, ?, ?)', id, day, bankId, total, journalId),
    q('INSERT INTO pt_sales_deposit_receipts SELECT ?, value FROM json_each(?)', id, args[0]),
    audit(who(c.actor), 'sales-receipt.deposit', 'sales-deposit', id, { bankId, journalId, receipts: ids, amount: total }),
  ])
  return { id, journalId }
} }

export const salesReceiptCommands: Record<string, Command> = { 'sales-receipt.preview': preview, 'sales-receipt.record': record, 'sales-receipt.deposit': deposit }

export async function salesReceiptsView(c: Context) {
  salesAccess(c)
  const [receipts, deposits] = await Promise.all([
    all(c.db, `SELECT r.id, r.number, r.sale_date, r.method, r.reference, r.total_cents, r.journal_id, p.name AS customer_name,
      CASE WHEN j.reversed_by_id IS NOT NULL THEN 'reversed' WHEN ${available} THEN 'undeposited' ELSE 'deposited' END AS status
      FROM pt_sales_receipts r JOIN pt_journal_entries j ON j.id = r.journal_id LEFT JOIN pt_contacts p ON p.id = r.customer_id
      WHERE (j.reversed_by_id IS NULL AND ${available}) OR r.id IN (SELECT id FROM pt_sales_receipts ORDER BY number DESC LIMIT 100)
      ORDER BY r.number DESC`),
    all(c.db, `SELECT d.id, d.deposit_date, d.total_cents, d.journal_id, b.name AS bank_name, l.id AS posting_id, m.match_id,
      (SELECT group_concat(printf('SR-%05d', r.number), ', ' ORDER BY r.number)
       FROM pt_sales_deposit_receipts dr JOIN pt_sales_receipts r ON r.id = dr.receipt_id WHERE dr.deposit_id = d.id) AS receipt_numbers
      FROM pt_sales_deposits d JOIN pt_bank_accounts b ON b.id = d.bank_account_id
      JOIN pt_journal_entries j ON j.id = d.journal_id JOIN pt_journal_lines l ON l.entry_id = d.journal_id AND l.account_id = b.account_id
      LEFT JOIN pt_match_postings m ON m.journal_line_id = l.id AND m.active = 1
      WHERE j.reversed_by_id IS NULL AND (m.match_id IS NULL OR d.id IN (
        SELECT recent.id FROM pt_sales_deposits recent JOIN pt_journal_entries e ON e.id = recent.journal_id
        WHERE e.reversed_by_id IS NULL ORDER BY recent.deposit_date DESC, e.number DESC LIMIT 100
      )) ORDER BY d.deposit_date DESC, j.number DESC`),
  ])
  return { receipts: receipts.map(r => ({ ...r, number: receiptNumber(r.number) })), deposits }
}

export async function salesDepositCandidates(c: Context, id: string) {
  salesAccess(c)
  const deposit = await one(c.db, `SELECT d.* FROM pt_sales_deposits d JOIN pt_journal_entries j ON j.id = d.journal_id
    WHERE d.id = ? AND j.reversed_by_id IS NULL`, id)
  requireThat(deposit, 'Sales deposit not found', 404)
  const lines = await all(c.db, `SELECT l.id, l.posted_date, l.description FROM pt_bank_lines l
    WHERE l.bank_account_id = ? AND l.amount_cents = ? AND l.posted_date >= ?
      AND l.removed_at IS NULL AND l.excluded_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM pt_match_bank_lines m WHERE m.bank_line_id = l.id AND m.active = 1)
    ORDER BY l.posted_date, l.id LIMIT 50`, deposit.bank_account_id, deposit.total_cents, deposit.deposit_date)
  return { lines }
}

export async function salesReceiptPdf(c: Context, id: string) {
  salesAccess(c)
  const { number, bytes } = await salesReceiptFile(c.db, c.env.PANTRY_DOCUMENTS, id)
  return new Response(bytes, { headers: { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="${number}.pdf"`, 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; sandbox" } })
}

/** The receipt's PDF for a caller whose access was already checked. */
export async function salesReceiptFile(db: D1Database, bucket: R2Bucket | undefined, id: string) {
  const receipt = await one(db, `SELECT r.*, p.name AS customer_name, j.reversed_by_id, j.document_id,
    (SELECT book_currency FROM pt_entity WHERE id = 1) AS book_currency
    FROM pt_sales_receipts r JOIN pt_journal_entries j ON j.id = r.journal_id LEFT JOIN pt_contacts p ON p.id = r.customer_id
    WHERE r.id = ?`, id)
  requireThat(receipt, 'Sales receipt not found', 404)
  const number = receiptNumber(receipt.number)
  if (receipt.document_id) {
    const file = await documentFile(db, receipt.document_id, bucket)
    requireThat(file, 'The retained sales receipt PDF is unavailable', 500)
    return { receipt, number, bytes: file.bytes }
  }
  // Receipts posted before retained PDFs were introduced have only their original sale data.
  const lines = await all(db, 'SELECT * FROM pt_sales_receipt_lines WHERE receipt_id = ? ORDER BY line_no', id)
  const money = pdfAmountFormatter(receipt.book_currency)
  const bytes = reportPdf({
    business: receipt.business_name, title: `Sales receipt ${number}`,
    basis: receipt.customer_name ?? 'Walk-in customer', range: receipt.sale_date, currency: receipt.book_currency,
    rows: lines.map(line => ({ description: `${line.name} × ${line.quantity_milli / 1000} at ${money(line.rate_cents)}${line.tax_name ? ` (${line.tax_name})` : ''}`, amount: line.amount_cents })),
    totals: [{ description: 'Subtotal', amount: receipt.subtotal_cents }, { description: 'Sales tax', amount: receipt.tax_cents },
      { description: receipt.reversed_by_id ? 'Original total (reversed)' : 'Total paid', amount: receipt.total_cents }],
    notes: ['Reconstructed from the recorded sale.', `Payment method: ${receipt.method === 'cash' ? 'Cash' : 'Check'}${receipt.reference ? ` · ${receipt.reference}` : ''}`],
  })
  return { receipt, number, bytes }
}
