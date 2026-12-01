# Adopt the seed Verify workflow

New foundation compositions and standalone reference exports receive
`.github/workflows/verify.yml` from Base's `export/verify.yml`. Existing editions
own their workflows: copy or merge the template into that path, preserving their
product-specific checks and supported Node and package-manager versions.

The template installs the frozen dependencies, runs the seed's `deps` script to
prepare its declared RER tools, installs Chromium, and runs its real `verify`
script. These package scripts work with both contained and packaged RER. Its application Node
version remains 22.20.0; the pinned checkout and setup-node v7 actions run their
own code on Node 24. Action runtime upgrades do not change application engines.

Edition-owned seeds retain `edition.json`, `sources.lock.json`,
`.edition/sources/` and their pinned `scripts/edition-authoring/` tools. The
workflow runs `node scripts/edition-authoring/cli.mjs check` before installing
dependencies whenever either edition manifest or source lock is present. A
missing counterpart or tool fails the job. Intentional source or workflow edits
require staging new files, inspecting `changes`, and running `lock` locally;
commit the resulting lock and retained snapshots. CI never rewrites the lock.

Technical foundation/reference exports have composition or reference provenance
instead of an edition-owned source lock, so this authoring check becomes active
when they adopt the edition-owned protocol. Read Base's
`edition-authoring/README.md` for that adoption; the workflow does not convert an
existing product or create a source recipe.

The action pins were checked against the official
[checkout v7.0.1 release](https://github.com/actions/checkout/releases/tag/v7.0.1)
and [setup-node v7.1.0 release](https://github.com/actions/setup-node/releases/tag/v7.1.0).
Their pinned `action.yml` files declare `runs.using: node24`.

Pantry partitions verification in `scripts/verify.mjs`: source checks, five API
file groups and eight browser jobs. The long move-in and report suites each get
their own API job; the remaining API files divide across three more jobs. Browser jobs 1–5 divide the literal top-level
journeys in `tests/app/app.test.mjs`; jobs 6–8 divide every other browser test
file. Branch pushes are the only automatic trigger for Verify. A manual run is
available through `workflow_dispatch`. New registrations and matching files
are included automatically, exactly once. Browser jobs use the Worker build from the source job. The
15-minute job limit and final requirement that every shard and restore succeeds
remain unchanged. Refresh the edition lock after an intentional plan change.

`node scripts/test-budget.mjs` counts top-level `node:test` registrations in the
API, browser and restore files selected by `rer-project.json`, including skipped
cases. Local and CI source verification enforce the cap in `test-budget.json`.
Related scenarios share a registration and keep their individual assertions.
Each scenario closes its own worker and browser before the next one starts.

Browser partitions app-3 and app-4 run in separate jobs: their combined successful journeys exhausted the 15-minute job limit during completion. All eight browser partitions and the final requirement that every job succeeds remain unchanged.

Files within each API/browser file group run sequentially. This prevents concurrent test processes from racing their local Worker proxy port reservations; independent jobs remain parallel. Server startup errors fail the job, with no assertion retry.

The shared API and provider-backed browser harnesses hold a loopback listener for `AUTH_ORIGIN` and forward its TCP connections to Miniflare on a separate OS-assigned port. Miniflare starts once with the final authentication origin. Startup failure still fails the test without retrying assertions.

Restore files are distributed across two independent jobs. The backup/fresh-restore/start-over and erasure-fence journeys each create their own full source books and archive. The erasure journey starts from restored source books and resets a populated destination. The required `verify` job waits for both partitions. `pnpm test:restore` runs both locally. Lifecycle timing lines report command names and elapsed time without sign-in links or command output.
