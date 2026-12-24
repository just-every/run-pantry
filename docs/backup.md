Your books live in the folder where you run Pantry. An export is one archive holding the whole book: the ledger, documents byte for byte, reconciliations, close state, approvals and the move-in journal. A hosted Pantry keeps its own books on your Cloudflare account; back those up as in [Back up a hosted Pantry](#back-up-a-hosted-pantry).

## If you already restored into v0.3.4

On that installation, sign in as the owner, open **Agents** at `/agents` and select **Pause agents** now. Confirm the page says **Agents are paused.** Source agent registrations can still hold inherited authority, even after an in-place update. Leave this installation paused throughout recovery and after cutover.

1. Stop writes and back up the **current books**, including work entered since the earlier restore. For local books, stop Pantry and run [the export below](#export). For hosted books, use [the hosted backup](#back-up-a-hosted-pantry). Keep the original installation and the new backup.
2. Restore that backup into a separate, **empty Pantry v0.3.5 installation**. For a local restore, place the archive under `exports/` in the v0.3.5 checkout and run `rer import --input exports/pantry-books.rer --yes` before setup. If you have a later erasure journal, supply it with `--journal`. For hosted books, follow [the fresh hosted restore](#restore-into-a-fresh-hosted-deployment) on v0.3.5. Wait for a successful restore. Pantry checks the archive, posted journal balances and original document hashes before accepting the books.
3. Claim the native owner on the destination. Locally, run `rer setup --owner-email you@example.com` with the destination owner's address, then `rer dev`. For a hosted restore, confirm the native owner claimed during destination provisioning. Sign in at the destination, confirm the company and compare report balances, completed bank reconciliations and original documents with the source. Resolve any difference before granting access.
4. From the Business, pair the destination (`app.pair`) and verify its owner (`app.verify_owner`). On the destination's `/agents` page, use **Manage policy in Business** to apply the company's agent policy. Grant each new agent only the scopes it needs for this installation. Reconcile unfinished requests against native records and audit. Never replay an uncertain execution. If locally paused, select **Resume agents** only on the verified destination.

## Business access after restore

When restoring an older backup, preserve any newer unexpired Business access denials from the source or keep Business access closed until those tokens expire. The erasure journal alone does not establish that a newer denial was restored.

## Export

Stop Pantry so nothing can change during the backup, then export:

```sh
rer dev --stop
rer export --output exports/pantry-books.rer
```

The archive is saved in the `exports` folder, with its checksums inside it: `rer import` checks them before restoring. Copy it somewhere safe, away from this computer. Sign-ins are not part of it: after a restore you set up the owner again. Keys Pantry keeps sealed with this installation's own secret (Stripe, the AI key, Gusto and bank feed connections) only open in this installation, so after a restore into a fresh install, connect them again in Settings and Bank.

To resume Business agent access after restoring, claim the native owner at the destination, pair the Business, apply its policy and authorize new agents there. Source agent registrations are revoked and unfinished agent approvals expire. Saved Business authority stays behind. Match unfinished requests to the original native records and receipts before considering new work. Never replay a claim with an uncertain outcome. Completed decisions remain available for audit. Use Pantry 0.3.5 or later for this behavior when restoring a v0.3.4 archive.

An archive carries invoice templates, customer terms, custom field values and retained PDFs. A restore clears customer invoice links. Send an open invoice from the restored installation to generate a link at its new address.

## Take your records to another product

The archive above is for another Pantry. Another product needs plain files. The owner can download these at any time, also in the middle of a year, and each opens in a spreadsheet:

1. Under **Sales & bills → Customers & vendors**, choose **Download CSV** for names, email addresses and terms.
2. Under **Sales & bills → Invoices**, choose **Download invoice CSV**. It holds the latest 500 invoices and credits. Open an invoice to download its PDF.
3. Under **Reports**, open **General ledger**, set **From** to your first day in Pantry and **To** to the last, and choose **Download CSV** in the report itself. The button at the top of the page, **General ledger CSV**, holds only the month it names. Do the same with **Trial balance**, **Receivables aging** and **Payables aging** for the last day. An [accountant package](/docs/close#hand-over-the-month) holds one month of all of these. The trial balance of the last day is where the other product starts. Add only the invoices and bills still open on that day; the paid ones are history, and entered again they would count twice.
4. Save the receipts and bills you attached, from **Tools → Documents**.

If you go back to the very company you came from, its balances up to your move-in day are still there. Do not enter the closing balances on top of them. Enter what happened since that day, and mark the old invoices and bills as paid that were paid in Pantry, or ask your accountant to bring each account to its closing balance. Then compare the trial balance.

Pantry holds nothing from before your move-in day except its opening balances, so keep the old product's files too. Recurring invoices, reminder days and who gets no reminder are not in these files: write them down. Turn off recurring invoices and reminders in Pantry, and discard invoice drafts that wait, before the other product sends its first invoice. For a closed year and QuickBooks Online or Xero, use the [prepared package](/docs/move-in#export-a-closed-year-to-another-accounting-system).

## Back up a hosted Pantry

`rer export` saves only the books on this computer, and refuses when you name a hosted address. To keep the hosted books, run this in the `run-pantry` folder you deploy from:

```sh
rer run hosted-backup --env-file .env.pantry
```

Add `--environment NAME` if you deployed with one. The command establishes the database's stable erasure-journal identity if this is its first backup, then takes Cloudflare's SQL snapshot and converts it to a private, checksum-verified `.rer` archive. The receipt lists table counts, exclusions, archive hash and content hash. The same Pantry policy as local export removes credentials and disables restored connections and standing consent. Original document bytes travel from the private document bucket, with their D1 custody records and hashes.

Do this before every update, together with [a quick way back](#before-an-update-of-a-hosted-pantry).

Restore the resulting archive with the ordinary `rer import` command below. Supply the latest post-erasure archive with `--journal` when restoring an older backup. This uses ERASURE-001's existing journal fence; a fresh destination without that later journal cannot discover erasures made after its backup.

The command accepts a mode-0600 deploy file or injected `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. It never prints provider diagnostics or credentials. Each default filename contains the full timestamp, and an existing output is refused. A failed conversion retains its private SQL snapshot and names its location. To retry conversion without another provider call:

```sh
node scripts/hosted-archive.mjs --input-sql /path/to/snapshot.sql --output exports/recovered.rer --bucket pantry-production-pantry-documents
```

Only use a snapshot produced after the source installation established its erasure identity. A legacy SQL file without that identity is refused: retain it and take a new backup from the source rather than assigning an unrelated identity.

For an owner-controlled scheduler, run the same command from the exact deployed checkout, with its private deploy file, once per day. Keep the archive directory on encrypted storage outside the deployed database, monitor the command's exit status, and copy successful archives to a separate failure domain. The command returns nonzero on provider or conversion failure and never replaces an earlier archive. Example scheduler command:

```sh
cd ./run-pantry && node scripts/hosted-backup.mjs --env-file ./pantry-deploy.env --environment production
```

New own-account hosted deploys provision a private `PANTRY_BACKUPS` R2 binding. The half-hour Cron starts one complete archive per UTC day. Minute ticks resume an existing snapshot, advancing at most 32 archive parts per tick without starting a new large database snapshot. If erasure invalidates a snapshot, only the next half-hour tick may replace it. A durable lease prevents overlapping ticks from publishing duplicates. Multipart uploads keep memory bounded; failed uploads are aborted. Failed work retries on a later tick, and erasure invalidates an unfinished snapshot before a fresh snapshot is taken. No archive is deleted automatically.

A saved archive job can disappear when an owner erases personal data. The next scheduled tick replaces that missing job with a fresh snapshot through the same erasure fence, finishes the oldest incomplete day, then continues later days. A provider upload failure retains a valid completed snapshot for retry.

The installation's `pt_hosted_backup_runs` table records completion, the object key, content hash and a value-free failure code. Download a completed archive using the owner's Cloudflare R2 tools, then restore it as below. Keep the bucket private. Existing deployments without the binding continue their accounting schedule and need redeployment to enable it. A backup remains in the same Cloudflare account; copy it elsewhere for independent disaster recovery.

Uploaded originals move from transactional D1 staging into verified private R2 objects. Reads retain the existing document permissions and verify stored hashes; erasure queues an empty tombstone so a delayed upload cannot recreate erased bytes. Complete recovery archives contain the objects, custody rows and erasure fence. Retained issued invoice and estimate snapshots remain in D1. A fresh hosted deployment drill and the large-business report timing proof remain OPS-001 work.

## Before an update of a hosted Pantry

The company's agent can do this itself, with the company's own Cloudflare account or, on managed hosting, with the access its Business gives it to this tool's database. Nobody has tried the export on managed hosting yet. Pick a quiet moment: Pantry answers nothing while an export runs. The database is `pantry-production-db`. With `--environment NAME` it is `pantry-NAME-db`, and the buckets below change in the same way. Use your names in every command.

Run them in your `run-pantry` folder. The commands other than `hosted-backup` read `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` from the shell. If both stand in your private deploy file, load it first:

```sh
set -a; . ./.env.pantry; set +a
```

1. Note the quick way back. This prints a restore point. It is not a copy to keep:

   ```sh
   npx wrangler d1 time-travel info pantry-production-db
   ```

2. Take the [hosted backup](#back-up-a-hosted-pantry) with `rer run hosted-backup`. It holds the books and the documents.
3. Only where that command cannot run, for want of access to the document bucket, export the database alone. Put the day in place of `DATE`. The first command gives the database its lasting identity, without which the file cannot be put back. It changes nothing where one exists:

   ```sh
   npx wrangler d1 execute pantry-production-db --remote --command "INSERT OR IGNORE INTO rer_portability_state(id,source_identity) VALUES(1,'$(node -p 'crypto.randomUUID()')')"
   mkdir -p exports
   npx wrangler d1 export pantry-production-db --remote --output exports/DATE.sql
   ```

The export in step 3 leaves out:

- The original documents and receipts in the bucket `pantry-production-pantry-documents`, and the daily archives in `pantry-production-pantry-backups`. Without the first, a restored book has no papers.
- Secrets, such as `SESSION_SECRET`, `SETUP_TOKEN` and the mail and bank keys. Keys sealed with the old `SESSION_SECRET` do not open under another one.

It does hold everything else, sign-ins and customers' addresses included. Keep the file and the download link that Cloudflare prints private, and never commit either.

Put the file back into a new, **empty** installation, never over the one in use. Do not load it with `wrangler d1 execute --file`: once there are records in it, the load stops at the first table that names a later one. Turn it into an archive first. This reads the documents from their bucket, so it needs access to that:

```sh
node scripts/hosted-archive.mjs --input-sql exports/DATE.sql --output exports/DATE.rer --bucket pantry-production-pantry-documents
```

Then restore the archive [into a fresh install](#restore-into-a-fresh-install) or [a fresh hosted deployment](#restore-into-a-fresh-hosted-deployment). This was tried once on local databases, with nine invoices and no documents: the invoices and every ledger line came back.

## Restore into a fresh hosted deployment

Reserve a new hosted environment at the same Pantry revision (use v0.3.5 for the v0.3.4 repair above), apply its normal migrations, and keep its writers and Cron paused during recovery. The destination must contain only its unchanged migration defaults. The restore refuses existing books and never merges or replaces them.

Provision the new environment through `rer deploy` with configured production sign-in mail or an approved Auth SSO installation. Cloudflare resource permissions alone do not configure sign-in. A deployment refused at this prerequisite has no fresh hosted destination to restore into; local or simulated-provider recovery does not establish a hosted drill.

Run from the deployed checkout with its mode-0600 Cloudflare deploy file and a mode-0600 archive:

```sh
node scripts/hosted-restore.mjs --environment recovery --env-file .env.pantry --input exports/pantry-books.rer --journal exports/latest-pantry-books.rer --yes
```

The command also accepts injected `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` instead of a file. It validates the full archive and the optional later journal before remote staging, then uses the same Pantry policy, migration replay and ERASURE-001 fence as local import. A missing later journal is reported explicitly: a fresh destination cannot discover erasures made after the backup on its own. A refused archive publishes no books. Provider diagnostics and document values never enter command errors.

Compare the restored report snapshots, document inventory and original bytes with the source before resuming writers and Cron. Owner sign-ins and provider keys are configured separately. The archive restores the private document objects and their D1 custody records together. It refuses incomplete object inventories and hash mismatches.

## Restore into a fresh install

A restore goes into an installation with no books yet. On the new computer (or in a new folder), get Pantry, put the archive in its `exports` folder, import it, then set up the owner:

```sh
git clone https://github.com/just-every/run-pantry.git
cd run-pantry
mkdir -p exports
cp /path/to/pantry-books.rer exports/
rer import --input exports/pantry-books.rer --yes
rer setup --owner-email you@example.com
rer dev
```

Import before setup: `rer import` installs what Pantry needs by itself. Pantry checks the archive before restoring it and refuses one whose posted entries do not balance. People you invited keep their roles; they sign in again by email.

## Start over in this folder

`rer reset --yes` removes this installation's local data, owner and sessions, and keeps the `exports` folder. Export first, then reset and restore:

```sh
rer dev --stop
rer export --output exports/pantry-books.rer
rer reset --yes
rer import --input exports/pantry-books.rer --yes
rer setup --owner-email you@example.com
rer dev
```

## If a restore is refused

A refused restore changes nothing, and your archive stays where it was.

- **`target_not_empty`**: the folder already holds Pantry books, so the restore would mix two sets of books. Either restore into a fresh install (above), or replace the books here: export them first if you want to keep a copy (`rer export --output exports/books-before-restore.rer`), then `rer reset --yes` and import again.
- **`content_checksum` or `archive_checksum`**: the file was damaged or changed after export. Use another copy.

Do not run `rer setup` in place of a restore that was refused: setup starts a new, empty book. Run it once `rer import` reports `import: complete`.
