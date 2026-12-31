# Deployment and operations runbook (Milestones 12a to 12h)

MBoard runs for the owner on one netcup VPS with Docker Compose: Caddy (HTTPS), the web, the worker, PostgreSQL and a backup job (ADR-026). Images are built by GitHub Actions for a release tag and pulled by the server; the server never builds. Backups go encrypted (restic) to Backblaze B2; Healthchecks.io alerts when a backup or the worker stops. This page is the owner's step-by-step guide: the PC steps are for Windows PowerShell with the built-in OpenSSH client, the server steps for Ubuntu 24.04. Replace values in `<angle brackets>`.

Live at `https://mboard.ee` since 21 Dec 2026. Which version is live is in [PROGRESS.md](PROGRESS.md) only. The hosting changed from the planned OVHcloud VPS-1, which was sold out, to a netcup VPS 500 G12.5 (ADR-026, amendment of 21 Dec 2026).

Nothing secret is ever committed: the repository is public. Production settings live only in `/opt/mboard/.env.production` on the server and in your password manager.

## What to keep where

| What | Where | If it is lost |
| --- | --- | --- |
| The restic password (shown once by the settings generator) | Password manager | **The backups can't be read by anyone.** |
| The whole `.env.production` (database passwords, auth secrets, the production BMW keyring, B2 and Resend keys) | Server (`/opt/mboard/.env.production`, mode 0600) and the password manager | BMW keyring: reconnect BMW from Settings. Other values: generate new ones and update the services. |
| The SSH private key | Your PC (`%USERPROFILE%\.ssh\id_ed25519`) and the password manager | Use netcup's Server Control Panel (console or rescue system) to add a new key. |
| Server sudo password, netcup, zone.ee, Resend, Backblaze, Healthchecks and GitHub logins | Password manager | Each provider's account recovery. |
| Your two-factor backup codes (M12b) | The password manager or on paper — not only on the phone | Sign in with a backup code; without one, see "Lost phone". |

The development keyring in your PC's `.env.local` is never copied to the server; production has its own.

**Never change `BETTER_AUTH_SECRET` casually.** Besides signing everyone out, it makes every stored two-factor secret and backup code unreadable: every account with two-factor sign-in then needs `reset-two-factor` (see "Lost phone") and sets it up again.

## 1. Before you start (PC)

1. Make an SSH key if you don't have one, and show its public half:

   ```powershell
   ssh-keygen -t ed25519 -C "mboard-owner"
   Get-Content $env:USERPROFILE\.ssh\id_ed25519.pub
   ```

2. Order a **netcup VPS 500 G12.5** (2 vCore, 4 GB RAM, 64 GB SSD, monthly contract; the planned OVHcloud VPS-1 was sold out). In netcup's Server Control Panel (SCP) install the **Ubuntu 24.04** image and add the public key above for `root`. Note the server's IPv4 address. The SCP also has the server's console and a rescue system, for when SSH doesn't work.

## 2. First login and a sudo user (server)

1. The first login is as `root` with your key; update and create your own user `owner`:

   ```powershell
   ssh root@<server-ip>
   ```

   ```bash
   apt update && apt full-upgrade -y
   adduser --gecos "" owner          # choose a sudo password; store it in the password manager
   usermod -aG sudo owner
   install -d -m 700 -o owner -g owner /home/owner/.ssh
   install -m 600 -o owner -g owner /root/.ssh/authorized_keys /home/owner/.ssh/authorized_keys
   ```

2. Key-only SSH and no root login:

   ```bash
   sudo tee /etc/ssh/sshd_config.d/10-mboard.conf >/dev/null <<'EOF'
   PasswordAuthentication no
   KbdInteractiveAuthentication no
   PermitRootLogin no
   AllowUsers owner
   EOF
   sudo sshd -t && sudo systemctl reload ssh
   ```

3. **In a second PowerShell window**, check that `ssh owner@<server-ip>` works (and `sudo -v` asks for your password) before you close the first one. From now on use `owner`; root can't log in any more.

## 3. Firewall and automatic updates (server)

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable

sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades       # answer Yes
echo 'Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";' | sudo tee /etc/apt/apt.conf.d/52mboard-reboot
```

Docker publishes container ports past ufw; that is why only Caddy publishes any (80 and 443). The reboot time is after the 02:10 backup; every service restarts by itself (`restart: unless-stopped`).

## 4. Docker Engine and Compose (server)

From Docker's own repository:

```bash
sudo apt install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker owner
exit
```

Log in again (`ssh owner@<server-ip>`) and check `docker compose version`.

## 5. The read-only clone (server)

```bash
sudo install -d -o owner -g owner /opt/mboard
git clone https://github.com/karljoepere/MBoard.git /opt/mboard
cd /opt/mboard
```

The clone uses HTTPS without credentials, so the server can't push. Never edit files here: the deploy refuses a clone with local changes.

## 6. DNS at zone.ee

Create an **A record** `mboard.ee` → `<server-ip>`. Optionally an A record `www.mboard.ee` → `<server-ip>`; then set `MBOARD_WWW_REDIRECT=on` in step 10 (Caddy only requests a `www` certificate when it is on, and it fails without the record).

Don't add an AAAA (IPv6) record: the stack's network is IPv4-only, so IPv6 visitors would reach Caddy through Docker's proxy with one shared internal address, and all of them would share one sign-in rate-limit bucket.

## 7. Email: Resend

1. Resend → Domains → Add `mboard.ee` (region EU). Add the DNS records Resend shows at zone.ee (SPF and MX on `send.mboard.ee`, the DKIM TXT record) and a DMARC record: TXT `_dmarc.mboard.ee` = `v=DMARC1; p=none;` (tighten to `p=quarantine` once mail flows). Wait for "Verified".
2. In the domain's settings, turn **open tracking and click tracking off**. MBoard's emails contain one link and no images; tracking would rewrite the link.
3. API Keys → Create, permission **Sending access**, domain `mboard.ee`. Copy the key for step 10.

The free plan allows 3,000 emails a month and 100 a day; MBoard limits its own emails so that they fit into 100 a day (ADR-031):

| Email | Limit |
| --- | --- |
| Password reset | 3 an hour per person, 30 a day in total |
| Verification email, sent again | 3 an hour per person, 30 a day in total |
| Reminders | 1 a day per person |
| Reminder preview | 3 a day per person |
| First verification email | one per registration, which needs an invitation |

Resets and repeated verifications use at most 60, so at least 40 are left for the rest.

## 8. Backups: Backblaze B2

1. Create the Backblaze account with region **EU Central** (the region is chosen at sign-up).
2. Buckets → Create: a unique private name such as `mboard-backups-<random>`, Files **Private**, Object Lock off. In its Lifecycle Settings choose **Keep only the last version of the file** (restic deletes old data itself; otherwise deleted data stays billed). Note the bucket's **S3 endpoint**, e.g. `s3.eu-central-003.backblazeb2.com`.
3. Application Keys → Add: access to this bucket only, **Read and Write**. Copy the keyID and applicationKey for step 10.
4. For your PC, a second key for the same bucket, **Read Only**: the restore drills and the off-server copy use only this one ("Every 3 months"). Keep it in the password manager too.

## 9. Alerts: Healthchecks.io

Create three checks with email notifications:

- **mboard-backup** — period 1 day, grace 2 hours. The backup pings it after each success and `/fail` after a failure.
- **mboard-worker** — period 5 minutes, grace 5 minutes. The worker pings it every minute, only while its loop runs and the website's health check answers.
- **mboard-data** (since `v0.17.0`) — period 1 hour, grace 2 hours. The worker checks every hour whether BMW data still arrives and whether the reminder emails go out. It pings the check when all is well and `/fail` when not ("BMW stopped sending data" below).

Copy the ping URLs (`https://hc-ping.com/<uuid>`).

## 10. Production settings (server)

```bash
cd /opt/mboard
scripts/generate-production-env.sh
```

It asks for the domain, whether to redirect `www.<domain>` too (answer `on` only when its A record from step 6 exists), your email (the only account that may connect BMW), the Resend key, the B2 bucket, endpoint and key, the three Healthchecks URLs (the one for data may stay empty) and, if you have them, the BMW CarData client ID and streaming username. It generates every password and secret, writes `.env.production` with mode 0600 and refuses to overwrite an existing file. **It shows the restic password once: store it in the password manager now,** then copy the whole file there too (`cat .env.production`, select, copy; close the terminal afterwards). Personal BMW stays off (`BMW_PROVIDER=mock`) until step 16. `infra/production.env.example` lists every setting with placeholders.

## 11. Release images (owner, after the merge)

1. Tag the merged commit and push the tag; GitHub Actions ("Images") builds and pushes `ghcr.io/karljoepere/mboard-web`, `-worker` and `-tools` with that tag:

   ```powershell
   git switch main; git pull
   git tag <version>
   git push origin <version>
   ```

2. After the first push only: GitHub → your profile → Packages → for each of `mboard-web`, `mboard-worker` and `mboard-tools`: Package settings → Change visibility → **Public** (the server pulls without credentials).

## 12. First deploy (server)

```bash
cd /opt/mboard
scripts/deploy.sh <version>
scripts/mboard-compose.sh run --rm tools init-repository
```

`deploy.sh` verifies the tag, checks it out (detached), pulls the new images, backs up with the running version (skipped on the first deploy), switches to the new version, applies migrations, starts everything, waits for the health checks, reloads Caddy's configuration, checks for 20 seconds that the worker and the backup service keep running, and removes MBoard images older than the previous version. If the pull or the backup fails, nothing has changed (the running version stays live, and the clone goes back to its files); just run it again. At the end, and also when it fails after the backup, it prints the snapshot it took and the rollback command. Until step 13 there is no account, so there is nothing to back up: a backup then stops with `empty_database`, and a second deploy goes on without one. Caddy gets the Let's Encrypt certificate in the first minute. Check `https://mboard.ee/api/health` shows `{"status":"ok"}`. `scripts/mboard-compose.sh` is `docker compose` with the production settings and the deployed version.

## 13. Move your data (initial transfer)

**On your PC** (Docker Desktop, the repository folder, the development database running with `pnpm db:up`, the dev server and worker stopped):

1. Create `.env.ops` in the repository folder (git-ignored) from the password manager, with the read-write B2 key:

   ```text
   RESTIC_REPOSITORY=s3:https://<b2-endpoint>/<bucket>/mboard
   RESTIC_PASSWORD=<restic password>
   AWS_ACCESS_KEY_ID=<B2 keyID>
   AWS_SECRET_ACCESS_KEY=<B2 applicationKey>
   ```

