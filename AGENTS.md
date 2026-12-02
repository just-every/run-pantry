# Agent instructions

## Regions and currency

Pantry supports US businesses fully today. Before adapting it, read the business's country and currency:

- **Currency is an installation setting.** Set it at set-up with the business details (`entity.save` with
  `currency`, a two-decimal ISO 4217 code such as `AUD`; **Settings → Business details → Currency** for the
  owner). Every amount renders, exports and is labelled in it. It locks once entries are posted, and Pantry
  never converts the books. `pantry.setup.status` on `/mcp` reports `currency` and `usState`.
- **The US legal profile stays US.** US entity types and state of organization (`state`, empty outside the US),
  state sales tax and nexus, 1099 and W-9, US check printing and bank routing numbers, Gusto payroll, and Stripe
  card, ACH, Terminal and autopay (US dollars only; connecting Stripe is refused for non-USD books). A business
  outside the US chooses entity type `other`, no state, and leaves these unused.
- **What you change for another country.** Set the currency; do not pick a US state or entity type to get past
  set-up. Add the country's own pieces as the business needs them: its sales tax (GST, VAT) codes and returns,
  its bank file formats and its payment provider. Do not relabel US forms as local ones.


## Launch for review

When asked to launch, run or review this app, run this from the checkout root
using the `rer` command:

```sh
rer dev
```

- It installs and sets up a fresh checkout by itself and prints progress; a
  first launch can take several minutes. Give the shell tool at least 10
  minutes. If the tool times out, run the same `rer dev` again: it resumes.
