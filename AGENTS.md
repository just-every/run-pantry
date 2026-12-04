# Pantry: agent instructions

Pantry is a Run Edit Run seed at just-every/run-pantry with the run site run-pantry.com.
Run commands from the seed root. Use the exact `@runeditrun/rer` version in
`package.json` for package-mode seeds. For example, run
`npx -y --cache .rer-home/npm @runeditrun/rer@PIN dev` with the recorded pin.

## Launch for review

Run `rer dev` for a local look. It sets up a fresh checkout on its own.
Share the ready address and keep `RER_OPEN`, a sign-in credential, private to
the owner. Stop with `rer dev --stop` before building or verifying.

## Set up for a company

Run `rer install`, then `rer setup --answers PATH --non-interactive` with
a private mode-0600 JSON file keyed by `rer-setup.json`. Use the company's
approved details and owner mailbox. Keep answers, credentials and sign-in
links out of Git and logs. Use `rer dev` to check setup and sign-in locally.
Follow [bring-it-up](https://github.com/runeditrun/agent-harness/blob/main/skills/bring-it-up/SKILL.md)
for handover and owner approvals.

## Change, deploy and prove

Read `CONTRACT.md` and the seed notes below. Change the UI, rules, schema or
infrastructure to meet the company’s requirements. Run typecheck, the affected
journeys and `rer build`. Use the owner-approved account and settings for
`rer deploy`. After an authorized deployment, run `rer smoke` against that
environment and check the declared job and its cleanup. Use synthetic records
and local mail sinks during development. The owner handles provider sign-in
and payments.

## Take an update

Follow [take-update](https://github.com/runeditrun/agent-harness/blob/main/skills/take-update/SKILL.md)
to merge the release tag and rehearse schema changes on restored data.
For a rer pin move, run `node /path/to/base/foundation/pin-move.mjs --to VERSION`
from the seed root. Review the reported migrations and run the door tests.
Regenerate the edition source lock after the last source or documentation change.

## Agent door and data

Keep the shared [agent door](https://github.com/runeditrun/base/blob/main/modules/agent-door/ADOPTING.md)
and its declared conformance journey current with the rer pin. Enforce live
authority, scoped grants and consent at the server. Require native human
approval when the door declares it. Preserve audit and erasure guarantees.

Keep applied migrations byte-for-byte and put schema changes in new numbered
files. Back up before destructive work and rehearse restore in an empty
destination. Use the product’s signed-in move-in flow to review and reconcile
incoming records. Keep exports private and follow
[backup-and-restore](https://github.com/runeditrun/agent-harness/blob/main/skills/backup-and-restore/SKILL.md).
List new Markdown in `docs/site.json` as a page or GitHub-only file.

<!-- The sections above are Base's, regenerated from Base's foundation/template/AGENTS.md. Everything below is this seed's own and is kept as it is. -->

## Pantry setup and business rules

- Read [ADAPTING.md](ADAPTING.md) and [ONBOARDING.md](ONBOARDING.md). The private
  answers file uses the manifest's field names, including `OWNER_EMAIL`. The
  optional `company` object accepts `name`, `currency`, `timeZone` and
  `billingEmail` for first content. Use an approved public billing address
  for `billingEmail` because it appears on the billing help page.
- Pantry fully supports US businesses. For a business elsewhere, use entity
  type `other`, leave the US state empty, and use the company's supported
  two-decimal currency. The owner reviews accounting details before opening
  the books. Currency locks after posting, and Pantry never converts the books.
  US sales tax, 1099 and W-9, US checks and routing, Gusto and USD Stripe
  retain their US requirements. Extend country-specific workflows as needed.
- The catalogue ID is `pantry` and the archive product ID is
  `just-every/pantry`. Inspect the [MCP surface](docs/agents.md) before
  connecting an agent. Pantry's native staff roles and sibling integration
  scopes each use their existing authorization checks.
- Use native owner/operator authorization in every private server handler.
  Keep secrets in server-only modules. Preserve posting approvals, period locks,
  payment and messaging consent, and archive credential exclusions.
- Preserve applied migrations under `migrations/core/`. Use the signed-in
  move-in path at `/app/import` and reconcile records before posting. Stop writes
  and follow [the backup guide](docs/backup.md) before updating or restoring.
- `CONTRACT.md` owns acceptance wording and evidence. Update it with
  `pnpm contract:write` and check it with `pnpm contract:check`. Stage intended
  files before running `node scripts/edition-authoring/cli.mjs lock`.

Lander-Regenerate: node src/base/contract-docs.mjs write
