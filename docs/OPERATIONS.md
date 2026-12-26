# Personal release operations

## Start and migrate

From the repository root, start PostgreSQL, apply the checked-in migrations, and start the app. The [local setup in the README](../README.md#local-development) also covers Docker-only operation and first-time Google sign-in.

```powershell
npm ci
npm run setup:local
docker compose up -d --wait db
npm run db:migrate
npm run dev
```

Open [Prudelo](http://localhost:5173). Check [API readiness](http://localhost:3001/api/ready) if sign-in fails after an update. Before migrating a personal database, stop the API and take an encrypted backup. Apply migrations before restarting the API.

## Export and retention

Use **Settings → Export your data** for a readable JSON export. Store it privately because the downloaded file contains financial records. The export is for inspection and portability. Use the encrypted PostgreSQL archive for a restore.

Choose retention for chat and email excerpts in Settings. A practical starting point is 30 days for chat and 90 days for excerpts. Saving a duration clears older content immediately. Cleanup also runs at startup and hourly while the API is running. Deleting chat history preserves ledger records and Review proposals. Deleting workspace data removes the local ledger, reviews, Gmail connection and sessions and returns you to setup. The app keeps the Google owner binding and AI usage records so that deletion preserves ownership and the monthly spending gate. If you want to revoke Gmail access at Google, disconnect Gmail before deleting the workspace or remove the grant from your Google Account.

Exports and older backups can still contain data removed from the app. Review those copies if you need to remove the same data there.

## Make a weekly encrypted backup

Use Docker and a desktop GnuPG installation with its passphrase prompt available. On Windows, [Gpg4win](https://www.gpg4win.org/) supplies `gpg.exe`. Put it on `PATH` or set `PRUDELO_GPG` to the full executable path. Wait for any manual Gmail sync to finish before taking a routine backup.

```powershell
$db = docker compose ps -q db
$activeDatabase = 'prudelo' # Use the database name from your running app's configuration.
$backup = Join-Path 'D:\Private Backups' ('prudelo-{0}.gpg' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
node scripts/database-backup.mjs backup $db $backup $activeDatabase
```

Choose an existing private directory outside the repository and enter a strong backup passphrase in the GnuPG prompt. Keep the passphrase separately in your password manager. Keep a separate secure copy of `.env` or the configuration secrets needed to restart, including `TOKEN_ENCRYPTION_KEY` if you intend to reuse stored Gmail credentials. The archive contains PostgreSQL data and migration history. It excludes login sessions and `.env`. The helper holds the archive in memory and supports up to 256 MiB per command. [PostgreSQL pg_dump reference](https://www.postgresql.org/docs/17/app-pgdump.html) [GnuPG documentation](https://www.gnupg.org/documentation/manuals/gnupg/Operational-GPG-Commands.html)

## Restore into a fresh database

Restore only a backup you trust. Keep the running app pointed at its current database during a drill. Use a new database name each time. The helper decrypts and verifies the archive before creating the destination, then restores in a single PostgreSQL transaction. If PostgreSQL rejects the restore, the newly created database stays empty. [PostgreSQL pg_restore reference](https://www.postgresql.org/docs/17/app-pgrestore.html)

```powershell
$db = docker compose ps -q db
$restored = 'prudelo_restore_20261226'
node scripts/database-backup.mjs restore $db $backup $restored
docker exec $db sh -c 'exec psql -U "$POSTGRES_USER" -d "$1"' sh $restored
```

In `psql`, check the migration count, number of posted transactions, and net spending in centavos against the backup date. Check a linked transaction and its movements by ID if you have the source available. A restored database has an empty sessions table, so the owner signs in again.

```sql
SELECT count(*) FROM drizzle.__drizzle_migrations;
SELECT count(*), coalesce(sum(expense_centavos), 0)
FROM transactions WHERE voided_at IS NULL;
SELECT count(*) FROM sessions;
```

To switch over after validation, stop the API. Set `DATABASE_URL` to the new database for host operation. For full Compose operation, also update `POSTGRES_DB` so Compose targets the restored database. Keep the original database available until you have verified startup, balances, Review, and obligations. Apply any later checked-in migrations with the restored database selected. For the first inspection, set `AI_ENABLED=false` and leave `TOKEN_ENCRYPTION_KEY` blank in the restored configuration to prevent external processing. The restored application usage ledger reflects its backup date. Reconcile current-month provider usage before re-enabling AI.

## Reconnect Gmail

1. In **Gmail**, choose **Reconnect Gmail** when prompted. After a restore, you can choose **Disconnect Gmail** first to clear the restored credential and cancel outstanding local sync work, then choose **Connect Gmail**. Connecting grants read-only access separately from Google sign-in.
2. Use the same Google owner account, confirm the user-created label, start date, and default account, then start a small manual sync. Compare each draft with its source notification before approving it.
3. If accounts or dates are missing, or a format is unsupported, finish the editable draft in **Review**. Run sync again on the same small set to confirm that existing message IDs are deduplicated.

| Provider           | Available validation                           |
| ------------------ | ---------------------------------------------- |
| BPI                | Source-derived sanitized notification fixtures |
| MariBank           | Source-derived sanitized notification fixtures |
| Maya, GCash, Atome | Awaiting source-derived sanitized samples      |

## Check AI usage and finish the weekly workflow

In **Gmail**, check the UTC month's reserved or used amount and uncertain reservations. Compare it with the same project and month in the [OpenAI Usage Dashboard](https://platform.openai.com/usage). Confirm that the project hard limit is enabled below the US$10 total ceiling and that the application allowance remains US$5 unless you deliberately set it lower. Leave headroom for enforcement delay and compare recent requests against the configured model's rates. [OpenAI project spending controls](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform)

Complete one ordinary week with your own data. Record an expense and a transfer, import from your chosen Gmail label, reconcile each imported draft against its email, and review balances, budget, and obligations. Note unsupported formats and any missing details. If you use Chat, review its proposed change before approving it. Make an encrypted backup and restore it into a fresh database to finish your release check.
