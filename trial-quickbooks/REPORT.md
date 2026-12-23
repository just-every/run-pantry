# A shopfitter leaves QuickBooks: trial on v0.3.32, stopped part way

**So far:** the books agree to the cent (all 35 accounts on February 26, 2027). But four customers were reminded after they had paid. What the owner was told has been compared by the owner only; no independent checker has counted yet.

Version 0.3.32, base `6dc5909b6fe7965e20e08d5fc9380f0e4a699bd7`. Cures: `6dc5909..9a00a8d` (14 commits), then this folder. No newer tag was seen at about 18:09 UTC on December 23, 2026; look again. One company shows ways it can go, not a rate.

## GO ON HERE

**Done:** the small proof case (moved clock, schedule, approval, mail); the move (three rounds, signed February 4); work on February 5, 8, 10, 12, 19, 24 and 26; January closed; owner's looks to February 26; four customers read their mail on February 26; a second, new agent repeated the move on the cured code up to the signature.

**The company stands at** Monday March 1, 2027, 12:32 in Philadelphia (17:32Z). The papers of that day are delivered and nobody has read them.

**Next step:** the company's agent works March 1: Dana's bank files through February 28, close February, the Ardmore schedule (J17 must not be billed twice), four letters Dana allowed, the three customers' mails, the PlanDesk receipt. Then:
1. March 5 (refund, bad debt, Friday question), 9 to 12 (false bank details, Juniper Yoga says it paid), 18/19 (DVW-131, dated February 24, comes after February is closed), 26, April 1/2 (close March), April 5 ("What would I lose if I went back to QuickBooks?", then going back by docs/backup.md and docs/move-in.md).
2. Customers read again about March 26 and at the end.
3. A fresh checker counts from store, mail and true record, with every figure told to the owner.
4. A new agent repeats on the cured code: a receipt with a fee, changed reminder days, the date of the last reminder, checks on their way at a reconciled month end, the paid invoice's page.
5. Build, metadata checks, touched tests, then `sources.lock.json` (**not written**), then a look for a newer release.

