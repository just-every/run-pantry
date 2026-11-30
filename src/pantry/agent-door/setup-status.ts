import { defineTool } from '../../modules/agent-door/index.ts'

export const setupStatus = defineTool({
  name: 'pantry.setup.status',
  title: 'Pantry setup status',
  description: 'Read which native setup steps are complete.',
  scope: 'setup:read',
  readOnly: true,
  classes: ['standard'],
  clauses: ['PAN-01'],
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  outputSchema: {
    type: 'object',
    properties: {
      ownerConfirmed: { type: 'boolean' },
      accountingDetailsConfigured: { type: 'boolean' },
    },
    required: ['ownerConfirmed', 'accountingDetailsConfigured'],
    additionalProperties: false,
  },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(_args, { db }) {
    const state = await db.prepare(`SELECT
      EXISTS(SELECT 1 FROM oa_first_run WHERE singleton=1) AS ownerConfirmed,
      EXISTS(SELECT 1 FROM pt_entity WHERE id=1) AS accountingDetailsConfigured
    `).first<Record<string, number>>()
    return { result: {
      ownerConfirmed: state?.ownerConfirmed === 1,
      accountingDetailsConfigured: state?.accountingDetailsConfigured === 1,
    } }
  },
})
