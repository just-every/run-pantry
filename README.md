# Pantry

> **[Pantry 0.3.41](https://github.com/just-every/run-pantry/releases/tag/v0.3.41) can close the wrong credit and still show a card payout as booked.**
>
> Pantry 0.3.42 keeps such a refund waiting until the books show which sale, payment and credit it belongs to. It does not repair a refund already matched to the wrong credit. Its independent bookkeeping comparison was stopped and never finished. [Read its notes](CHANGELOG.md#0342--2026-12-27) before you install or update.

Books and close for one service business: a ledger in the business's own currency kept by the owner, a bookkeeper and an outside accountant, fed by your bank, reconciled to statements, closed each month and handed over as an accountant package. Invoices send and follow up; payments match themselves; every report opens to the records behind it, on the cash or accrual basis. Your Business can delegate bookkeeping and choose which actions need review. Local agent tokens prepare proposals for approval. MIT licensed: nothing to buy, no account to create.

**Regions.** Pantry supports US businesses fully today. A business elsewhere chooses its currency at set-up (**Settings → Business details → Currency**; it locks once entries are posted) and keeps its ledger, invoices, bills, reconciliation, reports and close in it. The US legal profile stays US and goes unused outside the US: US entity type and state of organization, state sales tax and nexus, 1099 and W-9, US check printing and bank routing numbers, Gusto payroll, and Stripe card, ACH and autopay (US dollars only). A non-US business sets up its own VAT or GST rates and reads what a period owes; Pantry prepares and files no return. Local payment rails are what your agent adds; see [AGENTS.md](AGENTS.md#regions-and-currency).

Website and guides: [run-pantry.com](https://run-pantry.com) · [docs](https://run-pantry.com/docs) · [Run Pantry](https://run-pantry.com/run).

## Start Pantry on your computer

You need macOS, Linux or Windows with WSL2, and git. One line gets Pantry and starts it:

```sh
curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-pantry
```

This brings its own Node; you do not need to install Node first. `rer` is the Run Edit Run command that installs, starts, backs up and restores Pantry. If you already have Node, you can instead run:

```sh
npx -y @runeditrun/rer dev just-every/run-pantry
```

These commands clone Pantry into a `run-pantry` folder and install it, which can take a few minutes. If you already have a checkout, run `rer dev` from its root so you launch your current branch. If `rer` is missing and you have npm, run `npx -y @runeditrun/rer cli install`, then `export PATH="$HOME/.local/bin:$PATH"` in the shell that will run Pantry. See [pinned tools in restricted environments](RUN-LOCALLY.md#pinned-tools-in-restricted-environments) if the automatic Node or pnpm download fails.

The app stays in the foreground in a terminal and detaches in a non-interactive shell. When it is ready it prints:

- `RER_READY` with the address Pantry answers on, such as `http://127.0.0.1:8787`;
- `RER_OPEN` with a link that opens Pantry signed in as you, the owner. Open it in your browser on the same computer, and treat it like a password.

The first time, confirm the owner on **Finish setup**, and Pantry opens **Overview** with five setup steps: the business, the chart and opening balances, customers and vendors, your bank, and your first close ([Your first month](https://run-pantry.com/docs/first-month)).

For a company installation, pass a `company` object to `rer setup --answers FILE`. Pantry prefills the name and currency for the owner's review. Before the books are set up, Pantry sets the invoice reminder time zone and reply-to address on untouched sending settings. The signed-out home guides customers to their invoice links and shows an approved public billing address if supplied as `company.billingEmail` and it still matches the invoice reply-to. The owner still chooses the accounting details, brings in the chart and balances, and assigns staff access. See the [MCP agent door](docs/agents.md) for Business-authorized discovery.

Stop Pantry with `rer dev --stop`. To start it again, run `cd run-pantry && rer dev`. If the first start says it could not find a free port, run `cd run-pantry && rer dev` again.

If you already have a checkout, including a branch you want to adapt, run
`rer dev` from its root. [Run it locally](RUN-LOCALLY.md) covers installing
the CLI, recovering pinned tool downloads, and starting with a real owner.

## Working with others

Add your bookkeeper and accountant in **Settings → People and permissions**, with their role and grants ([People and roles](https://run-pantry.com/docs/people)). Pantry on your own computer sends no email: to work as another person here, add them (adding records their invitation), then choose your name, **Sign out or switch person → Switch person** and **Sign in as** them, or run `rer dev --as their.email@example.com` ([Work as someone else on your own computer](https://run-pantry.com/docs/people#work-as-someone-else-on-your-own-computer)). To let them sign in from anywhere and to email invoices, [put Pantry online](https://run-pantry.com/docs/hosting) on your own Cloudflare account with `rer deploy`.

## Bank feeds, payroll, Xero and email

Each works through an account of your own with that provider (Plaid, Gusto, Xero, Resend or SendGrid). The card in Pantry says when one is not set up yet and shows where to get the keys and where to put them: [Connections and keys](https://run-pantry.com/docs/connections). Stripe and the AI receipt reader are set up inside Pantry, in **Settings**.

## Back up and restore

```sh
rer dev --stop
rer export --output exports/pantry-books.rer
```

Pantry stores books in D1 and original document and receipt bytes in its document bucket. The archive includes both. Restore it into a fresh clone, or start over in the same folder. See [Back up and restore](https://run-pantry.com/docs/backup).

## For developers

- Adapt a checkout with [the business customization guide](ADAPTING.md). The [Northwind Freight example](examples/northwind-freight/README.md) configures customer invoice branding, a load reference and Net 15 billing.
- What Pantry does and the rules it keeps: [CONTRACT.md](CONTRACT.md); proof of each clause: [ACCEPTANCE.md](ACCEPTANCE.md).
- HTTP and agent commands: [API.md](API.md) and `node scripts/pantry-agent.mjs`. Moving in from QuickBooks Online or Xero: [MOVE-IN.md](MOVE-IN.md). Synthetic example files: [fixtures/](fixtures/README.md).
- Every `rer` command, local data custody, ports and personas: [RUN-LOCALLY.md](RUN-LOCALLY.md). Deployment and operations: [OPERATIONS.md](OPERATIONS.md).
- Tests: `rer run test:pantry` exercises the real Worker and D1. Run `rer verify` to build and run the full suite. To run browser tests separately with the pinned pnpm on PATH, run `rer dev --stop`, `rer build` and `pnpm exec playwright install chromium` before `pnpm run test:app`.
- Built with Hono, TanStack Start, Vite, React and Cloudflare Workers with D1. Source: [just-every/run-pantry](https://github.com/just-every/run-pantry).

### Connect a company agent

Pair Pantry through your Business using the installation owner. Connect the agent to
`/mcp` at the installation origin with a Business-issued credential carrying
`setup:read`. Call `pantry.setup.status` to see which setup steps are complete.
Grant each additional [bookkeeping scope](docs/agents.md) separately. An owner
can allow autonomous work, require review or approval, or block a class of work.
Review the policy and audit trail at `/agents` in an owner session.