2. Upload `mboard_dev` and `.mboard-storage` as a `transfer` snapshot. The container reads only the two migrator lines of `.env.local` itself and changes nothing locally:

   ```powershell
   docker run --rm --network mboard_default --env-file .env.ops `
     -v "${PWD}\.env.local:/run/mboard/dev.env:ro" `
     -v "${PWD}\.mboard-storage:/var/lib/mboard/storage:ro" `
     ghcr.io/karljoepere/mboard-tools:<version> transfer-export
   ```

   It prints the row counts and "Transfer snapshot <id> uploaded".

**On the server:**

```bash
cd /opt/mboard
scripts/mboard-compose.sh stop web worker
scripts/mboard-compose.sh run --rm tools initial-transfer
scripts/mboard-compose.sh up -d --wait
scripts/mboard-compose.sh run --rm tools backup
```

`initial-transfer` refuses if production already has an account or a stored file, or while the web or worker is connected. It restores the snapshot, compares every table's row count and the checksums of the main tables with the dump, copies the files, applies migrations, then removes every session, captured development email and unconsumed verification, password-reset and invitation token, and turns two-factor sign-in off for every account (its secrets belong to the old environment; turn it on again afterwards). It then verifies the files and prints the counts. Compare them with the counts the PC printed.

After this, `mboard_dev` stays frozen: don't use it for real records any more.

## 14. Sign in and check Administration

Sign in at `https://mboard.ee` with your usual email and password (everyone was signed out by the transfer). Settings → Administration → Health should show: Email **Resend**, Backups "Last backup <date> · <size>", Worker "Running · seen … ago" with the version, Database at the newest migration. Install the app on your phone (see "App icon and installation" below).

## 15. Turn BMW off locally for good (PC)

In your local `.env.local` set `BMW_PROVIDER=mock` and `BMW_PERSONAL_ENABLED=false`, and never start the local worker with personal mode again. Your PC must not connect to BMW after the move (ADR-026).

## 16. Reconnect BMW from production (separate owner action)

Only when you decide to:

1. On the server, edit `.env.production`: `BMW_PROVIDER=personal`, `BMW_PERSONAL_ENABLED=true`; check `BMW_PERSONAL_CLIENT_ID`, `BMW_STREAMING_USERNAME` and `BMW_ALLOWED_OWNER_EMAIL`. Then `scripts/mboard-compose.sh up -d --wait`.
2. Settings → BMW CarData → connect and confirm on BMW's page. The transferred, disconnected link is re-authorized with the production keyring; history stays. No SQL is needed.

## 17. First restore drill on your PC

Do "Every 3 months: restore drill, then off-server copy" (below) once now. On the server the drill alone is `scripts/mboard-compose.sh run --rm tools restore-drill --cleanup`.

## 18. Turn on HSTS

When `https://mboard.ee` has worked for a few days (including a certificate renewal check: `scripts/mboard-compose.sh logs caddy | grep -i error` is empty), set `MBOARD_HSTS=on` in `.env.production` and run `scripts/mboard-compose.sh up -d caddy`. Check with `curl -sI https://mboard.ee | grep -i strict-transport-security`. Browsers then refuse plain HTTP for a year, also for subdomains; there is no preload.

## Deploy the next version

1. Merge, and wait until CI is green **on `main`**: the "Images" workflow refuses a commit that isn't on `main` or whose CI run didn't succeed. If you tagged too early, wait for CI and choose "Re-run all jobs" there.
2. On your PC, tag the merged commit with the next version: `git switch main; git pull; git tag <new version>; git push origin <new version>`. Wait for "Images".
3. On the server: `cd /opt/mboard && scripts/deploy.sh <new version>`. Read the release's notes first, also for a migration.
4. Note the last lines: the snapshot and the rollback command. They stay in `.env.rollback` on the server too, until the next deploy.

### Before deploying `v0.20.0` (once)

Nothing to add to `.env.production`, Healthchecks or Resend. Deploy as above. The release has a migration (`0027`, one column), so going back means `scripts/rollback.sh` with the command the deploy prints. After going back, an own car picture is still shown, but mirrored.

**After the deploy, with your connected car almost nothing looks different:**

- Overview: the same picture as before, and no "Update" in the odometer card.
- Add refuel has no odometer field. Close it again.
- My Garage › Odometer history: a three-dot button per reading instead of "Wrong reading". Open one and close it again.
- Factory Specification still has "Import BMW archive (XML)" and now also "Add several" at the option codes.
- Settings › BMW CarData says "Connected. Live updates are on." You don't sign in to BMW again.
- `scripts/mboard-compose.sh logs --since 10m web worker` has no `error` line.

### Before deploying `v0.19.0` (once)

Nothing to add to `.env.production`, Healthchecks or Resend. Deploy as above. The release has a migration (`0026`), so going back means `scripts/rollback.sh` with the command the deploy prints. Open pages from before the deploy can't save an edit: reload them once.

**After the deploy:**

