import { defineTool } from '../../modules/agent-door/index.ts'
import { cardSalesNotice } from './card-sales'

export const setupStatus = defineTool({
  name: 'pantry.setup.status',
  title: 'Pantry setup status',
  description: 'Read which native setup steps are complete, the workspace currency the books are kept in (null until the business is set up), and the US state when the business uses the US legal profile. cardSalesNotInBooks appears only when Stripe sales, refunds or disputes wait to be booked, and cardSalesBookedTwice only when typed entries repeat booked ones. Each says what to do.',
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
      currency: { type: ['string', 'null'] },
      usState: { type: ['string', 'null'] },
      cardSalesNotInBooks: { type: 'object' },
      cardSalesBookedTwice: { type: 'object' },
    },
    required: ['ownerConfirmed', 'accountingDetailsConfigured', 'currency', 'usState'],
    additionalProperties: false,
  },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(_args, { db }) {
    const state = await db.prepare(`SELECT
      EXISTS(SELECT 1 FROM oa_first_run WHERE singleton=1) AS ownerConfirmed,
      EXISTS(SELECT 1 FROM pt_entity WHERE id=1) AS accountingDetailsConfigured,
      (SELECT book_currency FROM pt_entity WHERE id=1) AS currency,
      (SELECT NULLIF(state, '') FROM pt_entity WHERE id=1) AS usState
    `).first<Record<string, any>>()
    return { result: {
      ownerConfirmed: state?.ownerConfirmed === 1,
      accountingDetailsConfigured: state?.accountingDetailsConfigured === 1,
      currency: state?.currency ?? null,
      usState: state?.usState ?? null,
      ...await cardSalesNotice(db, false),
    } }
  },
})
