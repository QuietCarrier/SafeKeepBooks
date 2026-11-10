# Architecture

MySecureERP, built on ERPNext, is a desktop application for small UK businesses, published by Logic Ethos Ltd. The customer installs one application. They are not asked to install Docker Desktop, Python, Node, MariaDB or Redis.

ERPNext and Frappe are trademarks of Frappe Technologies Pvt. Ltd. MySecureERP is an independent product and is not affiliated with or endorsed by Frappe.

The three product modes (local, zero-knowledge sync, and multi-user server) and the key-slot design are in `docs/ARCHITECTURE-MODES.md`.

## Decision

Ship the small MySecureERP shell. It installs ERPNext from Frappe's official sources the first time it runs. The download is about 150 MB and does not contain ERPNext, MariaDB or Valkey.

| Platform | How the rootfs runs | What the customer does |
| --- | --- | --- |
| Linux | [bubblewrap](https://github.com/containers/bubblewrap) user namespace. No daemon, no root. | Install the app. The wizard downloads the official images. |
| Windows | `wsl --import` of the assembled rootfs (WSL2). | Approve one administrator prompt so Windows can enable WSL. Reboot if Windows asks. Untested preview. |
| macOS | Lima with Apple's Virtualization.framework (`vmType: vz`). | Install the app on macOS 13 or newer. No administrator password for the VM. Untested preview. |

The shell is Electron. ERPNext's desk is built and tested for Chromium. Electron embeds one Chromium on Windows, macOS and Linux, so a screen that works here works on the other two. Tauri would render the same HTML in WebView2, WKWebView and WebKitGTK, which is where Frappe UI bugs show up (printing, websockets, layout).

The wizard pulls OCI images with the registry v2 API (`desktop/src/oci`). It understands manifest lists, selects `linux/amd64` or `linux/arm64`, checks every blob's sha256 against the manifest, applies layer whiteouts, and resumes a partial download. Docker is not installed on the customer's machine. The unpacked ERPNext tree is the root the existing launchers start. MariaDB and Valkey stay in their own unpacked trees and are started beside it. MySecureERP then copies only its glue into `/opt/logicethos`: the entrypoint, the MariaDB crash-safety settings, and the backup and sync agent. The upstream trees are not otherwise modified, so the customer can compare them with the digests on screen.

## What was rejected

**Docker Desktop on the customer machine.** It is a second product to install, start and license. On Windows it is a Linux VM with a GUI in front of it. We would still be maintaining a Linux guest, plus Docker's prompts.

**A full virtual machine on every OS, including Linux.** It works, and it is the fallback if bubblewrap is unavailable, but on Linux it adds a kernel, a disk image and a slower first boot for no isolation benefit the customer asked for. bubblewrap already gives a private mount namespace and a private uid mapping.

**Native MariaDB and Python on Windows.** Frappe does not run natively on Windows. Bench, gunicorn, the realtime server and the Python wheels are Linux builds. Reimplementing that stack is not a distribution, it is a port.

**QEMU on all three desktops.** One mechanism, no WSL feature, no Lima. It is also the largest download, the slowest disk, and the most likely to need a hypervisor the laptop does not expose. WSL2 and Apple Virtualization are already on the machines we care about. QEMU remains a reasonable fallback for a locked-down Windows image that cannot enable WSL; it is not the default.

## Process layout

```
Electron window
  status bar (this repo)  +  webview of http://127.0.0.1:<webPort>
        |
        | spawn, signals, setup/backup commands
        v
OS launcher (launch-linux.sh | launch-windows.ps1 | launch-macos.sh)
        |
        v
Linux rootfs
  tini
    entrypoint.sh          MariaDB, Valkey, gunicorn, socket.io, worker, scheduler, nginx
    appliance.py           new-site, backup, migrate
```

On Linux the launcher is bubblewrap:

- The signed-in user is mapped to uid 1000, which is the `frappe` user inside the image. Bench refuses to run as root, and Valkey is happier this way.
- The network namespace is shared, so `127.0.0.1` in the rootfs is the laptop's localhost. Nothing binds to a public interface by default.
- The rootfs is the code. `/data` is a bind mount of the customer's data directory.

MariaDB listens on `127.0.0.1` only. nginx is the only process the window talks to. socket.io uses a Unix socket proxied at `/socket.io` on that same origin, which is what current Frappe does when it is not in dev-server mode.

## Data, and what an upgrade is allowed to touch

Linux install directory: `~/.local/lib/mysecureerp`

Linux data directory: `$XDG_DATA_HOME/mysecureerp` or `~/.local/share/mysecureerp`

```
mysecureerp/
  mariadb/                 InnoDB files and binlogs
  redis/                   Valkey AOF and dump (queues and cache, not the books)
  sites/                   Frappe sites, uploaded files, and bench backups
  logs/
  secrets/                 MariaDB root password, Valkey password, server_id
  generated/               rendered my.cnf, nginx.conf, ports.json
  state.json               what the status bar reads
  backup-status.json
  release-marker           edition + ERPNext + Frappe versions last migrated
```

Windows keeps that tree on the ext4 volume inside the WSL distro named `MySecureERP` (`%LOCALAPPDATA%\MySecureERP\wsl`). MariaDB on DrvFs (`C:\...` via `/mnt/c`) corrupts under load, so the database is not placed on the Windows filesystem. Logical backups are what you copy out. If a distro named `SafeKeepBooks` is already registered, the app keeps using that disk instead of importing a second one.

macOS keeps it on the Lima disk for the same reason. The Lima VM is named `MySecureERP`. The Lima template mounts `~/Library/Application Support/MySecureERP/backups` so a finished backup can be copied to the host. An existing Lima VM named `SafeKeepBooks` is reused, and its data directory is left in place.

On Linux the first launch moves `~/.config/SafeKeepBooks`, `~/.local/share/safekeepbooks` and `~/.local/lib/safekeepbooks` to the MySecureERP names when the destination is missing. A data folder recorded in `install.json` that is not the old default is reused. The `.deb` is named `mysecureerp` and replaces the `safekeepbooks` package. The GitHub repository name is unchanged.

An application upgrade of the shell does not touch the data directory. An ERPNext upgrade is the Update ERPNext command above: backup, then the new pinned digest, then migrate, then roll back the tree if migrate fails. On the next start the supervisor also compares `/opt/logicethos/VERSION` with `release-marker`. If ERPNext, Frappe or the edition id changed, it runs `bench backup --with-files` and then `bench --site <site> migrate`. A failed migrate leaves the marker unchanged, leaves the backup in `sites/<site>/private/backups/`, and does not start the web server. Restore with:

```bash
bench --site frontend restore /data/sites/frontend/private/backups/<stamp>-frontend-database.sql.gz \
  --with-public-files /data/sites/frontend/private/backups/<stamp>-frontend-files.tar \
  --with-private-files /data/sites/frontend/private/backups/<stamp>-frontend-private-files.tar
```

The build timestamp is not part of the marker. Rebuilding the same release does not migrate.

Shutting the window writes `shutdown.requested` and sends SIGTERM. The supervisor asks MariaDB to shut down with `mariadb-admin shutdown` before it exits, so the InnoDB log is flushed rather than crash-recovered next time.

## Editions

`editions/*.json` is the product. It is the frappe_docker `apps.json` list plus the name on the window, ports, MariaDB settings and backup thresholds. `scripts/build.sh --edition editions/example-custom.json` is a different product: different `productName`, and any app that is not the stock `frappe/erpnext` repository is `bench get-app`'d and `bench build`'d into the image.

`branch: "auto"` becomes `version-<major>` from the resolved ERPNext tag.

Version selection, first match wins:

1. `--erpnext-version` or `LOGICETHOS_ERPNEXT_VERSION`
2. `versions.erpnext` in the edition
3. `config/pin.json`
4. Highest stable semver on `releaseTrack` (`latest`, or a major such as `16`)

"Highest stable semver" is deliberate. GitHub's "latest" release is whatever was published most recently, and a v15 patch can be published after a v16 release.

A customer can override ports, the buffer pool or `serverId` without rebuilding by writing `/data/runtime-override.json` in the data directory. `serverId`, once written to `secrets/server-id`, is not regenerated. Replication identity has to survive upgrades.

## Backups and the cloud seam

The status bar calls a `BackupProvider`:

- `id`, `label`
- `describeCapabilities()`
- `getStatus()` → provider, availability, ISO timestamp, health, message, `details`
- `runBackup()`

`local` runs `bench --site <site> backup --with-files`, keeps the newest 7 groups of backup files, and records the timestamp in `backup-status.json`. Health is computed in the shell from that timestamp so it moves from green to amber to red as time passes without another backup. Defaults are 24 hours and 72 hours, set by the edition.

`cloud` reads `cloud-status.json`, written by `server/zk_agent.py` when a version-2 pairing file is present. It reports last upload, lag, and connection. It does not have the data key. The status bar also reads `keys/keystore.json` and keeps a warning up until the recovery phrase has been confirmed. The phrase itself is not in that status object.

## MariaDB on the laptop

`runtime/render_config.py` writes a complete `--defaults-file`, not a snippet dropped into Debian's `my.cnf`. With the default edition the server has:

- `log-bin`, `binlog-format = ROW`, `log-basename = logicethos`
- `server-id` stable per data directory, `gtid-domain-id`, `gtid-strict-mode = ON`
- `log-slave-updates = ON` so this laptop can sit in the middle of a topology later
- `binlog-expire-logs-seconds` = retention days × 86400 (14 days by default)
- `innodb-flush-log-at-trx-commit = 1`, `sync-binlog = 1`, doublewrite left on
- `innodb-use-native-aio = 0` because user namespaces often cannot use native AIO
- `bind-address = 127.0.0.1`

`STATEMENT` binlog format is rejected. Opening the port, or pointing `bind-address` at a private interface, is a deliberate edit in the edition or in `runtime-override.json`. Cloud sync does not need that port open: the laptop reads its own binlogs, encrypts them, and uploads the ciphertext.

Valkey (BSD-3-Clause) speaks the Redis protocol Frappe expects. Debian's Redis 8 package is the relicensed upstream, which does not combine cleanly with a GPL distribution, so the image installs `valkey-server`. There is no `maxmemory` eviction policy: this instance holds the job queue as well as the cache. The system of record is MariaDB.

## Channel manifest

`channel/stable.json` is the signed list of ERPNext, Frappe, MariaDB and Valkey versions the wizard may install. Frappe is not a separate image: its version is the one inside the official ERPNext image. Each component records the registry, the upstream source URL, the licence, the index digest, and the `linux/amd64` and `linux/arm64` image digests with their compressed sizes. `channel/stable.sig` is an Ed25519 signature over the exact file bytes. `channel/public.pem` is the public key shipped in the app. A manifest that does not verify is refused.

By default the wizard installs only those digests. The advanced option "latest upstream stable" resolves the same tag at the registry, shows a warning, and still checks each blob against the manifest it just fetched.

To publish a new pin after an ERPNext release:

1. Run the new image through the wizard on a test machine: pull, verify, create a site, log in, and migrate a copy of a company.
2. Record the index digest and both platform digests with `node desktop/src/oci/cli.js digest --image frappe/erpnext --reference vX.Y.Z` (and the same for `mariadb` and `valkey/valkey`).
3. Edit `channel/stable.json`. Read the Frappe version from `frappe/__init__.py` inside the verified image and write it on the Frappe row.
4. Sign it with the publisher's private key, which is not in this repository: `node scripts/sign-channel.js /path/to/channel-private.pem`.
5. Commit the manifest, the signature and, only if the key was rotated, `channel/public.pem`. Tag a MySecureERP release.

## Update ERPNext

File → Update ERPNext compares the installed image digest with the pinned digest. If they differ it backs up first, pulls the new pinned digest into a staging directory, swaps it into place, reapplies the glue, and runs `bench migrate`. If migrate fails, the previous tree is put back and the backup is kept. The same state machine is `desktop/src/setup/update.js`.

## Add apps

Add apps is not built. The design is in `desktop/src/setup/add-apps.js`: an app such as HRMS would be added from its official image or Git repository, pinned in the channel manifest the same way ERPNext is, after a backup. A failed install restores the previous app list. The menu item explains that and does not change the site.

## First run

The wizard walks through Welcome, what will be installed, the data folder, the download with per-layer progress and the registry path, verification (each digest and the word "verified"), installing the glue, creating the site and administrator, then the 24-word recovery phrase or a YubiKey and optional cloud backup.

After that, the supervisor starts MariaDB and Valkey from their official images and ERPNext from its image. It writes `state.json` with phase `needs-setup` if `sites/<name>/site_config.json` is missing. Submitting the administrator form writes `setup-request.json` (mode 600) and runs `bench new-site` with `--install-app erpnext`. The password is passed to bench as an argument because that is the interface bench offers; it is not written to the log. The request file is deleted as soon as it has been read.

After the site exists, the administrator's email and name are set, System Settings are pointed at the United Kingdom and `Europe/London`, and `developer_mode` is left off. ERPNext's own setup wizard still runs in the desk, because that is what creates the company and the UK chart of accounts. The form tells the user to pick United Kingdom there.

## Trade-offs

| | Linux bubblewrap | Windows WSL2 | macOS Lima / vz | Docker Desktop | QEMU everywhere |
| --- | --- | --- | --- | --- | --- |
| Installer size | Rootfs ~2–4 GB plus ~150 MB Electron | Same rootfs, imported into a VHDX | Same rootfs plus a small Lima/kernel | Docker Desktop installer plus images | QEMU binaries plus rootfs plus kernel |
| Administrator rights | None | Once, to enable WSL. Import itself is per-user after that | None on macOS 13+ for Virtualization.framework | Yes, and a Docker account on some builds | Usually none; hypervisor access varies |
| Licensing | GPL-3.0 distribution. No Docker subscription. Valkey instead of Redis 8 | Same, plus WSL which is part of Windows | Same, plus Lima (Apache-2.0) | Docker Desktop has a commercial licence for larger organisations | QEMU is GPL |
| First start | Extract or bind the rootfs, init MariaDB, then `bench new-site` (several minutes, once) | WSL import, then the same init. First enable of WSL can require a reboot | Lima creates a VM, then the same init | Pull images, start the daemon, then init | Boot a VM, then the same init. Slowest disk |
| Upgrades | Replace the rootfs directory. Data directory stays. `bench migrate` after a backup | Import is painful in place; ship a new rootfs and keep the existing VHDX's `/data`, or export/import with the data volume preserved | Replace the image, keep the data disk | `docker pull`, then migrate the volume | Replace the disk's rootfs layer, keep the data disk |
| Where the data lives | Normal directory on the user's filesystem. Easy to back up and to see | ext4 inside the WSL VHDX. Back up with `bench backup`, not by copying the VHDX while MariaDB is open | Lima disk. Same rule | A Docker volume, which customers cannot find | A disk image |
| Day-to-day speed | Native processes | Near native | Near native on Apple Silicon and Intel | Near native, plus the daemon | Slowest, especially without a hypervisor |

`innodb_flush_log_at_trx_commit=1` and `sync_binlog=1` make commits slower than the database defaults. That is the right trade for accounting data on a laptop that gets its lid closed.

Binlogs grow with use. Fourteen days is the default cap so a laptop disk does not fill up; raise `mariadb.binlog.retentionDays` if the replica might be offline longer than that. The local backup pruner keeps seven full backup groups for the same reason.

## Build

`scripts/build.sh` resolves the version, builds `runtime/Dockerfile` `FROM frappe/erpnext:<tag>`, installs MariaDB and Valkey, exports a rootfs tarball and extracts it to `build/rootfs`. Docker is a build tool. The Dockerfile's entrypoint is the same `entrypoint.sh` the desktop launches, so `docker run` is a debugging convenience, not the product.

GitHub Actions (`.github/workflows/build.yml`) builds that rootfs once on Ubuntu, then a matrix of Windows, macOS and Linux packages the Electron shell. The Linux job is the one that can actually boot the rootfs.

## Security notes

- Web, MariaDB and Valkey bind to `127.0.0.1` unless an edition or `runtime-override.json` says otherwise.
- The Electron host page is sandboxed, with context isolation. The ERPNext webview is a separate guest. Navigation off the local origin is handed to the system browser.
- The bubblewrap sandbox is not a security boundary against the person sitting at the laptop. It is there so the app does not need root and does not see the rest of the filesystem as `/`.
- Passwords for MariaDB and Valkey are generated on first start and stored mode 600 under `secrets/`.

## Sync hub

The hub is a ciphertext store. Logic Ethos must not be able to read a customer's books, so the hub does not run MariaDB and it does not hold a decryption key. A lost laptop is recovered by restoring an encrypted base backup and replaying encrypted binlogs on a new computer, after the customer unlocks them.

```
laptop
  data key (random 256-bit, stays on the device)
    wrapped by a 24-word BIP39 phrase
    wrapped again by each enrolled YubiKey (FIDO2 hmac-secret)
    wrapped for daily use by device.key, which is never uploaded
  MariaDB (ROW binlog, 14 days, 127.0.0.1)
    |  encrypt dump, binlog bytes, attachment chunks
    v
  SSH transport key  ---- different key, command-only, no port forward
    |
hub sshd, one Unix account per customer
    objects/<sha256>     opaque ciphertext
    meta.json            size, time, kind, quota
```

### What is pushed

While the laptop is online it uploads three kinds of ciphertext:

1. A periodic full dump (`mariadb-dump --single-transaction --master-data=2 --flush-logs`). The binlog file and position are inside the encrypted object, so the hub cannot tell them apart from the dump.
2. The bytes appended to each binlog file since the last push. After a disconnect the next push sends the tail. The laptop keeps 14 days of binlogs, so that is the catch-up window. Online, the gap is one push interval: the proof path pushes immediately, and the intended steady state is well under a minute.
3. Attachments, one encrypted object per file, deduplicated by a hash that stays in the laptop's cursor. The hub stores the ciphertext hash only, so it does not learn which files are identical. A manifest, also encrypted, maps paths to those objects.

Restore on a new machine is a first-run choice, **Restore from cloud**. The customer signs in with the account password. That password is a transport credential: the hub stores a SHA-512 crypt hash and uses it for SSH password authentication, and a successful sign-in enrols a new SSH key for this computer. The password is not the data key. The app then asks for the recovery phrase, or a YubiKey, and only then decrypts. It downloads the newest base backup, every binlog segment and the attachments, shows each step, loads the dump, and runs `mariadb-binlog --start-position` from the dump's position. The other computers can be signed out in the same pass: their keys are removed from `authorized_keys` and they can no longer upload. The ciphertext stays. This computer keeps the data key wrapped by a new `device.key` and continues syncing with its own transport key.

### Why this is not a replica

A live MariaDB replica on the hub would be plaintext in that process, or it would need a key the hub holds. Either one means Logic Ethos can read the books. gocryptfs or LUKS with a server-held passphrase has the same property: the operator who mounts the volume can read it. Those designs are not used. `server/prove_sync.py` and `server/laptop_agent.py` exit with a pointer at the zero-knowledge path so they are not run by habit.

### Keys

The data key is 32 random bytes created on first launch. The recovery phrase is a 24-word BIP39 mnemonic. The key-encryption key is the first 32 bytes of the BIP39 seed (PBKDF2-HMAC-SHA512, empty passphrase, 2048 rounds). The phrase is shown once, then the customer types three words from it. The pending copy is overwritten and deleted. It is not written to the hub and not written into a log.

YubiKey backup uses FIDO2 hmac-secret rather than age-plugin-yubikey or a PIV slot. hmac-secret computes HMAC-SHA256 inside the key from a salt the laptop stores; the HMAC key does not leave the token, and each token can wrap the same data key. age-plugin-yubikey needs the `age` recipient format and a plugin on every restore. PIV can be told to export a key, which is the wrong default for a backup that must stay inside the token. More than one key can be enrolled. Either the phrase or any one of those keys unwraps the data key. The tests use `MockHmacSecret`, which does the same HMAC in process. A real enrolment needs the key plugged in and a CTAP dialogue; the desktop button reports that no key responded when none is present.

`device.key` wraps the data key for ordinary runs so the phrase is not typed every time. It is mode 600 in the app data directory and is never uploaded. Losing the laptop loses `device.key`. The phrase or a YubiKey still opens the hub copies.

**If the customer loses the phrase and every enrolled YubiKey, the data cannot be recovered by anyone, including Logic Ethos.** There is no master key on the server to fall back to.

The SSH key in the pairing file is a different key. It authenticates `put`, `get`, and `list` for that customer. `authorized_keys` is `restrict` with no port forwarding, so it cannot publish the laptop's database. Suspending a customer truncates that file. Other customers are other Unix accounts. Quotas are per customer, default 20 GiB, and a full quota rejects the next object. `list` returns sizes and times only.

### Desktop status

The bar shows the local bench backup and the cloud upload side by side. Until `keys/keystore.json` says the phrase was confirmed, a strip across the window says that losing the phrase and every YubiKey makes the data unrecoverable, and offers the ceremony. **Back up now** is still the local full backup. Cloud sync is the encrypted push, not a second button.

## What has been run, and what has not

The Linux bubblewrap path has been run: the rootfs starts, the ERPNext login page loads under the status bar, and a backup updates the bar. `server/prove_zk.py` has been run on this host with two MariaDB containers acting as laptops and a hub that stores only ciphertext. The same run signs a third computer in with the account password, unlocks with the recovery phrase, rebuilds the database and attachment, signs the original computer out, and uploads another encrypted row from the replacement. See the README for the result.

Not yet run on real hardware:

- Windows installer, WSL enablement, and the reboot path.
- macOS Lima / Virtualization.framework, including Apple Silicon.
- Code signing (Authenticode, Apple Developer ID). Unsigned installers will be warned about by Windows SmartScreen and macOS Gatekeeper.
- A second edition that compiles an extra app such as HRMS. The manifest and the `bench get-app` step are in the build; the default image only adds MariaDB and Valkey on top of the official ERPNext image.
- A laptop on another network. The encrypted push was proved with containers on this host. The packets went through SSH to `127.0.0.1`, not through a customer firewall.
- A physical YubiKey. Enrolment of two keys is unit-tested with a mock of hmac-secret. The desktop button looks for a FIDO2 device and stops when none answers.
