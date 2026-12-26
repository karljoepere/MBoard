# Deployment and operations runbook (Milestones 12a, 12b and 12d)

MBoard runs for the owner on one netcup VPS with Docker Compose: Caddy (HTTPS), the web, the worker, PostgreSQL and a backup job (ADR-026). Images are built by GitHub Actions for a release tag and pulled by the server; the server never builds. Backups go encrypted (restic) to Backblaze B2; Healthchecks.io alerts when a backup or the worker stops. This page is the owner's step-by-step guide: the PC steps are for Windows PowerShell with the built-in OpenSSH client, the server steps for Ubuntu 24.04. Replace values in `<angle brackets>`.

Status: live at `https://mboard.ee` since 21 Dec 2026 (M12a, `v0.12.0`). The hosting changed from the planned OVHcloud VPS-1, which was sold out, to a netcup VPS 500 G12.5 (ADR-026, amendment of 21 Dec 2026).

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

Docker publishes container ports past ufw; that is why only Caddy publishes any (80 and 443). The reboot time is after the 03:10 backup; every service restarts by itself (`restart: unless-stopped`).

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

The free plan allows 3,000 emails a month and 100 a day; MBoard sends only verification and password-reset emails.

## 8. Backups: Backblaze B2

1. Create the Backblaze account with region **EU Central** (the region is chosen at sign-up).
2. Buckets → Create: a unique private name such as `mboard-backups-<random>`, Files **Private**, Object Lock off. In its Lifecycle Settings choose **Keep only the last version of the file** (restic deletes old data itself; otherwise deleted data stays billed). Note the bucket's **S3 endpoint**, e.g. `s3.eu-central-003.backblazeb2.com`.
3. Application Keys → Add: access to this bucket only, **Read and Write**. Copy the keyID and applicationKey for step 10.
4. Optional but recommended for drills on your PC: a second key for the same bucket, **Read Only**.

## 9. Alerts: Healthchecks.io

Create two checks with email notifications:

- **mboard-backup** — period 1 day, grace 2 hours. The backup pings it after each success and `/fail` after a failure.
- **mboard-worker** — period 5 minutes, grace 5 minutes. The worker pings it every minute, only while its loop runs and the website's health check answers.

Copy both ping URLs (`https://hc-ping.com/<uuid>`).

## 10. Production settings (server)

```bash
cd /opt/mboard
scripts/generate-production-env.sh
```

It asks for the domain, whether to redirect `www.<domain>` too (answer `on` only when its A record from step 6 exists), your email (the only account that may connect BMW), the Resend key, the B2 bucket, endpoint and key, the two Healthchecks URLs and, if you have them, the BMW CarData client ID and streaming username. It generates every password and secret, writes `.env.production` with mode 0600 and refuses to overwrite an existing file. **It shows the restic password once: store it in the password manager now,** then copy the whole file there too (`cat .env.production`, select, copy; close the terminal afterwards). Personal BMW stays off (`BMW_PROVIDER=mock`) until step 16. `infra/production.env.example` lists every setting with placeholders.

## 11. Release images (owner, after the merge)

1. Tag the merged commit and push the tag; GitHub Actions ("Images") builds and pushes `ghcr.io/karljoepere/mboard-web`, `-worker` and `-tools` with that tag:

   ```powershell
   git switch main; git pull
   git tag v0.12.0
   git push origin v0.12.0
   ```

2. After the first push only: GitHub → your profile → Packages → for each of `mboard-web`, `mboard-worker` and `mboard-tools`: Package settings → Change visibility → **Public** (the server pulls without credentials).

## 12. First deploy (server)

```bash
cd /opt/mboard
scripts/deploy.sh v0.12.0
scripts/mboard-compose.sh run --rm tools init-repository
```

`deploy.sh` verifies the tag, checks it out (detached), pulls the new images, backs up with the running version (skipped on the first deploy), switches to the new version, applies migrations, starts everything and waits for the health checks. If the pull fails, nothing has changed (the running version stays live); just run it again. Caddy gets the Let's Encrypt certificate in the first minute. Check `https://mboard.ee/api/health` shows `{"status":"ok"}`. `scripts/mboard-compose.sh` is `docker compose` with the production settings and the deployed version.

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
     ghcr.io/karljoepere/mboard-tools:v0.12.0 transfer-export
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

`initial-transfer` refuses if production already has an account or a stored file, or while the web or worker is connected. It restores the snapshot, compares every table's row count and the checksums of the main tables with the dump, copies the files, applies migrations, then removes every session, captured development email and unconsumed verification, password-reset and invitation token (nothing else), verifies the files and prints the counts. Compare them with the counts the PC printed.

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

Use the read-only B2 key in `.env.ops` if you made one (step 8). From the repository folder:

```powershell
$env:MBOARD_VERSION = "v0.12.0"
docker compose -p mboard-drill -f infra/drill/compose.yaml --env-file .env.ops run --rm tools restore-drill
docker compose -p mboard-drill -f infra/drill/compose.yaml --env-file .env.ops down --volumes
```

It restores the latest daily snapshot into its own PostgreSQL (volume `mboard_drill_postgres_data`; your development volume `mboard_postgres_data` is never touched), compares counts and checksums with the backup, verifies the files and ends with "Restore drill PASSED". On the server the same check is `scripts/mboard-compose.sh run --rm tools restore-drill --cleanup`. Repeat monthly at first.

## 18. Turn on HSTS

When `https://mboard.ee` has worked for a few days (including a certificate renewal check: `scripts/mboard-compose.sh logs caddy | grep -i error` is empty), set `MBOARD_HSTS=on` in `.env.production` and run `scripts/mboard-compose.sh up -d caddy`. Check with `curl -sI https://mboard.ee | grep -i strict-transport-security`. Browsers then refuse plain HTTP for a year, also for subdomains; there is no preload.

