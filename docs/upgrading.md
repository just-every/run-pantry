# Upgrade an adapted Pantry checkout

Keep your business changes in their own commits. Put reusable setup inputs and
business-specific reports in a directory such as `examples/your-business/`.
Saved invoice templates, business settings and staff roles live in the books.
Installation branding from setup lives in `src/branding.json`. Preserve that
file with your source or keep the original branding inputs so you can apply
them again. Keep secrets and archives out of Git.

## Rehearse the source merge

Start from a clean business branch and fetch the source you originally adapted.
Add this remote once if `origin` points at your business copy:

```sh
git remote add upstream https://github.com/just-every/run-pantry.git
git fetch upstream --tags
```

Choose the published release and review the commits and file changes since the
last Pantry revision you adopted. These commands use `v0.3.0` and `v0.3.1`
as an example:

```sh
git log --oneline v0.3.0..v0.3.1
git diff --stat v0.3.0 v0.3.1
git worktree add -b rehearsal/pantry-0.3.1 ../pantry-upgrade HEAD
cd ../pantry-upgrade
git merge --no-commit --no-ff v0.3.1
```

Business files in a separate directory normally merge without changes. Where
both copies edited a file, use `git diff --cc` and `git status` to review the
conflicts. Resolve dependency choices in `package.json` and regenerate the
package lock with the selected pnpm version. Keep existing applied migrations
byte-for-byte. If two new migrations collide, rename your **unapplied**
migration and check the application order. If both conflicting migrations have
already been applied to different books, stop and plan the data migration before
changing history.

For generated conflicts, resolve the inputs first. If `CONTRACT.md` changes,
run `node src/base/contract-docs.mjs write` and `node src/base/contract-docs.mjs check`.
Stage the resolved source, regenerate `sources.lock.json` with
`node scripts/edition-authoring/cli.mjs lock`, run its `check` command,
then stage the regenerated files. Keep both sides of the history in the merge
commit. Record the upstream release and the business source commit used for
the rehearsal.

In the Kettle & Crumb rehearsal, the example files and setup branding merged
from `v0.3.0` to `v0.3.1`. A separate rehearsal that hard-coded the bakery's
name into the app shell at `v0.3.1` conflicted with the next seed change to that
same line. The setup branding file avoided that source edit.

## Rehearse the books upgrade

The seed has an automated in-place migration check for a representative book:
`pnpm run verify:release --from v0.3.0`. This applies current migrations to a
book made by the old tag. Also rehearse with a copy of your own archived books.


1. Stop writes and [export from the working installation](backup.md#export).
   Record its Git revision, keep its private settings separately, and take note
   of a trial balance, one representative document hash and the staff roles.
2. Import that archive in the empty merged checkout before setup. Pantry can
   replay supported additive migrations when the archive's migration history
   matches the destination. If it refuses the old archive, keep it and restore
   into the exact old source revision first. Rehearse the in-place forward
   migration there and take a new backup after it succeeds.
3. Set up the owner with the business's saved branding values. Check the same
   trial balance, invoice data, original bytes and staff workflow. Run the
   touched tests and `rer verify` on the merged source.
4. Back up the working installation again just before the change. On its
   existing checkout, move to the tested merge commit, run `rer install`, then
   rerun `rer setup` with the saved owner and origin to apply migrations. Start
   with `rer dev` and repeat the checks before resuming writes.

If the upgrade fails after migrations, leave the upgraded files and database
available for diagnosis. Recover in a fresh checkout of the recorded
pre-upgrade revision using its pre-upgrade archive and private settings. Test
sign-in and the books before switching people back. Checking out old code over
already-migrated books is not a data rollback.
