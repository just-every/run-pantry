import { Buffer } from 'node:buffer'
import { authority, who } from '../access'
import type { Command, Context } from '../context'
import { Fault, moneyText, requireThat, sha256, type Data } from '../core'
import { all, audit, guard, run } from '../db'
import { importedRuleInsert, ruleCatalogue, ruleInput } from '../rules'
import { qboRule, readRuleExport } from './qbo-rule-export'

type Source = { provider: 'quickbooks-online'; row: number; priority?: number; fileHash: string; sourceRevision: string; mapping: string }
type RuleInput = Awaited<ReturnType<typeof ruleInput>>
type Ready = { id: string; input: RuleInput; source: Source }
type PreviewRow = {
  id: string; row: number; name: string; status: 'ready' | 'imported' | 'refused'
  priority?: number; mapping?: string; note?: string; mode?: string; condition?: string
  splits?: ReturnType<typeof qboRule>['splits']; splitMode?: string; payee?: string; memo?: string
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

function resolve(rows: Data[], value: string, label: string) {
  const matches = rows.filter(row => same(row.name, value) || row.code === value)
  requireThat(matches.length === 1, `${label} "${value}" ${matches.length ? 'matches more than one Pantry record' : 'was not found in Pantry'}`)
  return matches[0].id as string
}

async function prepare(c: Context, b: Data) {
  const file = b.file
  const rows = await readRuleExport(file)
  const fileHash = await sha256(/\.xlsx?$/i.test(file.name.trim()) ? Buffer.from(file.base64, 'base64') : file.content)
  const [catalogue, saved] = await Promise.all([ruleCatalogue(c.db), all(c.db, 'SELECT id, name, import_source FROM pt_bank_rules')])
  const identities = new Set<string>(), names = new Set<string>(), priorities = new Set<number>()
  const ready: Ready[] = []
  const results: PreviewRow[] = []
  for (const [i, { row, values, error }] of rows.entries()) {
    const name = values['rule name']
    const identity = values['rule id'] ? ['id', values['rule id']] : ['name', name.toLowerCase()]
    const id = 'qbo-rule-' + await sha256(JSON.stringify(identity))
    const base = { id, row, name }
    try {
      requireThat(!error, error ?? 'Invalid Excel cell')
      requireThat(!identities.has(id) && !names.has(name.toLowerCase()), 'The export repeats this rule ID or name')
      identities.add(id)
      names.add(name.toLowerCase())
      const sourceRevision = await sha256(JSON.stringify(values))
      requireThat(!values.priority || !values['rule order'] || values.priority === values['rule order'], 'Priority and Rule Order differ in the export')
      const sorted = values.priority || values['rule order'] || String(i + 1)
      requireThat(/^\d+$/.test(sorted) && Number.isSafeInteger(Number(sorted)), 'Priority must be a whole number')
      const priority = Number(sorted)
      requireThat(!priorities.has(priority), 'The export repeats this priority')
      priorities.add(priority)
      const previous = saved.find(rule => rule.id === id)
      if (previous) {
        requireThat(previous.import_source, 'A Pantry record already uses this rule ID')
        const source: Source = JSON.parse(previous.import_source)
        const changed = source.sourceRevision !== sourceRevision || (source.priority != null && source.priority !== priority)
        results.push({ ...base, priority, status: 'imported', mapping: source.mapping,
          note: changed ? 'The source or its priority changed since import. Review the existing rule in Bank → Rules.' : 'Already imported' })
        continue
      }
      requireThat(!saved.some(rule => same(rule.name, name)), 'A Pantry rule already has this name')
      const rule = qboRule(values)
      const input = await ruleInput(c.db, {
        ...rule.input, priority,
        bankAccountId: rule.bank && resolve(catalogue.banks, rule.bank, 'Bank account'),
        contactId: rule.vendor && resolve(catalogue.contacts, rule.vendor, 'Payee'),
        splitMode: rule.splitMode,
        splits: rule.splits.map(split => ({ ...split, accountId: resolve(catalogue.accounts, split.category, 'Category') })),
      }, catalogue)
      const mapping = await sha256(JSON.stringify(input))
      ready.push({ id, input, source: { provider: 'quickbooks-online', row, priority, fileHash, sourceRevision, mapping } })
      results.push({ ...base, priority, status: 'ready', mapping, mode: input.mode, splits: rule.splits, splitMode: input.splitMode,
        payee: catalogue.contacts.find(contact => contact.id === input.contactId)?.name, memo: input.memo,
        condition: [rule.bank, input.direction === 'any' ? '' : `Money ${input.direction}`, input.descriptionContains && `Description ${input.descriptionMode} “${input.descriptionContains}”`,
          input.amountMin && `Amount ${moneyText(input.amountMin)}`].filter(Boolean).join(' · ') })
    } catch (e) {
      if (!(e instanceof Fault)) throw e
      results.push({ ...base, status: 'refused', note: e.message })
    }
  }
  const fingerprint = await sha256(JSON.stringify([fileHash, results.map(r => [r.id, r.mapping ?? r.note])]))
  return { ready, preview: {
    fingerprint,
    rows: results.sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity) || a.row - b.row)
      .map(({ mapping, ...row }) => row),
    ready: ready.length,
    refused: results.filter(r => r.status === 'refused').length,
    alreadyImported: results.filter(r => r.status === 'imported').length,
  } }
}

