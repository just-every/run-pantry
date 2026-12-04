import { readFileSync, writeFileSync } from 'node:fs'
import surface from '../agent-surface.json' with { type: 'json' }

const path = new URL('../docs/agents.md', import.meta.url)
const columns = surface.tools.map(tool =>
  `| \`${tool.name}\` | \`${tool.scope}\` | ${tool.readOnly ? 'Read only' : 'Write'} | ${tool.clauses.join(', ')} |`)
const doc = `<!-- Generated from agent-surface.json by node scripts/agent-docs.mjs. -->

Connect the ${surface.specialist} to \`/mcp\` on the Pantry installation. The
installation owner pairs Pantry with the Business and grants the agent the
scopes it needs. An unauthenticated request returns HTTP 401 and points to
\`/.well-known/oauth-protected-resource/mcp\` in its resource-metadata challenge.

Use the Business-issued bearer credential to call \`tools/list\`. Pantry verifies
the active Business policy, the owner sponsor and the credential's authority.
Discover the available resources with \`resources/templates/list\`. Each
resource read requires its own scope.

## Tools

| Tool | Scope | Access | Contract |
| --- | --- | --- | --- |
${columns.join('\n')}

Call \`${surface.witness.tool}\` with an empty object to see owner confirmation,
accounting setup, currency and US state. Open the native application to set
up the books or record and approve financial work.

## Resource templates

${surface.resources.map(uri => `- \`${uri}\``).join('\n')}
`

if (process.argv[2] === '--check') {
  if (readFileSync(path, 'utf8') !== doc) {
    throw new Error('Run node scripts/agent-docs.mjs to regenerate docs/agents.md.')
  }
} else {
  writeFileSync(path, doc)
}
