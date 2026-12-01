import { Buffer } from 'node:buffer'
import { Fault, requireThat, text, type Data } from '../core'
import { spreadsheetFile } from './spreadsheet-files'

const MAX_RULES = 50
const MAX_BYTES = 2_000_000
type Sheet = ReturnType<typeof spreadsheetFile>['sheet']
const COLUMNS = ['rule name', 'rule conditions', 'rule outputs', 'rule id', 'priority', 'rule order', 'auto-add', 'auto add']

async function legacyWorkbook(file: Data): Promise<Sheet> {
  requireThat(typeof file.base64 === 'string' && file.base64.length <= Math.ceil(MAX_BYTES / 3) * 4, 'Choose an Excel rules workbook up to 2 MB')
  const bytes = Buffer.from(file.base64, 'base64')
  requireThat(bytes.length <= MAX_BYTES && bytes.toString('base64') === file.base64, 'Invalid rules workbook bytes')
  const prefix = bytes.subarray(0, 1024).toString('utf8')
  const compound = bytes.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1'
  requireThat(compound || (/^\s*<\?xml/.test(prefix) && /urn:schemas-microsoft-com:office:spreadsheet/.test(prefix) && !/<!DOCTYPE|<!ENTITY/i.test(bytes.toString('utf8'))), 'Choose the QuickBooks Excel export, or save it as .xlsx in Excel')
  try {
    const { read, utils } = await import('xlsx')
    const book = read(bytes, { type: 'buffer', sheets: 0, sheetRows: MAX_RULES + 2 })
    const sheet = book.Sheets[book.SheetNames[0]]
    const range = utils.decode_range(sheet['!ref'] ?? 'A1')
    const fullRange = utils.decode_range(sheet['!fullref'] ?? sheet['!ref'] ?? 'A1')
    requireThat(fullRange.e.r - range.s.r <= MAX_RULES, `Choose a file with no more than ${MAX_RULES} rule rows`)
    requireThat(range.e.c < 100, 'The rule export has too many columns')
    const grid = utils.sheet_to_json<string[]>(sheet, { header: 1, range: { s: { r: range.s.r, c: 0 }, e: range.e }, raw: false, defval: '', blankrows: true })
    const formula = (r: number, c: number) => {
      const cell = sheet[utils.encode_cell({ r, c })]
      return cell?.f || cell?.F || cell?.t === 'e'
    }
    requireThat(!grid[0]?.some((_, c) => formula(range.s.r, c)), 'The header must contain text values')
    return {
      headers: grid[0] ?? [],
      rows: grid.slice(1).flatMap((cells, i) => {
        const r = range.s.r + i + 1
        const invalid = cells.some((_, c) => formula(r, c))
        return cells.some(cell => cell.trim()) || invalid ? [{ row: r + 1, cells, ...(invalid ? { error: 'Replace formulas and Excel errors with values' } : {}) }] : []
      }),
    }
  } catch (error) {
    if (error instanceof Fault) throw error
    throw new Fault(400, 'The rules workbook could not be read. Open the export in Excel and save it as .xlsx.')
  }
}

export async function readRuleExport(file: Data) {
  const name = text(file?.name, 'Rules export filename', 200)
  const sheet = /\.xls$/i.test(name) ? await legacyWorkbook(file) : spreadsheetFile({ name, base64: file.base64, content: file.content }).sheet
  const headers = sheet.headers.map(value => value.trim().toLowerCase())
  requireThat(['rule name', 'rule conditions', 'rule outputs'].every(label => headers.includes(label)) && new Set(headers.filter(Boolean)).size === headers.filter(Boolean).length,
    'Choose a QuickBooks Online rules export with Rule Name, Rule Conditions and Rule Outputs columns')
  requireThat(sheet.rows.length && sheet.rows.length <= MAX_RULES, `Choose a file with 1 to ${MAX_RULES} rules. Split larger exports into files and keep their Priority column.`)
  return sheet.rows.map(({ row, cells, error }) => {
    const unknown = Array.from(cells).flatMap((cell, i) => cell?.trim() && !COLUMNS.includes(headers[i]) ? [headers[i] || `column ${i + 1} (no header)`] : [])
    return {
      row, error: error ?? (unknown.length ? `Unsupported export columns: ${unknown.join(', ')}` : undefined),
      values: Object.fromEntries(headers.map((header, i) => [header, cells[i]?.trim() ?? ''])) as Record<string, string>,
    }
  })
}

function object(value: unknown, label: string, fields: string[]): Data {
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch { throw new Fault(400, `${label} is not valid JSON in the export`) }
  }
  requireThat(value && typeof value === 'object' && !Array.isArray(value), `${label} must contain an object`)
  const data = value as Data
  const unknown = Object.keys(data).filter(key => !fields.includes(key) && data[key] != null && data[key] !== '')
  requireThat(!unknown.length, `${label} has unsupported fields: ${unknown.join(', ')}`)
  return data
}

function records(value: unknown, label: string): Data[] {
  requireThat(Array.isArray(value) && value.every(v => v && typeof v === 'object' && !Array.isArray(v)), `${label} must contain a list of records`)
  return value
}

function ruleMode(value: unknown) {
  const mode = String(value ?? '').trim().toLowerCase()
  requireThat(['', 'true', 'false', 'yes', 'no', 'on', 'off', '1', '0'].includes(mode), 'Auto-add must be Yes or No')
  return ['true', 'yes', 'on', '1'].includes(mode) ? 'automatic' : 'suggest'
}

