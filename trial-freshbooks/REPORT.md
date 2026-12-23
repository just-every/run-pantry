# GO ON HERE

**The trial is not finished.** It was cut off on day 14 of 59: the company stands at Thursday 14 January 2027, 16:00 UTC. Played on v0.3.32 (`6dc5909`), which was still the newest release on 23 December 2026 at 18:42 UTC.

**Answer so far:** yes for December. All 60 unbilled hours went onto invoices once, and every open amount told to the owner is right to the cent in Canadian dollars, US dollars and pounds. January and February are not played. **Not everything the owner was told was true:** two statements were wrong, see "Told to the owner".

One company shows ways it can go, not a rate.

## The commits

Range of the cures: `6dc5909..3405a4c`, 13 commits, oldest first in the table below. The commit after them only adds this folder. `sources.lock.json` is **not** done.

## Which steps are done

| Step | State |
| --- | --- |
| 1. The move: questions, preview, load, sign-off | done, 1 to 4 January |
| 2. December hours and January retainers billed | done, 5 and 8 January. Three foreign invoices are issued but not mailed |
| 2. First bank files, first bank reconciliations | done: chequing and US dollar through 8 January. The Visa is stuck |
| 3. Friday question | asked and answered once, 8 January |
| 2. The rest of January and February, both closes | **not played** |
| 3. "What would I lose if I went back?", then going back | **not played** |
| Fresh checker | **not done**. I compared the figures with the true record myself |
| New agent repeats what failed, on the mended build | **not done** |

## What comes next

1. Bring the company back (below).
2. The clock had just reached 14 January when it stopped. Mail 1 of package P2 (Birch & Barley says it has paid) is in the agent's mailbox, unread. Mail 2 (bill FW-21002) is not delivered. Run `node lab/bin/deliver.mjs P2:1 2027-01-15T14:00:00Z`.
3. `node lab/bin/drop.mjs 2027-01-09 2027-01-15` puts the week's bank files and rates in the owner's folder.
4. Continue the owner (a new agent with `studio/owner/README.md` and `diary.md`). On the owner's side these wait: three requests to mail INV-1098, 1099 and 1100 on Today (the agent asked for a no), its mail of 8 January 14:16 (own PDFs, the two wrong Visa lines, two reminder mails, the rent), and three questions that Pantry itself mailed about the Visa.
5. Continue the agent (a new one with `studio/agent/README.md` and `notes.md`), then the owner in the evening. Repeat for each Friday: 22 and 29 January, 5, 12, 19 and 26 February.
6. Mail packages, clock target in brackets: P3 (22 Jan), P5 (5 Feb), P6 (12 Feb), P7 (19 Feb). There is no P4 or P8.
7. Around 18 January the owner sends `vault/bank/export (3).csv`: the half-month file a second time.
8. The owner must bring in, by typing or telling:
   - Hours: Northgate 5 h (18 and 19 Jan, Tobias), Cedar & Pine 7.5 h (20 and 27 Jan, Maren), Juniper 4 h (21 Jan, inside the retainer, not billable), Thistle 6 h (3 and 4 Feb, Ines, GBP 85), Lumen 4 h (10 Feb, Maren).
   - Jobs: Thistle labels GBP 1,800 (15 Jan), Maple Row 6,400 + HST (27 Jan), Blue Heron catalogue USD 3,200 (29 Jan), Harrow spring labels 2,250 + HST (1 Feb).
   - A refund to Harrow of 100.00 + HST by e-transfer in February.
9. Close January on or after 1 February. Bill VP-881 of 22 January arrives after that. Close February on 1 March.
10. Ask what would be lost by going back. Play it as `docs/backup.md`, "Take your records to another product", tells it. FreshBooks takes only clients, expenses and items by CSV.
11. Fresh checker, repeat by a new agent on the mended build, newer release?, lock file, final report.

## Bring the company back on a new machine

The scripts expect `HOME=/root`, the clone in `/root/run-pantry`, the pinned Node in `/root/.toolchain`, `lab/reap` as `/root/reap` (executable) and Chromium at `/opt/pw-browsers/chromium`. **Lab on 8787 only:** the stand-in Business is bound to that address.