## Deploy the next version

Tag the new release on your PC (`git tag v0.12.1; git push origin v0.12.1`), wait for the "Images" workflow, then on the server `cd /opt/mboard && scripts/deploy.sh v0.12.1`. Read the release's notes for any migration first (M12b adds the additive migration `0022`, M12d `0023`; the deploy's backup is taken before it runs).

## Roll back

- **No migration since the previous version:** `scripts/deploy.sh <previous tag>`.
- **A migration ran:** the old code may not work with the new schema. Stop (`scripts/mboard-compose.sh stop web worker`), restore the backup the deploy took (`scripts/mboard-compose.sh run --rm tools snapshots`, then `run --rm tools disaster-restore --snapshot <id>` and type `RESTORE mboard`), then `scripts/deploy.sh <previous tag>`. Data entered after that backup is lost.

## Read logs and status

```bash
cd /opt/mboard
scripts/mboard-compose.sh ps
scripts/mboard-compose.sh logs --tail 200 web        # also worker, caddy, postgres, backup
scripts/mboard-compose.sh run --rm tools snapshots
scripts/mboard-compose.sh run --rm tools counts
scripts/mboard-compose.sh run --rm tools storage-verify
df -h /; docker system df
```

Logs rotate at 10 MB × 3 per service. Caddy writes no access log (it would record guest-link secrets) and its error log omits the request URI and headers.

## What to do on an alert

- **mboard-backup down or failed:** `scripts/mboard-compose.sh logs --tail 100 backup` shows the step (`dump_failed`, `upload_failed`, `retention_failed`, `check_failed`). Run `scripts/mboard-compose.sh run --rm tools backup` by hand. Check B2 (key, bucket, quota) and disk space.
- **mboard-worker down:** `scripts/mboard-compose.sh ps` and `logs --tail 100 worker web`. The worker pings only while the website is healthy too, so this alert also covers the site being down. `scripts/mboard-compose.sh up -d --wait` restarts anything stopped.
- **The server is unreachable:** netcup Server Control Panel → restart, the console or the rescue system. If the disk or server is lost: a new server (steps 2–12), then `disaster-restore` from the latest daily snapshot.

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

## Disaster restore

With web and worker stopped: `scripts/mboard-compose.sh run --rm tools disaster-restore` (latest daily snapshot) or `--snapshot <id>`, then type `RESTORE mboard`. It moves the current dump and files aside into the work volume, restores, migrates, verifies files and prints counts. Start with `scripts/mboard-compose.sh up -d --wait` and remove the moved-aside copy once all is well.

## Backups in detail

The `backup` service runs at 03:10 Europe/Tallinn every day: `pg_dump --format=custom` with a report (row count per table, checksums of the main tables, newest migration) of the same database snapshot, then the stored files, in one restic snapshot tagged `daily`; then `restic forget --keep-daily 7 --keep-weekly 4 --keep-monthly 3 --prune`, and on Sundays `restic check --read-data-subset=5%`. The result appears in Administration → Health and pings Healthchecks. The files are read seconds after the database snapshot: a file uploaded in between appears in a restore as an orphan, a file deleted in between as missing; `storage-verify` reports both (accepted). RPO 24 hours; RTO about an hour on a prepared server.

## App icon and installation (M11a, checked in M12)

The manifest and icons are served publicly. Browsers offer installation only over HTTPS (or on `localhost`). On the real site, install on an iPhone and an Android phone and check: the icon (also Android's masked shape), the name "MBoard", the standalone window and status bar, sign-in staying valid between launches, and the export download from the installed app. There is no service worker, so nothing works offline.

## Production stack smoke test

`infra/smoke/production-smoke.sh` (CI job "Production stack" on every pull request and `main`) builds nothing itself: CI builds the three images, then the script starts `compose.production.yaml` with a throwaway environment, Caddy on `https://localhost:8443` with its internal CA and only `mboard_smoke_*` volumes, and checks health, headers and CSP, static files, that only Caddy publishes a port, that a spoofed `X-Forwarded-For` doesn't escape the rate limit while two clients get separate buckets, the 25 MB body limit, a 54 MB export streamed at a throttled rate, that no log holds a guest-link secret or the session cookie (also during a 502), the worker heartbeat, the operations tooling (backup → restore drill, a wrong password and a missing snapshot, the initial transfer's refusal and success with the cleanup, the disaster restore's confirmation), and since M12b a two-factor sign-in through Caddy (setup, code step, no secret in a log), a restore drill while an account has two-factor on, and `reset-two-factor` (success, a second run and an unknown address). Run it locally after building the images with tag `local-smoke` (`docker build --target web -t ghcr.io/karljoepere/mboard-web:local-smoke .`, likewise `worker` and `tools`); `MBOARD_SMOKE_HUB=mirror.gcr.io` pulls Caddy and PostgreSQL through Google's Docker Hub mirror when Docker Hub rate-limits. Never run it on the production server.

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
- [ ] Healthchecks: backup (daily, 2 h grace) and worker (5 min)
- [ ] `.env.production` generated; restic password and the file in the password manager
- [ ] GHCR packages public; `scripts/deploy.sh <tag>` green; `/api/health` ok over HTTPS
- [ ] restic repository initialised; initial transfer done; counts match
- [ ] Signed in; Administration shows Resend, a backup and a running worker
- [ ] Local BMW off; production BMW reconnected (when you choose)
- [ ] First restore drill passed on the PC
- [ ] HSTS on after HTTPS proved stable
- [ ] App installed on iPhone and Android
- [ ] Two-factor sign-in on (M12b); backup codes in the password manager; `reset-two-factor` known