- If the pinned pnpm or Node download fails, follow [the npm fallback](RUN-LOCALLY.md#pinned-tools-in-restricted-environments) and rerun `rer dev` from this checkout.
- If setup claims the owner but cleanup fails in a Linux container, use [the child subreaper recovery](RUN-LOCALLY.md#setup-in-a-linux-container-without-an-init-process).
- Use `rer dev` for routine review and the documented recovery if it fails.
  The automatic local owner needs no email, port, password or answers file
  from the requester.
- Give the owner the `RER_READY` address. `RER_OPEN` is a credential for the
  owner's local browser. Keep it out of shared logs and reports.
- Stop the app with `rer dev --stop`. If a start is refused, the message names
  the cause. For pinned Node or pnpm download failures, see
  [Recover pinned tool downloads](RUN-LOCALLY.md#recover-pinned-tool-downloads).

Without `rer` on PATH, install it once with `npx -y @runeditrun/rer cli install`
or the installer script: `curl -fsSL https://runeditrun.com/install.sh | sh`.
For the current shell, run `export PATH="$HOME/.local/bin:$PATH"` after installing.

## Run it locally

This guide ships with a composed, runnable Pantry edition. To install for a
real owner instead of a review launch, run the verbs yourself from that
edition's checkout root. `rer` runs each verb with this checkout's own pinned
published package (`@runeditrun/rer`).

```sh
rer install
rer setup --owner-email you@example.com
rer dev
```

Commands that run project work select the exact Node version declared by the
project. They use an exact matching installed runtime or a checksum-verified
copy cached at `~/.rer/node/node-vVERSION-PLATFORM-ARCH/`; when needed on
supported platforms, the runner retrieves the official Node release and checks
its SHA-256 against `SHASUMS256.txt`. It does not change global Node installations.
Set `RER_NODE_AUTO=0` to disable automatic selection. If selection is disabled
or acquisition fails, the command reports a repair invocation in this form:
`npm exec --yes --package=node@VERSION -- node SCRIPT VERB --cwd PROJECT`.
Help, check, describe, doctor and stop do not select or acquire Node.

After `RER_READY`, `dev` prints `RER_SIGNED_IN EMAIL` and `RER_OPEN URL`.
Open that URL on this computer, then confirm the owner at `/setup`.
Treat the line as a credential.
`dev --as PERSONA` starts as a persona or signed out. Until first-run
completion is stored durably, app routes send the signed-in owner to `/setup`;
signed-out visitors sign in and return there. Once complete, `/setup` opens the
app or settings. Local runs send no email: invitations and sign-in links are
suppressed until a mail provider is set up.

The saved local port is used; a first setup saves the first free port from 8787. Explicit ports are decimal
integers from 1 through 65535 and must be free; a busy requested port fails
instead of silently moving. Only `127.0.0.1`, `localhost` and `::1` are allowed.
Dev applies the selected host and port to both the listener and runtime bindings;
readiness is bounded and failure stops the owned processes.

Missing non-interactive setup answers exit 3 and name the manifest fields.
Read `rer-setup.json` and pass a private, mode-0600 JSON object keyed by those
names using `rer setup --answers PATH --non-interactive`,
for example `{"OWNER_EMAIL":"owner@example.com"}`. Secret values stay in
private inputs and never go in command arguments. A setup rerun with the saved
owner and origin preserves existing owner/data and exact private settings.
Conflicting saved identity or origin reports an actionable recovery path.
Review reset's exact removal inventory before confirmation; export domain data
first if it should be restored, and import only into an empty destination.

Queue waits report their reason and live position while the command waits. Package mode has no queue status command.

Use the setup prompt instead of `--owner-email` when entering the real owner
mailbox. Open the `RER_OPEN` URL printed by `dev` on this computer; the app opens
signed in as the owner. No email is sent. Stop `dev` with
`rer dev --stop` or Ctrl-C, and stop `preview` with
`rer preview --stop` before build or verification.

```sh
rer verify
rer reset --yes
rer export --output exports/installation.rer
rer import --input exports/installation.rer --yes
rer deploy
rer describe
```

Reset removes declared local data and settings. Import requires an empty
destination and explicit confirmation. Read `RUN-LOCALLY.md` for supported
flags, private state, deployment inputs and remote limitations.

`pnpm typecheck` and `rer verify` use checkout-local, gitignored
`.cache/typecheck.tsbuildinfo`; deleting it forces a full check, while
`rer build` builds the real Worker and assets.

## Work on this foundation

Pantry includes bookkeeping, invoicing and scheduled work on top of
owner/operator auth and D1. Review the existing settings and product workflows
before adding functionality. Start with [the business customization guide](ADAPTING.md)
for invoice branding, fields and defaults. Local runs suppress email.
See the [owner API adaptation examples](docs/adapt-pantry.md) and
[Northwind Freight settings](examples/northwind-freight/README.md).

When adding private HTTP routes or Start functions, reuse native sessions and
enforce authorization in every server function handler, including direct
transport calls; route guards alone are insufficient. Use server-only modules
and dynamic imports inside `createServerFn` handlers so secrets never enter the
client. Consult the pinned Base migration recipe and default-seed reference and
run equivalent direct unauthenticated transport checks.

Keep actual Queue/Cron handlers and named Worker exports in `src/server.ts`
when adding those capabilities. The dispatcher only selects HTTP ownership; it
does not authenticate or catch failures.

`setup` builds, applies migrations, prepares the explicit first owner and
stops its temporary Worker. `dev`
serves actual Vite HMR with the same auth and data. Managed foreground servers
remain active in their first invocation; compatible repeated invocations reuse
the server and exit. Stop before build or verification.

`deploy --dry-run` validates and builds locally without provider requests. Real
owner-account deploy applies declared D1 migrations and checks health. Local
validation does not establish provider acceptance or remote health.

Read `ONBOARDING.md` before changing the edition-owned answer manifest, branding
or installer adapter. Keep `rer-setup.json` as the single setup manifest and
preserve the shared RER command path. The owner may change any source, core
schema, UI, framework or infrastructure. Preserve owner requirements and
applied migration history; choose any integration method and verify the result.
Roll useful implementations and tests into shared source where that supports
their maintenance.

Pinned reference: https://github.com/runeditrun/base/blob/79f61faef682f9d6cdb64e843cfbd3cf02887982/TANSTACK-START-MIGRATION.md
Native-session/runtime evidence: https://github.com/runeditrun/base/tree/79f61faef682f9d6cdb64e843cfbd3cf02887982/default-seed

## Lander-Regenerate

`CONTRACT.md` owns acceptance text, status, evidence and gaps. After changing it,
run `node src/base/contract-docs.mjs write`, then `node src/base/contract-docs.mjs check`.
This regenerates the acceptance record, the homepage claim register and status
summary counts. For any tracked source or documentation change, stage new files
before regenerating the edition source lock with
`node scripts/edition-authoring/cli.mjs lock`. Run its `check` command and
include the updated `sources.lock.json` in the commit.

Lander-Regenerate: node src/base/contract-docs.mjs write
Lander-Regenerate: node scripts/edition-authoring/cli.mjs lock
