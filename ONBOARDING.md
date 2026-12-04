# Foundation setup adapter

First-party setup runs through `rer setup` (set up from nothing with
`npx -y @runeditrun/rer setup just-every/run-pantry`, or without Node with
`curl -fsSL https://runeditrun.com/install.sh | sh -s -- setup just-every/run-pantry`). The public
command's flags, effects, state handling and exits are defined in
`SEED-COMMAND-CONTRACT.md`; use `RUN-LOCALLY.md` for the owner workflow. The
onboarding package supplies the shared lifecycle used by the command adapter.
It is not a separate first-party setup command.

## Edition-owned inputs

The foundation edition owns:

- `rer-setup.json`, the single source of setup fields, groups, defaults,
  managed secrets and ordered setup steps;
- `scripts/installer/local.mjs`, the declarative adapter for actual build,
  migration, start, health, owner, sign-in, deployment and portability behavior;
- `scripts/installer/ui/seed.mjs` and its background artwork, which describe
  the product presentation for setup surfaces;
- `src/branding.json`, which stores the app's actual name and color;
- `src/first-run.json`, which declares the optional first content written by
  `rer setup --answers` from the supplied `company` object.

For customer-facing invoice branding and terms, use the installed app's
[business and invoice template settings](ADAPTING.md). The setup branding
inputs control the installed Lobby and sign-in identity.

The manifest collects application branding, the first owner's email, managed
installation secrets and optional identity-provider settings. The hosted email
group offers RER managed mail, Resend, SendGrid and Cloudflare Email Sending.
Managed hosting assigns the relay URL, sender and private mail credential.
Assisted owners select their provider and supply its verified sender and API
key; Cloudflare additionally needs its account ID. The relay URL is required
only for RER. Local development defaults to suppressed email and needs no mail
credentials. The relay supports single-recipient sign-in and notification
messages; delivery requiring attachments needs a direct provider.

Company name and currency prefill the owner's accounting details. The
company time zone initializes invoice reminders on untouched installations.
Set `company.billingEmail` only with approval to show it on the public billing
help page. Clearing or replacing it in invoicing settings removes it from
that page. An installation can deploy without company content.

Managed secrets stay private. The branding hook writes application values
before the real build; the owner-claim step uses the declared owner and setup
token fields. Keep setup defaults factual and do not infer owner identity or
credentials.

The adapter exports `install` and `commandAdapter`. The command adapter points
to the same root manifest and declares the real internal targets: build,
migrations, Vite development, production preview, verification, owner-account
deployment and local portability. Keep internal targets distinct from public
RER aliases to avoid recursive calls.

## Lifecycle and safety

RER validates answers before effects. Setup preserves an existing owner, data
and exact private settings on reruns; it does not create a second owner or
rotate secrets. It performs the real build and local migrations, prepares the
first owner through operator-auth and stops the temporary Worker before setup
exits. `rer dev` signs the owner in through its `RER_OPEN` link on the
configured loopback origin; no email is sent.

The shared adapter lifecycle captures declared child commands, redacts
credential values from output and private logs, stops owned descendants on
failure or cancellation, and restores private settings after build. Adapter
hooks must use the shared command store for child work, report the actual
health endpoint, and preserve process cleanup. Never pass secrets as command
arguments, print generated values, or add sample providers or mock runtime
fallbacks.

Canonical local durable data is `.wrangler/state`; private settings and
installer records remain outside source control. State selection rejects
symlinks, unsafe overlap and ambiguous prior state. Preserve unclear bytes and
require explicit recovery. Local export/import uses the declared portability
policy, verifies archives and restores atomically into an empty destination.
Every first-party seed verifies a complete local export/import/export round
trip across supported resources. Remote transfer requires complete resource
coverage; unsupported targets fail visibly.

Preserve applied migration history. Make schema changes with forward
migrations and verify transition and recovery for existing data. The edition
owns its real resource names, migration choices, auth behavior, data policy
and deployment inputs. Keep authorization in every private server handler and
keep server-only secrets out of client bundles.

For command flags, reset inventory, transfer exclusions, account credentials,
managed foreground server lifecycle, and verification boundaries, follow
`RUN-LOCALLY.md` and `SEED-COMMAND-CONTRACT.md`. Local checks do not prove
provider delivery or hosted acceptance.