const preview: Command = { need: 'owner', async run(c, b) { return (await prepare(c, b)).preview } }

const commit: Command = { need: 'owner', async run(c, b) {
  const plan = await prepare(c, b)
  requireThat(b.fingerprint === plan.preview.fingerprint, 'The export or its Pantry records changed. Review a new preview.', 409)
  requireThat(!plan.preview.refused, 'Correct the refused rules before importing', 409)
  if (!plan.ready.length) return { imported: 0, alreadyImported: plan.preview.alreadyImported }

  const categoryIds = [...new Set(plan.ready.flatMap(r => r.input.splits.map(s => s.accountId)))]
  const contactIds = [...new Set(plan.ready.flatMap(r => r.input.contactId ? [r.input.contactId] : []))]
  const names = plan.ready.map(r => r.input.name)
  try {
    await run(c.db, [
      authority(c.actor, 'owner'),
      guard(`NOT EXISTS (SELECT 1 FROM json_each(?) x WHERE NOT EXISTS (
        SELECT 1 FROM pt_accounts a WHERE a.id = x.value AND a.active = 1 AND a.subtype NOT IN ('bank', 'receivable', 'payable')))
        AND NOT EXISTS (SELECT 1 FROM json_each(?) x WHERE NOT EXISTS (SELECT 1 FROM pt_contacts c WHERE c.id = x.value AND c.active = 1))
        AND NOT EXISTS (SELECT 1 FROM json_each(?) x JOIN pt_bank_rules r ON r.name = x.value COLLATE NOCASE)`,
        JSON.stringify(categoryIds), JSON.stringify(contactIds), JSON.stringify(names)),
      ...plan.ready.map(r => importedRuleInsert(r.id, r.input, c.actor.email, r.source)),
      audit(who(c.actor), 'move-in.qbo-bank-rules', 'bank-rule-import', plan.preview.fingerprint, {
        provider: 'quickbooks-online', rules: plan.ready.map(r => r.id), fileHash: plan.ready[0].source.fileHash,
      }),
    ])
  } catch (e) {
    // A simultaneous identical import may have completed while this one planned.
    if (!(e instanceof Fault) || e.status !== 409) throw e
    const replay = await prepare(c, b)
    if (replay.ready.length || replay.preview.fingerprint !== b.fingerprint) throw e
    return { imported: 0, alreadyImported: replay.preview.alreadyImported }
  }
  return { imported: plan.ready.length, alreadyImported: plan.preview.alreadyImported }
} }

export const qboRuleCommands = {
  'move-in.qbo-rules.preview': preview,
  'move-in.qbo-rules.commit': commit,
}