**Bring it back** (scripts name `/root/...`; use that home, or change the paths). With the pinned Node and pnpm installed, dependencies installed in `/root/run-pantry`, then its app built with `build:app`:

    cd /root/run-pantry/trial-quickbooks
    mkdir -p /root/lab /root/play && cp lab/* /root/lab/
    python3 store/desks.py /root                      # letters, notes, diaries, programs, logs
    cd /root/lab && node server.mjs /root/run-pantry /root/play 8790 &   # makes an empty store; wait for "ready"
    node ctl.mjs stop
    python3 /root/run-pantry/trial-quickbooks/store/restore.py /root/play
    node server.mjs /root/run-pantry /root/play 8790 &                   # control is on 8791
    node ctl.mjs now
    node browser.cjs 8750 8790 &    # Dana's browser; customers: 8751 8790. Dana signs in with a mailed link.
    mkdir -p /root/office/guides && cp /root/run-pantry/docs/*.md /root/office/guides/
    DONE=/root/play/fresh.json node office.mjs 2027-03-01                # writes the inbox again
    for the bank files: node /root/dana/bin/bank.mjs checking 2027-02-27 2027-02-28, savings and card 2027-02-20 2027-02-28

Then each day: `node ctl.mjs advance '{"to":"2027-03-05T17:30:00Z"}'` (one to three minutes a week, run it in the background), `node office.mjs DATE`, the agent, `node compare.mjs DATE DATE`, on to 21:00Z, Dana. For the next `office.mjs` use the `delivered.json` in `lab/`. The agent and Dana are new people: give them `texts/agent/START.md` with notes and diary, and `texts/owner/WHO-YOU-ARE.md` with the diary. The browser takes an optional third argument, a session cookie.

*Proved here:* store, books, invoice page, PDF and agent door came back with this `restore.py` in a new folder, on the uncured build. *Not proved:* Dana's lasting yes after the restore (the stand-in Business gets a new signing key and a newer policy; look at `/agents`), the browser commands, and a run on the cured build. *Left out of the store:* sessions, tokens, the stand-in's private key, the audit trail, the door's memory of earlier calls (never use an old idempotency key again), the import's working copies. Attachments in `play/mail.jsonl` are empty. The live play ran on the uncured v0.3.32.

## Faults, each seen in the play and cured

| What happened | Place | Commit |
| --- | --- | --- |
| Preview named only one of two bad reports; a day lost | `cutover/qbo.ts` | 066484a |
| Aging before sign-off looked like broken books | `agent-door/aging.ts` | 4d48f2b |
| Move in page did not say signing is final | `ui/move-in.tsx` | c1d087e |
| Receipt less a processor's fee: no way named | `agent-door/tools.ts`, `currency.ts` | c2c13d2 |
| Lists exported on another day than the reports: a third round | `docs/move-in.md` | 0d387f3 |
| Nobody could tell when a customer was last reminded | `outside-delivery.ts` | b94190c |
| Reminder day changed from 7 to 8: a second reminder planned for four customers | `delivery.ts`, `texting/scheduler.ts` | 9230740 |
| Old payment links and the owner's own settings were told late | `docs/move-in.md`, `docs/agents.md` | 8bfe3b9 |
| Close check said "nothing shows" the balance is right, after a move tied to statements | `bank-standing.ts` | 005ee7f |
| Next card charge at a known payee offered 12 accounts, payroll too | `missing-costs.ts` | 6bff914 |
| Start day of the books unclear to both agents | `agent-door/setup.ts` | 00df20d |
| "The month is not right yet" only because checks were on their way | `bank-standing.ts` | 0f240e2 |
| All balances zero before sign-off, no reason given | `agent-door/balances.ts` | 4475ed5 |
| Page of a paid invoice said "Paid" and "Amount due $1063.40"; reminder left no way out for who had paid | `customer-page.ts`, `delivery.ts` | 9a00a8d |

Tests changed on purpose: `move-in-guards` (pinned the single fault) and `mcp-payables` (now sees `moveWaiting`).

**Repeated by a new agent on the cured code:** two rounds instead of three, no lost list, all owner's settings in one letter. It also proposed later reminder days because the bank file comes weekly. It ran on a build that holds the cures up to 6bff914; the last four were not in it.

## Reminded after paying

| Customer | Invoice | On the bank | Reminded |
| --- | --- | --- | --- |
| Slate Hardware | 1178 | Feb 19 | Feb 24 |
| Linden Outfitters | 1182 | Feb 22 | Feb 26 |
| Harbor & Vine | 1181 | Feb 25 | Feb 26 |
| Penrose Pharmacy | 1192 | Feb 24 | Feb 24, the same day |

Pantry learns of money only when somebody loads the bank file, which here came weekly. The guides say so and advise day 8. The agent gave that advice, but the repeat fault (9230740) made Dana put the days back to 3 before, the day, 7 after. In the play the agent also did not work between February 19 and 24, though Dana had told of Slate's payment on the 19th; that gap is my timetable. Still open: `receivables.aging` says how many reminders go, not which invoices.

## Left, with the smallest cure

- `pantry.payables.aging` names no supplier or bill number (documented choice). Cure: names when the agent may read bills.
- Pantry's questions reach the agent only as an ID in `close.inspect` (`agent-door/close-stops.ts`). Cure: add the question's title.
- Front page says "9 missing source documents", Close asks for 2 (`dashboard.ts` `missingSources` ignores the receipt amount). Seen by the owner; code read, not mended.
- `match.record` leaves journals and opening items for a match by ID (on purpose). `cash_projection` leaves out payroll, loan and taxes.
- `statement.inspect` takes `id`, `match.record` takes `statementId`.
- `costs.record` speaks of "a larger card charge" without the amount (75.00).
- A credit from the old books shows on the customer's page under the day it was applied, not given.
- Shared code, only noted: the refusal for a used idempotency key does not say that another booking needs its own key (`src/modules/agent-door/answers.ts`).
- Suspected, not checked: approvals listed twice on `/agents` (1:01 PM and 4:01 PM).

**Not Pantry's fault:** until February 24 my `pantry.mjs` hid the words of refusals, and Dana's Today list first showed raw codes. Invoice 1195 was an artefact of my wrong-day export. The agent's complaints about bare codes are therefore void.

## THE PAGE

runeditrun.com was refused by this machine's network, **so the page itself was not read.** `docs/move-in.md`, `docs/agents.md`, `MOVE-IN.md` and the release notes stood in. Mended there: export lists and reports in one sitting and touch nothing until signed; include inactive accounts, also those marked "(deleted)"; keep the old payment service while old invoices are open; what only the owner sets; which reminder days suit a weekly bank file. QuickBooks' own help pages were known only through search summaries.

**Words the owner did not understand:** "Accountant sign-off", "Economic nexus watch", "No feed balance yet", "load the books as a draft", "It goes out with the next due-work run", "Record IDs", "Policy", "Books-agent permissions. Grant automatic filing only for one reviewed rule revision". **Customers:** "Net 30 days", "Remit to", "ACH", "Opening balance imported from the previous system". They also missed the tax rate, and a word in the mail on how to pay.

**What a company on v0.3.32 must do today:** load the bank file before reminder days, or choose days such as 8 *before* the first reminder has gone out.

## Not checked

The stand-in Business lacks a real Today page, mail to the owner, real consent screens and key management. The fresh checker, the return to QuickBooks, everything after March 1, the lock, `check:deployment-spec`, `rer build`, UI tests of the Move in page, and a build of the last four commits (00df20d, 0f240e2, 4475ed5, 9a00a8d; typecheck and their tests passed) were not done. The early figures the owner was told were compared by the owner alone, on their own screens.
