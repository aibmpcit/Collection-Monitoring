# Database backups

Every payment, photo, action taken and account lives in the MySQL database. Losing the database
volume loses all of it, so backups run automatically and a copy must also be kept **off the server**.

## What runs automatically (Compose deployments)

`compose.dokploy.yaml` and `compose.yaml` include a `backup` service (`database/backup/`):

- It makes a backup **when it starts** (so every deploy leaves a fresh copy) and then **every day at 01:00**
  Philippine time.
- Files are named `collection_monitoring-YYYYMMDD-HHMMSS.sql.gz` and are stored in the `mysql_backups` volume.
- Backups older than **14 days** are deleted, but the newest one is always kept.
- A dump that fails or stops halfway is never kept. The service log says `FAILED` instead.
- `mysqldump --single-transaction` takes a consistent copy without stopping the app.

Optional environment variables: `BACKUP_HOUR` (0–23, default `1`) and `BACKUP_KEEP_DAYS` (default `14`).

Check that it works after deploying. In Dokploy, open the Compose service, then **Logs**, then the `backup`
container. You should see a line like `backup: saved /backups/collection_monitoring-20261221-010000.sql.gz (3.2M)`.
On the server you can also list the files:

```sh
docker exec "$(docker ps -qf name=backup)" ls -lh /backups
```

## Keep a copy off the server (required)

Backups on the same server are lost with the server. Copy them to S3-compatible storage
(Cloudflare R2, Backblaze B2, AWS S3, Wasabi, …):

1. In Dokploy, open **Settings**, then **S3 Destinations**, and add the bucket. Use a bucket that only
   this app uses, and keep its keys in Dokploy, not in Git.
2. **Compose deployment:** open the Compose service, then **Volume Backups**. Back up the `mysql_backups`
   volume daily (for example at 02:00, after the 01:00 dump) to that destination.
3. **Application deployment with a Dokploy MySQL database** (`docs/DOKPLOY-APPLICATION.md`): the `backup`
   service is not used there. Open the MySQL database service, then **Backups**, and add a daily schedule
   to the S3 destination.
4. Set a retention period on the bucket, for example 90 days.

## Restore

Restore into a **test database first**, check it, and only then replace the live data.

1. Pick a backup file and copy it out of the volume:

   ```sh
   docker cp "$(docker ps -qf name=backup)":/backups/collection_monitoring-20261221-010000.sql.gz .
   ```

2. Restore it into a scratch database and check the numbers. Run this with the root password from the
   Dokploy environment; the shell prompts for it.

   ```sh
   DB=$(docker ps -qf name=db)
   docker exec -i "$DB" mysql -uroot -p -e "CREATE DATABASE restore_check"
   gzip -dc collection_monitoring-20261221-010000.sql.gz | docker exec -i "$DB" mysql -uroot -p restore_check
   docker exec -i "$DB" mysql -uroot -p -e "SELECT COUNT(*) FROM restore_check.loans; SELECT COUNT(*) FROM restore_check.collections"
   ```

3. To replace the live data, stop the `app` container first, so nothing is written during the restore:

   ```sh
   gzip -dc collection_monitoring-20261221-010000.sql.gz | docker exec -i "$DB" mysql -uroot -p collection_monitoring
   ```

   Then start `app` again and drop `restore_check`.

## Test a restore every month

A backup that has never been restored is only a hope. Once a month, restore the latest off-server copy
into `restore_check` (step 2) and compare the loan and payment counts with the live screens.