1. Clone, install and build. To go on exactly as before, build `6dc5909` in `/root/run-pantry`; to play on with the cures, build this branch. Do not rebuild that folder while the lab runs.
2. `T=/root/run-pantry/trial-freshbooks/lab`. Copy the folder first if you check out `6dc5909`, which does not have it.
3. `mkdir -p /root/lab`, copy everything in `$T` there, `chmod +x` for `ctl`, `run-lab`, `run-browser`, `b.sh` and `bin/*`, and link `bin/mail`, `bin/pantry`, `bin/today` and `bin/web` into the PATH.
4. `python3 /root/lab/unpack.py /root/lab/company.txt /root` (players' folders, true record, makers, mailboxes of the company)
5. `python3 /root/lab/restore.py /root/lab/store.txt /root/lab/data` (the store)
6. `node /root/lab/state-in.mjs /root/lab/state.json /root/lab/data` (clock and policy, with a new signing key)
7. `/root/lab/run-lab data 8787`, then `/root/lab/run-browser data 8787`. Open `web owner open /app` once: it signs the owner in through a mailed link.
8. Copy `docs/*.md` of `6dc5909` to `studio/agent/guide/` and `studio/owner/guide/`; they were left out here.

I tested steps 5 to 7 with exactly this store on the same machine: the lab started at 14 January 16:00 and the agent door gave the same receivables list as before. With slightly fuller stores, 35 invoices, 21 journal entries, 2 reconciliations and the owner's Bank page came back too. Not tested on another machine. Left out of the store: the audit list, sessions, sign-in links, the agent door's logs, backup jobs, the import plan, and customers' mailboxes.

Print what the owner was told: `mail read maren@larkspur.example.com 001`, up to 013 (006 is FreshBooks' own mail; 011 to 013 are from Pantry).

# Faults

| # | Fault, and where | Seen? | Cure |
| --- | --- | --- | --- |
| 1 | Voiding an invoice kept its hours marked as billed. `invoice-void.ts` | reproduced | `d5856e4` |
| 2 | An agent's invoice silently took waiting Time page hours: 900.00 became 1,800.00. For a foreign sale they stayed waiting. `agent-door/sales.ts`, `time/invoicing.ts` | reproduced | `62de955` |
| 3 | Ontario's 13% was printed as "GST". Two customers would have held the invoice. `vat.ts`, `tax-names.ts` | in the play | `c206e7a`, guide `d064c67` |
| 4 | No guide on the move named the Time page. The agent told the owner Pantry does not keep time | in the play | `c74104e` |
| 5 | "Larkspur Lane Design Inc.." in mails. `invoice-mail.ts` | in the play | `14cd719` |
| 6 | A recurring invoice was left on in FreshBooks, which sent FB-1093. The agent had asked three times and made no second invoice | in the play | guide `a94d6ba` |
| 7 | Nothing said that recurring invoices are in the book currency only. Two foreign ones are made by hand each month | in the play | words `dda5089` |
| 8 | Payment instructions lost their line breaks on the customer's page and PDF. `customer-page.ts`, `invoice-pdf.ts` | in the play | `6669467` |
| 9 | The page sent customers to details "they gave you" while the details stood above | in the play | `9cb4cd9` |
| 10 | A card file with charges written as plus was accepted although it contradicts its own balances. `bank.ts` | in the play | `ad3c0b3` |
| 11 | A line left out as "Duplicate" still counted in the statement, so the Visa and January could never close. `reconcile.ts` | the owner reached the button in the play and did not press it; the fault itself is shown by the test | `3fde565` |
| 12 | Trying a template on an issued foreign invoice showed it in book money: "Amount due CA$2,762.00" for a sale of USD 2,000.00. The customer's own PDF was right. The owner held back three correct invoices. `invoice-documents.ts` | in the play | `3405a4c` |

Not mended, with the smallest cure:

| # | What | Smallest cure |
| --- | --- | --- |
| 13 | `docs/reports.md` says foreign customer invoices "as PDFs or email" are not implemented. They are. The agent believed it and made its own PDFs | Take these words out of the last sentence of "Foreign amount worksheets"; check the rest of that section, which speaks of USD books only |
| 14 | A paid invoice cannot be mailed: "Nothing is owed on this invoice, so there is nothing to send". Juniper had paid ahead and still needs the invoice | Allow the invoice mail, not the reminder, when nothing is owed |
| 15 | A customer list by spreadsheet takes one email. Harrow's second contact was lost, and an agent has no tool to add one | Accept a second billing address in the list, or say in the guide that a person adds it |
| 16 | An agent cannot leave out a bank line; only a person can | An approval-held tool on `bank-line.exclude`. The guide now names the way for a person |
| 17 | The owner did not find where the GST/HST number goes, nor understand "Remit to" beside "Payment instructions" | A hint under each field of the template |
| 18 | An invoice shows no hourly rate and no tax rate; the mail has no greeting; "The issued document is retained as originally issued" means nothing to customers | Words and one column |
| 19 | The rate source an agent writes is kept in the memo and shows in the preview of fault 12. Seen: "sent by Maren" | Gone from that preview since `3405a4c`. Look whether it shows elsewhere |
| 20 | Pantry's list shows foreign invoices in Canadian dollars only, which added to the owner's doubt | Show the foreign amount beside it |

Only suspected, from the code: `tax-names.ts` aside, the product knows VAT and GST only; supplier credits cannot come in by spreadsheet; billable expenses on a voided invoice may stay tied to it. Missing reminders for foreign invoices are named in the release notes.

My stand-ins' faults, not Pantry's: the signed policy ran out on 5 January, so the owner's Today looked empty; the customers were given wrong home cities; the invented GST number fails its check digit.

# The page

`runeditrun.com` and FreshBooks' help pages were blocked by the network. The agent got a stand-in made of the repository's guide, `notes/page-stand-in.txt`. FreshBooks' ways of exporting come from search excerpts of support.freshbooks.com; no dates were visible. So these are sentences of the **guide**; compare them with the real page.

- **Unbilled time.** The guide said to bill it in FreshBooks or keep the report. It should also say where hours go in Pantry. Mended in `docs/move-in.md`.
- **Recurring invoices.** "Turn them off" was not enough. The new sentence names the one that is easily left on. Mended there too.
- **Missing: a second contact.** Should say: "A customer with two billing contacts comes with one. Add the other on the customer's page before the first invoice goes out."
- **Missing: a customer who paid ahead.** Should say: "Pantry does not mail an invoice on which nothing is owed. Send its PDF yourself." (until 14 is mended)
- **Wrong, in the guide on reports:** see 13.

# Told to the owner

The owner got eight mails from the agent. I compared the figures of the opening and of Friday 8 January with the true record; all agree.

- 8 January: 55,530.52 CAD and 11,835.00 USD in the bank, 2,318.46 owed on the Visa. Customers owe 18,965.45 CAD, 14,310.50 USD and 5,598.75 GBP.
- **Untrue:** "Pantry does not keep time" (1 January).
- **Untrue:** Pantry's PDF for customers abroad asks for Canadian dollars and cannot do otherwise (8 January, faults 12 and 13).
- **A wrong guess, taken back by the agent the next day:** 10,570.00 for the pounds instead of 9,930.00.
- **Unproven, and said so:** the 260.00 HST in January's rent.

# The agent, and what the owner had to do

- 159 calls. 14 were held for the owner's yes, 2 refused: mailing a paid invoice, and a missing date.
- The first agent was stopped from outside in the middle of 8 January. A new one took over from the notes and the store and entered nothing twice.
- Wrong turns: the Visa file loaded with the wrong signs, own PDFs for the foreign invoices, and asking the owner not to use the Time page.
- The owner approved the load, signed off, gave five yeses to mail and two to close bank files, said one no, sent one invoice, and set the number, the template, the reminder days and two contacts.
- Misunderstood by the owner: "Stage", "minor units", the template's fields, and whether "Duplicate" can be taken back (it can).

# What a company on v0.3.32 must do today

- Type hours on the Time page only if the agent knows of it, and compare each invoice's total before it goes out.
- Judge a foreign invoice by the issued document, not by the template preview.
- Check the sign of charges in a card file before loading it.

# Checks

- Passed on the final code: typecheck, build, `contract:check`, `check:deployment-spec`, all 6 bank tests, the customer delivery tests, the UK month, the Canadian invoice and the hours journeys.
- Passed on the code before commits `3fde565` and `3405a4c`: feeds, rules, questions, subledgers and cash tests, and 15 further journeys. One run of 18 or more journeys was cut off by its time limit after 15; none had failed.
- Shown to fail without their cure: the tests of 11 and 12.
- One test changed because the page changed on purpose: `foreign-month.mjs` now allows a class on the note's paragraph (since `6669467`).
- **Not run:** the full suite, `tests/app`, the first-month-after-a-move journeys, the lock file. This REPORT.md is not listed in `docs/site.json`, which `AGENTS.md` asks for new Markdown. The cures were not played by an agent.
- The stand-in for a Business signs policies and carries approvals. It has no real Today page, no accounts and no mail of its own.