- My Garage › Odometer history: look for a reading that is wrong or says "Needs chronological review". A wrong one can be marked there (from `v0.20.0` with "Mark as wrong" in the reading's three-dot menu). Marking one also accepts the later readings that fit again.
- The Overview shows the same odometer as before the deploy.
- Settings › BMW CarData says "Connected. Live updates are on." You don't sign in to BMW again.
- On your iPhone: sign in, open Add refuel and close it, open a gallery photo and close it.
- `scripts/mboard-compose.sh logs --since 10m web worker` has no `error` line.

### Before deploying `v0.18.0` (once)

Nothing to add to `.env.production`, Healthchecks or Resend. Deploy as above. The release has a migration (`0025`), so going back means `scripts/rollback.sh` with the command the deploy prints. Sessions stay; only one that began more than 90 days ago has to sign in again.

**After the deploy:**

- Sign out and in again with two-factor.
- On the sign-in page, "Forgot password?" with your own address says "Check your inbox. The link works for one hour.", and the email arrives. You don't have to use the link.
- Settings › Administration › Users shows you as "Admitted", without a button to withdraw your own access.
- An open guest link still opens in a private window.
- `scripts/mboard-compose.sh logs --since 10m web worker` has no `error` line.

### Before deploying `v0.17.0` (once)

The new `mboard-data` check has to exist first; without it the worker runs but its alarm reaches nobody.

1. Healthchecks → **Add Check**: name `mboard-data`, schedule "Simple", period **1 hour**, grace **2 hours**. Under "Notification Methods" your email must be on, as for the other two.
2. Copy its ping URL (`https://hc-ping.com/<uuid>`).
3. On the server: `nano /opt/mboard/.env.production` and add one line (own value, no spaces, no quotes):

   ```bash
   HEALTHCHECKS_DATA_URL=https://hc-ping.com/<uuid>
   ```

4. Add the same line to the copy of the file in Bitwarden.
5. Deploy as above. The release has a migration (`0024`), so going back means `scripts/rollback.sh` with the command the deploy prints.

**After the deploy,** within about three minutes:

- `mboard-data` is green in Healthchecks ("last ping" just now).
- Settings › BMW CarData says "Connected. Live updates are on." The worker waits 65 seconds after the old connection before it opens the new one, so "starting" or "interrupted" for a minute or two is normal. You don't sign in to BMW again.
- Settings › Administration › Health has the line "Data alarm: OK · checked …".
- `scripts/mboard-compose.sh logs --since 10m worker` has `mqtt_subscription_succeeded` and `data_alarm_ok`.

## Roll back

- **No migration since the previous version** (the release's notes say so): `scripts/deploy.sh <previous version>`. Nothing is lost.
- **A migration ran:** the old version may not work with the new schema. Run the command the deploy printed and type `RESTORE mboard` when it asks:

  ```bash
  scripts/rollback.sh <previous version> <snapshot id>
  ```

  It stops the web, the worker and the backup service, restores the backup that the deploy took **with the previous version's own tools image** (so the newer migration is not applied again), switches to that version, starts it and prints the versions. **Everything entered after that backup is lost**, and everyone is signed out. Then do "After a restore".

If you no longer have the snapshot ID: `cat .env.rollback`, or `scripts/mboard-compose.sh run --rm tools snapshots` (a deploy's backup has the tag `deploy`). If the rollback stops half-way, it says what state the server is in; the same command can be run again.

## Read logs and status

```bash
cd /opt/mboard
scripts/mboard-compose.sh ps
scripts/mboard-compose.sh logs --tail 200 web        # also worker, caddy, postgres, backup
scripts/mboard-compose.sh run --rm tools snapshots
scripts/mboard-compose.sh run --rm tools counts
scripts/mboard-compose.sh run --rm tools storage-verify
scripts/mboard-compose.sh run --rm tools telemetry-report   # BMW values stored per day (30 days), table size; reads only
df -h /; docker system df
```

Logs rotate at 10 MB × 3 per service. Caddy writes no access log (it would record guest-link secrets) and its error log omits the request URI and headers.

## What to do on an alert

- **mboard-backup down or failed:** `scripts/mboard-compose.sh logs --tail 100 backup` shows the code. Fix the cause, then make a backup by hand: `scripts/mboard-compose.sh run --rm tools backup`.

  | Code | What it means | What to do |
  | --- | --- | --- |
  | `dump_failed` | The database could not be dumped | `scripts/mboard-compose.sh ps`, `logs --tail 100 postgres`, and free disk space (`df -h /`) |
  | `upload_failed` | The backup didn't reach Backblaze | Check B2: key, bucket, quota, its status page |
  | `retention_failed` | The backup was saved, old ones were not removed | Run it again by hand; check the B2 key |
  | `repository_locked` | A lock is in the way ("restic lock" below) | Wait 30 minutes, then run it again |
  | `check_failed` | The weekly check found a problem in the repository | Don't delete anything. Run `run --rm tools check` again; if it fails again, do a restore drill from the off-server copy |
  | `disk_low` | The backup was saved, but less than 15 % of the disk is free | "Low disk space" below |
  | `empty_database` | The database has no account, so nothing was backed up | Normal on a new server until the restore; otherwise restore |

- **restic lock:** restic locks the repository while it works. When it is killed (power cut, reboot), the lock stays. Every backup and check first removes locks whose process is gone, which restic only assumes after **30 minutes** for a lock from another container. So wait 30 minutes and run the backup again. By hand, only when no backup, check or restore is running:

  ```bash
  scripts/mboard-compose.sh run --rm --entrypoint restic tools unlock
  ```

- **Low disk space:** `df -h /` and `docker system df`. Usual causes: copies that a disaster restore moved aside, and drill databases that were kept:

  ```bash
  scripts/mboard-compose.sh run --rm --entrypoint bash tools -c 'du -sh /var/lib/mboard/work/*'
  scripts/mboard-compose.sh run --rm --entrypoint bash tools -c 'rm -r /var/lib/mboard/work/pre-restore-<date>'   # only when you no longer need it
  scripts/mboard-compose.sh run --rm tools drill-cleanup <database>
  ```

  Deploys remove old MBoard images themselves. The alarm ends with the next good backup.
- **mboard-worker down:** `scripts/mboard-compose.sh ps` and `logs --tail 100 worker web`. The worker pings only while the website is healthy too, so this alert also covers the site being down. `scripts/mboard-compose.sh up -d --wait` restarts anything stopped. If the worker keeps restarting, its last log line has `worker_fatal` with a code: `worker_configuration_invalid` names the wrong settings of `.env.production` (never their values), `database_unreachable` means PostgreSQL.
- **mboard-data down or failed:** "BMW stopped sending data" below. *Failed* means that a check found a problem; *down* without a failure means that the worker didn't check at all, so look at `mboard-worker` first.
- **The server is unreachable:** netcup Server Control Panel → restart, the console or the rescue system. If the disk or server is lost: "New server from a backup".

## BMW stopped sending data (`mboard-data`)

Settings › Administration › Health, "Data alarm", says what is wrong in words. The log has the code:

```bash
scripts/mboard-compose.sh logs --since 2h worker | grep data_alarm
```

| Code | What it means | What to do |
| --- | --- | --- |
| `bmw_no_data` | The connection says it works, but for 24 hours no value arrived and no sync succeeded | Settings › BMW CarData → **Sync now**, then look at the card's text and `logs --since 1h worker`. If BMW answers and stays silent, check in your BMW account that CarData is still active for the car |
| `bmw_sign_in_needed` | BMW has refused the saved sign-in for more than 24 hours | Settings › BMW CarData → **Start personal authorization** |
| `bmw_sign_in_unfinished` | A sign-in was started more than 24 hours ago and not finished | Finish it there (**Load vehicles from BMW**, then confirm the car), start it again, or disconnect |
| `bmw_token_refresh_failing` | BMW hasn't renewed the sign-in for 24 hours | Usually an outage at BMW or of the server's network: `curl -sI https://github.com` on the server shows whether it reaches the internet. MBoard tries every 15 minutes. Don't disconnect |
| `bmw_credentials_unreadable` | The saved sign-in can't be decrypted with the keys in `.env.production` | Put the old key back ("Change the BMW encryption key" below), or sign in to BMW again |
| `reminders_failed` | The last reminder run failed for good | "Email reminders" below; `logs --since 24h worker \| grep -i remind` |

The other log lines: `data_alarm_check_failed` (the check itself didn't work, usually the database; tried again after 5 minutes) and `data_alarm_ping_failed` (Healthchecks didn't answer; the same).

The alarm ends with the next hourly check after the cause is gone. `scripts/mboard-compose.sh restart worker` checks at once, but also interrupts the live updates for a minute. A connection you disconnected on purpose never alarms. To turn the alarm off, pause the check in Healthchecks.

## Change the BMW encryption key

`BMW_ENCRYPTION_KEYS` encrypts the BMW sign-in in the database. Changing it is only needed when `.env.production` may have been seen by somebody else. **Never replace the old key directly:** the saved sign-in would be unreadable at once (`bmw_credentials_unreadable`).

1. Make a new key: `openssl rand -base64 32`.
2. In `.env.production`, add it as version 2 behind the old one, and make it the active one:

   ```bash
   BMW_ENCRYPTION_ACTIVE_VERSION=2
   BMW_ENCRYPTION_KEYS=1:<old key>,2:<new key>
   ```

3. `scripts/mboard-compose.sh up -d --wait`, then copy the file to Bitwarden.
4. Settings › BMW CarData → **Start personal authorization** and finish it. This stores everything with the new key; an automatic renewal covers only the tokens.
5. Remove `1:<old key>,` and run step 3 again. Health's "Data alarm" must stay "OK".

Keep the old key in Bitwarden for three months: a backup from before the change needs it. Without it, a restored connection only needs a new BMW sign-in; no history is lost.

## Email reminders (M12d)

**What changes on the server:** nothing to add to `.env.production`. The worker now also uses the existing email settings (`EMAIL_FROM`, `RESEND_API_KEY`, the domain) and refuses to start if they are missing or wrong. The deploy applies migration `0023`.

**Check delivery right after the deploy:** Settings › Account → Email reminders → **Send me a preview** (3 a day). It should arrive within a minute; look in spam too.

**Check the first morning, after 08:00 Tallinn time:**

1. Settings › Administration › Health, "Reminder emails", says how many were sent today. "Not run yet" after 08:05 means the worker isn't running the job.
2. Your inbox has one email, or none if nothing is due. The first one also lists work that was already overdue, once.
3. If something is wrong: `scripts/mboard-compose.sh logs --since 24h worker | grep -i remind`.

A refused email is tried again the same day after 15, 30, 60, 120 and 240 minutes. After a restart the worker catches up the same day.

**Stop reminders:** for yourself, use the switches in Settings › Account. For everyone, without a new version, add `MBOARD_REMINDERS=off` to `.env.production` and run `scripts/mboard-compose.sh up -d worker`. Remove the line and run it again to turn them back on; what is still due is then sent at the next run.

**Before a disaster restore after 08:00,** set `MBOARD_REMINDERS=off` until the next day: the restored database may not know that today's email was already sent.

## Two-factor sign-in (M12b)

Settings › Account → Two-factor sign-in → **Turn on**: enter your password, add MBoard to your authenticator app (on the iPhone: "Open in authenticator app", or copy the setup key; on the PC: scan the QR code with the phone), enter the code it shows, then save the 10 backup codes (Copy or Download) in the password manager or on paper — **not only on the phone**. Turning it on signs out every other device. The entry is called "MBoard" in production (a development copy shows "MBoard (local)").

At sign-in, after the password, enter the 6-digit code. "Remember this device for 30 days" skips the code on that browser; changing or resetting the password and turning two-factor off or on forget every remembered device. When three or fewer backup codes are left, Settings says so: make new ones ("New backup codes", needs the password; the old ones stop working).

### Lost phone

1. **With a backup code:** sign in with it ("Use a backup code"), then in Settings turn two-factor sign-in off and on again with the new phone, and save the new backup codes.
2. **Without a backup code**, on the server (works while the site runs; your password and data stay as they are):

   ```bash
   cd /opt/mboard
   scripts/mboard-compose.sh run --rm tools reset-two-factor <your email>
   ```

   It turns two-factor sign-in off for that one account, signs it out everywhere, forgets its remembered devices and pending sign-ins, and writes an audit entry. It prints only counts. An unknown address (exit 3) or an account without two-factor (exit 4) changes nothing. Then sign in with your password and turn two-factor on again.

The same command is the way back after a changed `BETTER_AUTH_SECRET` (for each account that used two-factor) and in the rare case where turning on stopped half-way (app codes refused although the setup was confirmed; ADR-027).

## Withdraw a person's access

For a lost or misused account, or when somebody should no longer use MBoard. Nothing of theirs is deleted.

**In MBoard:** Settings › Administration › Users → **Withdraw access**, and confirm.

**On the server,** when you can't sign in yourself:

```bash
cd /opt/mboard
scripts/mboard-compose.sh run --rm tools withdraw-access <their email>
```

Both do the same, in one step:

- The person is signed out everywhere and can't sign in.
- Their guest links are revoked for good.
- Their BMW connection is signed out. The live connection ends within about 30 seconds.
- Vehicles, records and files stay. An audit entry is written.

**Give access back** with the button of that name or `scripts/mboard-compose.sh run --rm tools restore-access <their email>`. The person signs in with the same password. They make new guest links themselves, and BMW needs a new sign-in. A new invitation doesn't work for somebody who already has an account; MBoard says so when you try.

The commands print only counts:

| Exit code | Meaning |
| --- | --- |
| 0 | Done |
| 3 | No account with this address |
| 4 | Nothing to change: already withdrawn, already admitted, or the registration was never finished |
| 5 | This is the last administrator; nothing was changed |

After a restore from a backup, access is as it was at the time of the backup ("After a restore" below).

## Disaster restore

Replaces the database and the files with a backup. Everything entered since then is lost.

```bash
cd /opt/mboard
scripts/mboard-compose.sh stop web worker
scripts/mboard-compose.sh run --rm tools snapshots
scripts/mboard-compose.sh run --rm tools disaster-restore --snapshot <id>
scripts/mboard-compose.sh up -d --wait
```

Without `--snapshot` it takes the newest daily one. Before it asks for `RESTORE mboard`, it shows the snapshot's time, size, tags, number of users and vehicles, and the version that made it: **check them**. (`run --rm tools snapshot-info --snapshot <id>` shows the same without restoring.) It then:

1. checks the free disk space, unpacks the snapshot, and dumps the current database into the work volume;
2. moves the current files there too, restores, compares with the backup's report and applies this version's migrations;
3. signs everyone out, forgets remembered two-factor devices and reset links, verifies the files and prints the counts.

**If the current database can't be dumped, it stops before anything is dropped.** Usually the disk is full: free some space and run it again. Only when the database is really unreadable, and you accept that no copy of it is kept, add `--current-database-unreadable`.

No backup or check can run during a restore. It refuses a snapshot without accounts unless you name it, and a snapshot made by a newer version than the one deployed. Remove the moved-aside copy (the path is printed) once all is well.

### After a restore

The restore brings access back as it was at the time of the backup. Sessions, remembered devices and reset links are removed for you; check the rest yourself:

- [ ] Passwords changed since the backup: the **old** one is valid again. Change it again.
- [ ] Settings › Guest links: links revoked since then are open again; newer ones are gone.
- [ ] Settings › Administration: access taken away and invitations revoked since then.
- [ ] Two-factor sign-in turned on, off or renewed since then, with its backup codes.
- [ ] Settings › BMW CarData: BMW will ask for a new sign-in.
- [ ] Reminder emails: see "Before a disaster restore after 08:00" above.

## New server from a backup

When the server is lost. You need the password manager: the **saved** `.env.production`, the SSH key and the logins.

1. Order the server and do steps 1 to 5 (SSH, firewall, Docker, the clone).
2. Point the A record `mboard.ee` (and `www`) at the new address (step 6).
3. Put the **saved** settings back. **Don't run `generate-production-env.sh`** (step 10): it would make a new restic password, and the backups could not be read.

   ```bash
   cd /opt/mboard
   (umask 077; nano .env.production)      # paste the saved file, save
   ```

4. Deploy **the version that was live** (the newest release on GitHub, unless you had not deployed it yet; `snapshot-info` in the next step shows it): `scripts/deploy.sh <version that was live>`. Don't run `init-repository`: the repository exists.
5. Choose the snapshot by its date and restore it **by its ID**:

   ```bash
   scripts/mboard-compose.sh run --rm tools snapshots
   scripts/mboard-compose.sh run --rm tools snapshot-info --snapshot <id>
   scripts/mboard-compose.sh stop web worker
   scripts/mboard-compose.sh run --rm tools disaster-restore --snapshot <id>
   scripts/mboard-compose.sh up -d --wait
   scripts/mboard-compose.sh run --rm tools backup
   ```

6. Do "After a restore", check Settings › Administration, and delete the old server at netcup.

Until the restore the new database is empty; its nightly backup is refused (`empty_database`, with an alarm), so it can never hide the real ones. If Backblaze is lost too, restore from the off-server copy: copy the folder from your PC to the server, and ask for help with pointing `RESTIC_REPOSITORY` at it.

## Backups in detail

- **When:** 02:10 Europe/Tallinn every day (`MBOARD_BACKUP_TIME`). The clocks change between 03:00 and 04:00, so 02:10 exists exactly once on every day. On Sundays `restic check --read-data-subset=5%` follows.
- **What:** `pg_dump --format=custom` with a report (row count per table, checksums of the main tables, newest migration, version) of the same database snapshot, then the stored files, in one restic snapshot tagged `daily`. The backup before a deploy also has the tag `deploy`. The files are read seconds after the database: a file uploaded in between appears in a restore as an orphan, a file deleted in between as missing; `storage-verify` reports both (accepted). The unencrypted dump is removed from the server at once, also after a failure.
- **How long:** **every** backup of the last 14 days, however many there are on one day; beyond that 7 daily, 4 weekly and 3 monthly (ADR-029).
- **Reports:** Administration › Health and Healthchecks. Health turns red when the last good backup is older than 26 hours, and when less than 15 % of the disk is free.
- **Targets:** RPO 24 hours; RTO about an hour on a prepared server.

## Every month: updates

**Once, on GitHub:** repository → Settings → Advanced Security → turn on **Dependabot alerts** and **Dependabot security updates**. The monthly pull requests need no setting; `.github/dependabot.yml` asks for them.

**MBoard (PC and GitHub), about once a month:**

1. Dependabot opens up to three pull requests: npm packages, container images (Node, PostgreSQL, restic, Caddy) and GitHub Actions. Merge each one when its CI is green. If CI is red, leave it open and have it looked at.
   - **npm:** before the merge, compare the lockfile with the one on `main` and run `pnpm audit` on the branch. An update can take a package that MBoard uses only indirectly back to an older version: in December 2026 one took `minimatch` from 11.0.28 back to 11.0.24, which has a known advisory.
   - **GitHub Actions:** new major versions are included, so read their release notes first. `images.yml` runs only on a tag; a pull request doesn't test it.
2. When the Node image changed, `node-version` in `.github/workflows/ci.yml` should name the same version. Dependabot doesn't change that line.
3. When CI is green on `main`, tag the next patch version and deploy it ("Deploy the next version"). One release for all of them is enough.

A **security update** comes as its own pull request at any time. Merge, release and deploy it in the same way, without waiting for the month's end. New major versions of npm packages and container images are not proposed (except as security updates); they are a task of their own. GitHub Actions are the exception: their new major versions come with the monthly pull request.

**The server:** Ubuntu's own **security** updates install themselves, and the server restarts at 04:30 when one needs it (section 3). Not covered: Ubuntu's other updates, and **Docker**, which comes from Docker's own package source. So once a month, during the day:

```bash
sudo apt update && apt list --upgradable
sudo apt upgrade                      # a Docker update stops MBoard for about a minute
cat /var/run/reboot-required 2>/dev/null   # if it prints something: sudo reboot
cd /opt/mboard && scripts/mboard-compose.sh ps   # everything running and healthy again
```

The images MBoard runs (Caddy, PostgreSQL and its own) are not updated by `apt`. They change only with a deploy.

## Every 3 months: restore drill, then off-server copy

A second copy on your PC survives the loss of the server, of its Backblaze key and of Backblaze itself: the server can't reach it. Both steps use only the **read-only** B2 key. Do them during the day, not around 02:10 (the backup may be removing old data then). The interval is your choice; at most three months keeps one backup for every month.

**Once:** create a folder for the copy **outside the repository**, best on another disk, and add it to `.env.ops`, which holds the read-only key:

```text
RESTIC_REPOSITORY=s3:https://<b2-endpoint>/<bucket>/mboard
RESTIC_PASSWORD=<restic password>
AWS_ACCESS_KEY_ID=<read-only B2 keyID>
AWS_SECRET_ACCESS_KEY=<read-only B2 applicationKey>
MBOARD_OFFSITE_DIR=D:/MBoard-backup
```

**Each time**, in PowerShell from the repository folder, with Docker Desktop running and the clone at the live version (`git switch main; git pull`):

```powershell
$env:MBOARD_VERSION = "<live version>"
function drill { docker compose -p mboard-drill -f infra/drill/compose.yaml --env-file .env.ops @args }

# 1. Restore drill from Backblaze: ends with "Restore drill PASSED"
drill run --rm tools restore-drill

# 2. Copy to the PC: ends with "Offsite copy finished and checked"
drill run --rm offsite                            # every later time
drill run --rm offsite offsite-copy --first       # only the very first time, instead of the line above

# 3. Check the copy: its snapshots, then a restore drill from it
drill run --rm -e RESTIC_REPOSITORY=/var/lib/mboard/offsite offsite snapshots
drill run --rm -e RESTIC_REPOSITORY=/var/lib/mboard/offsite offsite restore-drill

# 4. Clean up (only the drill's own database)
drill down --volumes
Remove-Item Env:MBOARD_VERSION
```

- The drill uses its own PostgreSQL (volume `mboard_drill_postgres_data`); your development database is never touched.
- **The first copy downloads the whole repository:** about 15 minutes per 10 GB at 100 Mbit/s. Later runs only fetch new data. If it is interrupted, run it again.
- **Password:** the copy has the **same restic password** as the backups, so there is only one to keep, in Bitwarden. Without it the copy is unreadable too.
- **How long:** the copy keeps the last month and one backup a month for two years, so a mistake that is found late can still be undone.
- **"There is no copy in this folder yet"** on a later run: the path in `MBOARD_OFFSITE_DIR` is wrong or the disk is not connected. Don't answer it with `--first`; fix the path or the disk. (Docker creates a missing folder, so it can look empty.)

## App icon and installation (M11a, checked in M12)

The manifest and icons are served publicly. Browsers offer installation only over HTTPS (or on `localhost`). On the real site, install on an iPhone and an Android phone and check: the icon (also Android's masked shape), the name "MBoard", the standalone window and status bar, sign-in staying valid between launches, and the export download from the installed app. There is no service worker, so nothing works offline.

## Production stack smoke test

`infra/smoke/production-smoke.sh` (CI job "Production stack" on every pull request and `main`) builds nothing itself: CI builds the three images, then the script starts `compose.production.yaml` with a throwaway environment, Caddy on `https://localhost:8443` with its internal CA and only `mboard_smoke_*` volumes, and checks health, headers and CSP, static files, that only Caddy publishes a port, that a spoofed `X-Forwarded-For` doesn't escape the rate limit while two clients get separate buckets, the 25 MB body limit, a 54 MB export streamed at a throttled rate, that no log holds a guest-link secret or the session cookie (also during a 502), the worker heartbeat, the operations tooling (backup → restore drill, a wrong password and a missing snapshot, the initial transfer's refusal and success with the cleanup, the disaster restore's confirmation), since M12f the data alarm without and with its Healthchecks address (a stand-in inside the stack receives the pings) and its failure for a connection without data, since M12e the container limits, the real backup scheduler, the refusals and the sign-out of the disaster restore and the off-server copy, since M12g the sign-in limits through Caddy with two client addresses, a database error that leaves no token in a log, and `withdraw-access` and `restore-access` with a guest link that closes, and since M12b a two-factor sign-in through Caddy (setup, code step, no secret in a log), a restore drill while an account has two-factor on, and `reset-two-factor` (success, a second run and an unknown address). Two more scripts run in the same CI job: `infra/smoke/ops-tests.sh` (the operations script's own rules) and `infra/smoke/rollback-smoke.sh` (a deploy from the previous release and the way back); see `docs/TESTING.md`. Run them locally after building the images with tag `local-smoke` (`docker build --target web -t ghcr.io/karljoepere/mboard-web:local-smoke .`, likewise `worker` and `tools`); `MBOARD_SMOKE_HUB=mirror.gcr.io` pulls Caddy and PostgreSQL, in the versions of `compose.production.yaml`, through Google's Docker Hub mirror when Docker Hub rate-limits. Never run it on the production server.

## Budget (checked 12–21 Dec 2026)

| Item | Cost |
| --- | --- |
| netcup VPS 500 G12.5 (2 vCore, 4 GB RAM, 64 GB SSD), monthly contract | €9.90 / month including VAT |
| Domain `mboard.ee` (zone.ee) | €8.37 / year excluding VAT (≈ €0.70 / month) |
| Backblaze B2 | free under 10 GB stored |
| Resend | free (3,000 emails / month, 100 / day) |
| Healthchecks.io | free tier |
| GitHub Actions and GHCR (public repository) | free |

About €10.60 a month (the server including VAT, the domain without). The planned OVHcloud VPS-1 (≈ €3.81 / month excluding VAT) was sold out. Recheck prices at renewal.

## Production checklist

- [ ] SSH key-only, root login off, ufw (22, 80, 443), unattended upgrades
- [ ] DNS A record (no AAAA); Resend domain verified, tracking off
- [ ] B2 bucket private (EU), key limited to it, lifecycle "keep only the last version"
- [ ] Healthchecks: backup (daily, 2 h grace), worker (5 min) and data (1 h, 2 h grace; M12f)
- [ ] `.env.production` generated; restic password and the file in the password manager
- [ ] GHCR packages public; `scripts/deploy.sh <tag>` green; `/api/health` ok over HTTPS
- [ ] restic repository initialised; initial transfer done; counts match
- [ ] Signed in; Administration shows Resend, a backup and a running worker
- [ ] Local BMW off; production BMW reconnected (when you choose)
- [ ] First restore drill passed on the PC; first off-server copy made (M12e)
- [ ] HSTS on after HTTPS proved stable
- [ ] App installed on iPhone and Android
- [ ] Two-factor sign-in on (M12b); backup codes in the password manager; `reset-two-factor` known
- [ ] Dependabot alerts and security updates on; the monthly updates in your calendar (M12g)
