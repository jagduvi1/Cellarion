# Backups & disaster recovery

Cellarion keeps **two** stores of irreplaceable data, and a good backup must cover **both**:

| Store | Where | Backed up? |
|-------|-------|-----------|
| **MongoDB** (users, cellars, bottles, wines) | `mongo-data` volume | ✅ yes — `mongodump` |
| **Uploaded images** (bottle/label photos) | `image-data` volume → `/app/uploads` | ✅ yes — **these are on disk, NOT in Mongo** |
| Meilisearch index | `meili-data` | ❌ skipped — rebuilt from Mongo |
| Wine vectors (AI) | in Mongo (`wineembeddings`) | ✅ with the database |
| Umami analytics | `umami-db-data` | ❌ optional — analytics only |

The tooling (`scripts/backup/`) uses [**restic**](https://restic.net): **encrypted, deduplicated, incremental** snapshots with retention, pushed to a **Hetzner Storage Box** over SFTP (and, optionally, a second off-provider copy).

> **The golden rule:** the backup must live **off the VM**. A copy on the same server dies with it. The Storage Box is separate storage; an optional Backblaze B2 copy adds protection against a Hetzner-account-level loss (true 3-2-1).

---

## One-time setup (on the VM)

### 1. Install restic
```bash
sudo apt-get update && sudo apt-get install -y restic curl jq
restic self-update   # get the latest
```
(`jq` is used to record the backup-status report that SuperAdmin reads.)

### 2. Give the VM SSH access to the Storage Box
Storage Boxes speak SSH/SFTP on **port 23**. Create a key and register it:
```bash
ssh-keygen -t ed25519 -f ~/.ssh/storagebox -N ''
# Upload the public key to the box (uXXXXXX = your Storage Box user):
cat ~/.ssh/storagebox.pub | ssh -p23 uXXXXXX@uXXXXXX.your-storagebox.de install-ssh-key
```
Add a host alias so restic doesn't need the port/key inline — `~/.ssh/config`:
```
Host storagebox
    HostName uXXXXXX.your-storagebox.de
    User uXXXXXX
    Port 23
    IdentityFile ~/.ssh/storagebox
```
Create the backup directory once:
```bash
ssh storagebox "mkdir -p backups/cellarion"
```

### 3. Configure the backup
```bash
cd scripts/backup
cp backup.env.example backup.env
chmod 600 backup.env
# Edit backup.env:
#   RESTIC_REPOSITORY="sftp:storagebox:/backups/cellarion"
#   RESTIC_PASSWORD=<a long random passphrase>
```
Generate the passphrase and **store a copy off the server** (a password manager):
```bash
openssl rand -base64 32      # paste into RESTIC_PASSWORD and save it elsewhere
```
> ⚠️ `RESTIC_PASSWORD` is the **only** key that decrypts your backups. If you lose it, the backups are gone. Keep it somewhere that survives the VM dying.

### 4. Initialise + first run
```bash
./backup.sh        # auto-inits the repo, dumps Mongo + images, uploads, prunes
restic -r "$RESTIC_REPOSITORY" snapshots   # verify a snapshot exists
```

---

## Schedule it (systemd timer — recommended)

Backups run on the **host** (not in a container), so the backup credentials and
the restic encryption key never live inside the app stack — a compromise of the
app can't reach or delete your backups. A **systemd timer** is the most robust
way to schedule it: proper logging (`journalctl`), status (`systemctl status`),
it won't overlap runs, and it catches up a missed run after a reboot.

The unit files are versioned in [`scripts/backup/systemd/`](../scripts/backup/systemd):
`cellarion-backup.{service,timer}` (nightly) and `cellarion-backup-check.{service,timer}` (weekly `restic check`).

```bash
cd scripts/backup/systemd

# 1. Point the units at your checkout path (edit /opt/cellarion if you cloned elsewhere)
#    The two .service files contain WorkingDirectory= and ExecStart= lines to fix.
sed -i "s#/opt/cellarion#$(cd ../../.. && pwd)#g" cellarion-backup.service cellarion-backup-check.service

# 2. Install + enable
sudo cp cellarion-backup.service cellarion-backup.timer \
        cellarion-backup-check.service cellarion-backup-check.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now cellarion-backup.timer cellarion-backup-check.timer

# 3. Verify
systemctl list-timers 'cellarion-*'          # next/last run times
sudo systemctl start cellarion-backup.service # run one now (optional)
journalctl -u cellarion-backup.service -n 50  # see the log
```

> Runs as `root` by default (needed for `docker exec`). To run as a non-root user,
> add them to the `docker` group and change `User=` in both `.service` files.

<details>
<summary>Alternative: plain cron (less robust, no integrity check)</summary>

```bash
crontab -e
# nightly backup at 03:30
30 3 * * * /opt/cellarion/scripts/backup/backup.sh >> /var/log/cellarion-backup.log 2>&1
# weekly integrity check, Sundays 04:30
30 4 * * 0 /opt/cellarion/scripts/backup/check.sh  >> /var/log/cellarion-backup.log 2>&1
```
</details>

### Get alerted on failure (do this)
A silently-broken backup is how people discover they had none. Create a free check at [healthchecks.io](https://healthchecks.io), set its ping URL as `HEALTHCHECK_URL` in `backup.env`, and it emails/Slacks you if a nightly run misses or fails. (Add a second check and set `HEALTHCHECK_CHECK_URL` to get alerted if the weekly integrity check finds corruption.)

---

## Restore (and drill it)

```bash
cd scripts/backup
./restore.sh latest        # or ./restore.sh <snapshotID>
docker compose restart backend   # so Meili re-indexes from the restored Mongo
```
`restore.sh` drops + reloads the database and copies the images back. **Run a real restore drill monthly** (ideally onto a throwaway VM) — an untested backup is not a backup.

List what's available:
```bash
restic -r "$RESTIC_REPOSITORY" snapshots
```

---

## A database that asks for a login

The compose file in this repository runs MongoDB without access control, on a
Docker network nothing outside the stack can reach, and the scripts need no
login. If you start `mongod` with `--auth`, give the scripts a user:

```js
// docker exec -it cellarion-mongo mongosh admin   (signed in as an administrator)
db.createUser({
  user: "cellarion-backup",
  pwd: passwordPrompt(),
  roles: [
    { role: "backup", db: "admin" },        // the dump
    { role: "restore", db: "admin" },       // restore.sh
    { role: "readWrite", db: "winecellar" } // the status report for SuperAdmin
  ]
})
```

and name it in `backup.env`:

```bash
MONGO_USER="cellarion-backup"
MONGO_PASSWORD="…"
MONGO_AUTH_DB="admin"      # the database the user was created in
```

`readWrite` on the database is **not** enough on its own: the climate readings
are a time-series collection, and a dump reads the store behind it, which only
the `backup` role may. A user without it fails the dump (the run ends with an
error and pings `HEALTHCHECK_URL/fail`), it does not produce a partial one.

The password reaches the Mongo tools through the container's environment and a
config file on a pipe, never on a command line. Database users live in MongoDB's
own `admin` database, which the dump of `winecellar` does **not** carry: on a
new machine they are created again by hand (see "Moving everything to a new VM").

## Recommended extras

- **Weekly integrity check** (catches silent bit-rot): handled by `check.sh` + the `cellarion-backup-check.timer` installed above — it runs `restic check` weekly and alerts via `HEALTHCHECK_CHECK_URL`.
- **Off-provider 2nd copy** (true 3-2-1): set `B2_*` in `backup.env` (e.g. a Backblaze B2 bucket); `backup.sh` will `restic copy` each snapshot there so a Hetzner-account problem can't wipe everything. Each call to it has a time limit (`B2_TIMEOUT`, 30 minutes) and is tried twice; when it still fails, the run is reported as failed and says that the snapshot in the main repository is complete.
- **A run that was cut off** leaves a restic lock behind. The next `backup.sh` and `check.sh` remove it by themselves (`restic unlock`, which leaves a lock in use alone).
- **Hetzner Cloud Backups** (the +20% VM-image feature) as a bonus "whole-machine undo" — convenient, but treat it as secondary: it's a crash-consistent disk image (riskier for a live DB) stored at the same provider, so it does **not** replace these logical backups.

## Seeing backups in the app (SuperAdmin → Backups)

After each run, `backup.sh` writes a small **status report into Mongo** (last run,
ok/failed, snapshot count, latest snapshot time, repo size). **SuperAdmin → Backups**
shows it with a green **OK** / amber **STALE** / red **FAILED** badge, so you can
confirm at a glance that backups exist and are fresh.

By design the **app only reads this report** — it has no access to the backup
repository or its credentials. That keeps backups isolated from the app, so a
compromise of the app can't read or delete them. (The report is a side-channel,
not repo access.)

You get **two** layers of failure alerting:
1. **In-app** — the SuperAdmin badge turns red/amber on a failed or stale backup.
2. **Push** — `HEALTHCHECK_URL` (healthchecks.io) emails/Slacks you if a run fails
   *or is missed entirely* (cron didn't fire). Set it up — the in-app badge only
   helps if someone looks.

## Notes & security
- `backup.env` holds secrets → it's gitignored, `chmod 600`, never committed.
- Backups contain **user PII** → encryption (restic) + a locked-down Storage Box are required for GDPR. Retention here is 7 daily / 4 weekly / 6 monthly.
- Retention is enforced by `restic forget --prune` inside `backup.sh`.

## Moving everything to a new VM

Since 2026-09-02 every snapshot carries the configuration as well as the data
(`config/<absolute path>`, an optional `umami/umami.sql.gz`, and a
`MANIFEST.txt` naming the image digests that were running), so a snapshot plus
the restic passphrase is enough to stand the whole stack up elsewhere. Keep
three things **off the server** in a password manager: the restic passphrase,
the repository address, and the credentials that reach the repository (the
Storage Box SSH key, or the B2 account key). Without those the snapshot is
unreachable; with them, this is the order:

1. **New machine.** Install Docker (compose plugin), restic and jq. Create the
   same unprivileged user and add it to the `docker` group.
2. **Reach the repository.** Put the Storage Box SSH key back at
   `~/.ssh/storagebox` with the `~/.ssh/config` alias, or export the `B2_*`
   variables for the off-provider copy. These come from the password manager:
   they are deliberately NOT in the snapshot, because a snapshot that carries
   the keys to its own repositories turns a leaked passphrase into the ability
   to erase every backup.
3. **Pull the snapshot into a scratch directory** — no containers exist yet,
   so do not use `restore.sh` for this step:
   ```bash
   export RESTIC_REPOSITORY=... RESTIC_PASSWORD=...
   restic restore latest --target /tmp/cellarion-restore
   cat /tmp/cellarion-restore/*/MANIFEST.txt        # what was running
   ```
4. **Put the configuration back.** Everything under `config/` is stored at
   its original absolute path, so with the same username and checkout path:
   ```bash
   sudo cp -rp /tmp/cellarion-restore/*/config/. /
   ```
   That restores `.env`, both compose files, the reverse-proxy and monitoring
   configs and the systemd units. Then recreate `scripts/backup/backup.env`
   from the password manager (passphrase, repository address, off-provider
   keys) — it is never in the snapshot.
   Then `git clone` the repository into the checkout path the compose files
   expect (the checkout is not in the snapshot — only the files you changed).
5. **Start the stack** — `docker compose -f docker-compose.prod.yml up -d`
   (and the reverse proxy / monitoring compose projects). The images come from
   the registry; pin the digests from `MANIFEST.txt` if `:latest` has moved on.
6. **Load the data** with the containers now running. If MongoDB asks for a
   login (`--auth`), create its users first: they are not in the snapshot.
   An empty data volume lets a shell inside the container in without a login
   until the first user exists, so start with the administrator
   (`docker exec -it cellarion-mongo mongosh admin`), then the backend's user
   with the password that is in `MONGO_URI`, then the backup user above.
   ```bash
   cd scripts/backup && ./restore.sh latest            # Mongo + images
   RESTORE_UMAMI=1 ./restore.sh latest                 # the same, and the analytics history
   ```
   With `RESTORE_UMAMI=1` the Umami database is emptied first (Umami makes its
   tables when it starts, so it is never empty here). Restart Umami afterwards.
7. **Rebuild the derived index** — restart the backend; Meilisearch
   re-indexes from Mongo. The wine vectors for the AI chat come back with the
   database itself.
8. **Point DNS at the new address** (Cloudflare), and move the firewall rule
   that limits SSH to your own address.
9. **Re-enable the backup timers** (`systemctl enable --now cellarion-backup.timer
   cellarion-backup-check.timer`) and make sure the healthchecks ping green
   from the new host before you stop watching.

Drill this on a throwaway VM once. A runbook you have never run is a guess.