function agreed(values: unknown[], label: string) {
  const present = values.filter(value => value != null && value !== '')
  requireThat(new Set(present.map(String)).size <= 1, `${label} has conflicting values in the export`)
  return present[0]
}

type Split = { category: string; percent?: string; amount?: string }
function ruleSplits(value: unknown): { splits: Split[]; splitMode: 'percent' | 'amount' } {
  const splits = records(value, 'Split categories').map(record => {
    const item = object(record, 'Split category', ['category', 'categoryId', 'percent', 'percentage', 'amount'])
    const category = text(agreed([item.category, item.categoryId], 'Split category'), 'Split category', 200)
    const percent = agreed([item.percent, item.percentage], 'Split percentage')
    requireThat((percent != null) !== (item.amount != null), 'Each split needs exactly one percentage or amount')
    return percent != null ? { category, percent: String(percent).replace(/%$/, '') } : { category, amount: String(item.amount) }
  })
  requireThat(splits.length, 'At least one split category is required')
  return { splits, splitMode: splits[0].amount == null ? 'percent' : 'amount' }
}

/** The Intuit Rules workbook stores conditions and outputs as JSON cells. Refuse
 * any operation that cannot be represented without changing what the rule does. */
export function qboRule(values: Record<string, string>) {
  const conditions = object(values['rule conditions'], 'Rule Conditions', ['ruleConditions', 'isAndRule'])
  const outputs = object(values['rule outputs'], 'Rule Outputs', ['ruleActions', 'autoAdd', 'isAutoAdd'])
  const rules = records(conditions.ruleConditions, 'Rule Conditions')
  const actions = records(outputs.ruleActions, 'Rule Outputs')
  const input: Data = {
    name: values['rule name'],
    mode: agreed([values['auto-add'], values['auto add'], outputs.autoAdd, outputs.isAutoAdd]
      .filter(value => value != null && value !== '').map(ruleMode), 'Auto-add') ?? 'suggest',
  }
  let bank = '', vendor = '', category = '', splits: ReturnType<typeof ruleSplits> | undefined
  let matches = 0
  for (const record of rules) {
    const rule = object(record, 'Rule condition', ['ruleType', 'value'])
    const value = text(typeof rule.value === 'number' ? String(rule.value) : rule.value, 'Rule condition value', 200)
    const kind = String(rule.ruleType)
    if (kind === '10' || kind === 'direction') {
      requireThat(!input.direction, 'Multiple money directions cannot be imported')
      const directions: Record<string, string> = { '-1': 'out', '1': 'in', out: 'out', in: 'in' }
      requireThat(Object.hasOwn(directions, value), 'Unknown money direction')
      input.direction = directions[value]
      continue
    }
    if (kind === 'bankAccount') {
      requireThat(!bank, 'Only one specific bank account can be imported per rule')
      bank = value
      continue
    }
    matches++
    if (kind === '6' || kind === 'descriptionContains' || kind === 'descriptionEquals') {
      requireThat(!input.descriptionContains, 'Only one description condition can be imported per rule')
      requireThat(value === rule.value, 'Pantry cannot preserve whitespace around a text match')
      input.descriptionContains = value
      input.descriptionMode = kind === 'descriptionEquals' ? 'equals' : 'contains'
    } else if (kind === 'amountEquals') {
      requireThat(!input.amountMin, 'Only one exact amount can be imported per rule')
      input.amountMin = input.amountMax = value
    } else {
      throw new Fault(400, `Unsupported QuickBooks condition type ${kind}`)
    }
  }
  requireThat(conditions.isAndRule === undefined || typeof conditions.isAndRule === 'boolean', 'The rule match operator is not recognized')
  requireThat(matches <= 1 || conditions.isAndRule === true, 'Several conditions require an explicit match-all operator')
  for (const record of actions) {
    const kind = String(record.actionType)
    if (kind === '8' || kind === 'split') {
      const action = object(record, 'Split action', ['actionType', 'value', 'actionInfoList', 'splits'])
      requireThat(!splits && !category, 'The rule contains more than one category action')
      const representations = [action.value, action.actionInfoList, action.splits].filter(value => value != null && value !== '')
      requireThat(representations.length === 1, 'The split must specify one list of categories')
      splits = ruleSplits(action.value != null && action.value !== ''
        ? object(action.value, 'Split action value', ['actionInfoList']).actionInfoList : representations[0])
      continue
    }
    requireThat(['0', 'category', '5', 'payee', 'memo'].includes(kind), `Unsupported QuickBooks action type ${kind}`)
    const action = object(record, 'Rule action', ['actionType', 'value'])
    if (kind === '0' || kind === 'category') {
      requireThat(!splits && !category, 'The rule contains more than one category action')
      category = text(action.value, 'Category', 200)
    } else if (kind === '5' || kind === 'payee') {
      requireThat(!vendor, 'The rule contains more than one payee action')
      vendor = text(action.value, 'Payee', 200)
    } else {
      requireThat(!input.memo, 'The rule contains more than one memo action')
      input.memo = text(action.value, 'Memo', 300)
    }
  }
  requireThat(splits || category, 'The rule needs a category or split categories')
  return { input, bank, vendor, ...(splits ?? { splits: [{ category, percent: '100' }], splitMode: 'percent' as const }) }
}
