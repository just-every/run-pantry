<!-- Generated from agent-surface.json by node scripts/agent-docs.mjs. -->

Connect the bookkeeper to `/mcp` on the Pantry installation. The
installation owner pairs Pantry with the Business and grants the agent the
scopes it needs. An unauthenticated request returns HTTP 401 and points to
`/.well-known/oauth-protected-resource/mcp` in its resource-metadata challenge.

Use the Business-issued bearer credential to call `tools/list`. Pantry verifies
the active Business policy, the owner sponsor and the credential's authority.
Discover the available resources with `resources/templates/list`. Each
resource read requires its own scope.

## Tools

| Tool | Scope | Access | Contract |
| --- | --- | --- | --- |
| `pantry.setup.status` | `setup:read` | Read only | PAN-01 |

Call `pantry.setup.status` with an empty object to see owner confirmation,
accounting setup, currency and US state. Open the native application to set
up the books or record and approve financial work.

## Resource templates

- `pantry://invoice/{id}`
- `pantry://payment/{id}`
- `pantry://refund/{id}`
- `pantry://fee/{id}`
- `pantry://bank-line/{id}`
- `pantry://reconciliation/{id}`
- `pantry://period/{id}`
