# Update Pantry, also over several versions

Go straight from the version you run to the newest one. Do not install the versions between. Two filled synthetic companies went from 0.3.16 and from 0.3.23 to 0.3.31 this way, on a local store: every balance, invoice, bill, document, sign-in, key, link and schedule was kept, and the month after brought the same invoices, reminders, reports and card payments as the old version, each once. The versions since then were tried one step at a time, there and back.

Read this page as it is in the new release while the old one still runs:

```sh
git fetch https://github.com/just-every/run-pantry.git refs/tags/NEW_TAG
git show FETCH_HEAD:UPGRADING.md
```

## Tell the owner first

The agent does the steps below. These are for the owner, and most can be answered before the update:

- **Waiting requests.** Answer or reject every one on the **Agents** page before the update. From 0.3.18 or earlier the update closes those that are left (`approval_unbound`). From a later version a yes given afterwards can run nothing. The agent then asks again with a new key.
- **Invoice mail and reminders.** Whether an agent needs a first yes depends on company policy and the lasting yeses already in force. [Check both before agents restart](#when-pantry-asks).
- **What the agent may do.** An update gives no agent a new permission. The table names the new ones.
- **What sends or charges.** Reminders, scheduled reports, repeating invoices and automatic card payments go on as they were, except that an invoice already due before the customer agreed is no longer charged by itself. An approved invoice mail can still go out once. Mail already accepted by the provider cannot be recalled.
- **When.** Pantry is closed for a few minutes on one computer. Hosted, all old writers stop while the migrations run.
- **Going back.** It is possible, also over the whole jump, and keeps the books. Below 0.3.19 a paired Business has to save its policy again, or its agents stay refused. Below 0.3.20 the notes allow the old version for looking only. Read [Go back](#go-back-over-several-versions) before you say yes.

### When Pantry asks

On **Agents**, check **Agent policy → Sending outside the company**. With a Business, choose **Manage policy in Business**. Check rules for Pantry and for each agent too. A specific rule can decide instead of the general one.

- An explicit **Allow** or **Allow, then review** for sending outside the company lets the agent go ahead without asking, even after **Take back**.
- **Ask first** asks the person named each time. **Block** refuses the request. A lasting yes overrides neither.
- If agents may work alone and no rule names outside sending, Pantry asks unless a lasting yes already covers that kind. **Yes to this one only** covers just that request.

Check invoice mail (`pantry.invoice.send`) separately from starting reminders when an agent records delivery outside Pantry (`pantry.invoice.delivered`). Recording delivery sends no mail itself. The rules above apply to that call only if it would start reminders.

For each action, an address an agent entered is a separate kind until a person sends mail there or approves it. A yes for ordinary customer addresses does not cover that kind.

Reminders after an emailed invoice follow its schedule without a second approval. Neither **Ask first** nor **Take back** stops active reminders. Choose **Pause reminders** on the invoice or turn off **Send reminders for unpaid invoices** for all invoices.

## Steps, in this order

1. Take every row of the table that is newer than your version. Do what it says under **Before the switch**.
2. Pause agents and jobs, stop all writers and back up. `rer export` leaves out sign-ins and private settings, so on one computer also copy `.wrangler/state` and `.dev.vars` to a private place. Hosted, follow [Before an update of a hosted Pantry](docs/backup.md#before-an-update-of-a-hosted-pantry).
3. Rehearse and merge as in [Take an update](AGENTS.md#take-an-update).
4. Switch once, on the same stores. Both commands apply every missing migration in order:
   - on one computer run `rer install`, then `rer setup` with the same owner and address. It keeps the owner and the books, and sets `MAIL_PROVIDER` in `.dev.vars` back to `development`, which sends no mail. If you had changed that setting, set it again before `rer dev`;
   - hosted, commit and run `rer deploy` from the checkout that holds the deployment record.
5. Keep agents and jobs paused while you do what the table says under **After the switch**. Once the owner has finished the checks, resume jobs and agents and let agents list their tools again.
6. Compare with the old version: the trial balance, open invoices and bills, the next date of each schedule, one invoice link, one document, one agent key, and that a sign-in mail still goes out.

| Version | Before the switch | After the switch | Before you go back below it |
| --- | --- | --- | --- |
| [0.3.17](CHANGELOG.md#0317--2026-12-20) | | New: `payables-aging:read` | |
| [0.3.19](CHANGELOG.md#0319--2026-12-21) | Answer every waiting request. The update closes the rest | | See **Business policy** below |
| [0.3.20](CHANGELOG.md#0320--2026-12-21) | | New: `cash-projection:read` | Older versions can leave out an advance and still say that the totals agree |
| [0.3.21](CHANGELOG.md#0321--2026-12-22) | An agent with `receipts:reverse` can now also reverse receipts of an integration | New: `company:record`, `chart:record`, `bank-accounts:record`, `contacts:record`, `invoices:issue`, `credits:issue`, `bills:record`, `bills:waive-document`, `bill-payments:record`, `payables:reverse` | Older versions book a repeated payment again under a new key |
| [0.3.23](CHANGELOG.md#0323--2026-12-22) | | New: `move-in:read`, `move-in:record`, `credits:apply`, `tax-codes:record`, `tax:read`, `invoices:send`, `invoices:void`, `refunds:send`, `reminders:stop` | Finish or remove a staged import. Wait until no refund is pending |
| [0.3.25](CHANGELOG.md#0325--2026-12-22) | Waiting requests keep their short deadline | New: `sales:record`, `payouts:record`, `invoices:delivered` | Settle waiting payout lines and lock the months that are ready: a month with a recorded payout cannot be locked there |
| [0.3.26](CHANGELOG.md#0326--2026-12-22) | | New: `card-sales:read`, `card-sales:propose`, `card-sales:decide` | Answer every card sale that waits, or it is booked twice |
| [0.3.27](CHANGELOG.md#0327--2026-12-22) | | New: `currency:read`, `currency-rates:record`, `currency:revalue`, `costs:read`, `costs:record` | Stop reminders for invoices in another currency |
| [0.3.28](CHANGELOG.md#0328--2026-12-23) | | An agent with `move-in:read` can now compare the move | Lock no month next to card money that came in late in the evening |
| [0.3.29](CHANGELOG.md#0329--2026-12-23) | | Two checks, if the books are not in US dollars or two own accounts load statements. New: `deposits:record`, `deposits:apply` | Finish or remove a staged import. Do not reverse a journal with a tax code there |
| [0.3.30](CHANGELOG.md#0330--2026-12-23) | | Two checks, if you moved in from Xero or pay tax when money moves. New: `recurring:record`, `journals:document` | Pause the drafts you do not want. Do not file a cash-basis tax return there |
| [0.3.31](CHANGELOG.md#0331--2026-12-23) | Answer every waiting request | Check which invoice mails and reminder starts need a yes (see [When Pantry asks](#when-pantry-asks)) | Older versions follow policy for invoice mail without a first yes. They hide lasting yeses, which count again on update. Withdraw `invoices:delivered` before taking back lasting yeses to prevent reminder starts |
| [0.3.32](CHANGELOG.md#0332--2026-12-23) | Answer every waiting request | If you moved in with open items and count tax or profit when money moves, complete the list on **Move in**. Look for documents dated while a schedule was paused | Write down the cash-basis tax figures you need. Resume each paused schedule that should go on. Decide every held `pantry.move_in.split` |
| [0.3.33](CHANGELOG.md#0333--2026-12-23) | Answer every waiting request | Look once at the records its notes list. Check both kinds of approval for addresses agents entered. Automatic payment now starts with invoices due on or after the day the customer agreed | Older versions treat agent-entered addresses like other addresses and hide their separate approvals. Answer each payroll and refund that waits, and each question where an emailed answer waits. Turn automatic payment off for customers with an open invoice from before they agreed. The faults it closes are open there again |
| [0.3.34](CHANGELOG.md#0334--2026-12-24) | Answer every waiting request. Post what you still want to date before the books start, if their first month is locked, or reopen that month | New: `recurring:read`, `deliveries:read`, `bills:read`. Look once at card reader payments, vendor credits by people with a limit, and what was changed in a locked year | Decide every held read of schedules, deliveries or a bill. Record each payment at a card reader. Take the year's files for Xero or QuickBooks: older versions stop on items that moved in open |
| [0.3.35](CHANGELOG.md#0335--2026-12-24) | Answer every waiting request | New: `invoices:draft`, `contacts:read`. Look once at the PDF of the next invoice draft: your own texts now print line by line, with unit price and VAT rate beside them | Issue or discard the invoice drafts that wait, above all those with an order number. Decide every held draft or look up |
| [0.3.36](CHANGELOG.md#0336--2026-12-24) | Answer waiting requests and pause any switch of sales source | Review credits linked to voided invoices for duplicate reductions. Apply unused credits before crediting the rest of an unpaid duplicate | Check credits by hand before voiding. Keep all corrections |
| [0.3.37](CHANGELOG.md#0337--2026-12-24) | Resolve every waiting request and wait for every approval to show an outcome | Before restart, [check for lasting yeses that came back](#check-after-updating-to-0337-or-later). The update leaves them in place | The owner sets **Ask first** or keeps stricter rules. For 0.3.31–0.3.32 or earlier, the owner then withdraws `invoices:delivered` if granted. Only then use **Take back** for every lasting yes. [Recheck after decisions finish and before restart](#before-returning-below-0337) |
| [0.3.38](CHANGELOG.md#0338--2026-12-25) | Answer every waiting request. Note whether agents are already paused or stopped | A Pause or Stop now also holds Pantry's own AI: resume what you paused for the update. If agents were paused or stopped before, read once under **Activity** what Pantry did in that time | The old version ignores Pause and Stop here. To keep its AI off, remove the AI key, turn off question emails and revoke standing permissions |
| [0.3.39](CHANGELOG.md#0339--2026-12-25) | Answer every waiting request | Look once at invoices an agent issued for customers whose hours you type under **Time**, and at voided invoices that held hours or a rebilled expense. Set the company's time zone | An agent's invoice takes waiting hours by itself there, and a void keeps them: use drafts for those customers. Do not change the reminder days |
| [0.3.40](CHANGELOG.md#0340--2026-12-25) | Answer every waiting request | New: `estimates:read`, only for agents that save estimates. Tell your agent which folder is for files to send. Record paid invoices that the customer already has | An invoice paid before its mail was recorded cannot be recorded as delivered there: do not let an agent email it |
| [0.3.41](CHANGELOG.md#0341--2026-12-25) | Answer every waiting request | No new permissions. Have agents put a job or order number in the reference of every invoice. Look once for two open invoices that charge the same job | The old version says nothing when a job was billed before: have agents look for the reference themselves first |
| [0.3.42](CHANGELOG.md#0342--2026-12-27) | Answer every waiting request | No new permissions. Compare earlier payout refunds once with the processor and the shop: the update repairs none. A refund may now wait where it was booked before | Pause payout posting and [read the steps](#before-returning-below-0342). Do not settle waiting payout lines on the older version |

**New** names permissions that an agent gets only when the owner gives them. 0.3.18 needs nothing. 0.3.22 and 0.3.24 were not released.

### Check after updating to 0.3.37 or later

On 0.3.31 through 0.3.36 an earlier approval could finish after **Take back** and restore a lasting yes. The owner should check the following before restarting agents or jobs.

1. Review the effective rules [above](#when-pantry-asks). To require approval each time, set **Ask first** before using **Take back**. Keep stricter rules and existing holds.
2. On **Agents → Goes out without asking you**, take back every unwanted yes. Check both address kinds for each action.
3. Check **Waiting requests**. Taking a yes back leaves them open. **Yes, to this and later ones** grants a new lasting yes. After outstanding decisions finish, recheck the rules and lasting yeses.
4. Check **Deliveries** on each affected invoice. If the outcome is unknown, find out whether the customer got the mail. Do not retry or resend. Check active reminders separately.

Keep any precautionary **Ask first** rule until all four checks are complete.

### Before returning below 0.3.37

The owner should do these steps in order while the newer version still runs.

1. Set **Sending outside the company** to **Ask first** wherever agents could send without asking, including specific rules for Pantry or an agent. Keep stricter rules and holds.
2. For **0.3.31 or 0.3.32** and earlier versions with this grant, withdraw the `invoices:delivered` grant from each agent **before taking back any lasting yes**. **Ask first** alone does not cover reminder starts there. Leave the grant withdrawn.
3. On **Agents → Goes out without asking you**, choose **Take back** for every lasting yes. Resolve waiting requests. For anything you approve, choose **Yes to this one only**. Wait for all decisions to finish, then recheck the list and take back anything that returned.
4. Keep these safeguards on the older version. The fault returns on 0.3.31 through 0.3.36. Use only one-time approvals there. Keep all postings and decisions and never replay work.

### Before returning below 0.3.42

You can run the older source on the same stores. There is no migration to undo.

1. Pause payout posting while 0.3.42 still runs: nobody, person or agent, calls `pantry.payout.record` or `pantry.payout.resolve`. If agents have to work on the older version, withdraw their `payouts:record` grant.
2. Have the bookkeeper list each waiting payout line with its references, reason and amount in clearing. Settle only what the records confirm, and only on 0.3.42.
3. Go back as described below and keep payout posting paused. If Pantry's own Stripe connection books refunds for you, keep jobs paused too.
4. **Do not settle waiting lines on the older version**, by a retry or by choosing a credit. This also applies where a row above tells you to settle waiting payout lines first. The older versions do not read all the evidence a line has kept.
5. Do not expect going back to undo anything. Every journal, credit, refund and match stays. A match made on the older version also stays when you return to 0.3.42.

## Go back over several versions

Go straight back to the version you came from. This was tried from 0.3.31 to 0.3.16 and to 0.3.23 on the same local stores, after new invoices, a customer mail, a repeating draft and a waiting request. The schedules then ran for a month beside 0.3.31 on a copy: the same invoices, mails, reports and card payments, each once, and the same balances.

1. Pause agents and jobs. Do the last column of the table, from the newest row to the first one above your old version. Answer every waiting request. Take back the permissions that the old version does not know.
2. Keep agents and jobs paused, stop the app and back up again. Do not put the older backup back: it lacks everything that happened since.
3. Take the old source, keep the new migrations beside it and commit. The database already holds them, and `rer deploy` refuses a build that lacks one (`changed-or-uncertain-migration-history`):

   ```sh
   git switch -c back-to-old OLD_COMPANY_COMMIT
   git checkout NEW_COMPANY_COMMIT -- migrations/core
   git commit -m "Keep the applied migrations"
   ```

4. Run `rer install`, then `rer setup` or `rer deploy` as in the update. `rer deploy --put-back` refuses when an update brought a migration, and every jump across 0.3.19, 0.3.23, 0.3.29, 0.3.31, 0.3.32 or 0.3.34 does.
5. **Business policy.** Below 0.3.19 Pantry reads the stored policy as another one and refuses every renewal (`policy_stale`). Once it ends, after a few minutes, agents are refused with `policy_unavailable`, until the owner saves the policy again in the Business. If nobody can, run this once on Pantry's database while the old version serves:

   ```sql
   UPDATE agent_door_state SET envelope=json_remove(envelope,'$.receipt_sha256') WHERE id=1
   ```

6. Before restarting agents or jobs, have the owner recheck the effective rules, grants, visible lasting yeses and active reminders on the old version.

Steps 3 and 4 also hold for going back one version when that update brought a migration. The hosted commands were checked against rer's own rules, without a real Cloudflare account. The limits that each section of the changelog names still hold.
