# Architecture

Logic Ethos ERP is a desktop distribution of ERPNext for small UK businesses. The customer installs one application. They are not asked to install Docker Desktop, Python, Node, MariaDB or Redis.

## Decision

Ship one Linux appliance rootfs, and a thin native shell that starts it.

| Platform | How the rootfs runs | What the customer does |
| --- | --- | --- |
| Linux | [bubblewrap](https://github.com/containers/bubblewrap) user namespace. No daemon, no root. | Install the app. It starts. |
| Windows | `wsl --import` of the same rootfs (WSL2). | Approve one administrator prompt so Windows can enable WSL. Reboot if Windows asks. |
| macOS | Lima with Apple's Virtualization.framework (`vmType: vz`). | Install the app on macOS 13 or newer. No administrator password for the VM. |

The shell is Electron. ERPNext's desk is built and tested for Chromium. Electron embeds one Chromium on Windows, macOS and Linux, so a screen that works here works on the other two. Tauri would render the same HTML in WebView2, WKWebView and WebKitGTK, which is where Frappe UI bugs show up (printing, websockets, layout). The extra 150 MB of Chromium is small next to the ERP runtime.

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

Linux data directory: `$XDG_DATA_HOME/logicethos-erp` or `~/.local/share/logicethos-erp`

```
logicethos-erp/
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

Windows keeps that tree on the ext4 volume inside the WSL distro (`%LOCALAPPDATA%\Logic Ethos ERP\wsl`). MariaDB on DrvFs (`C:\...` via `/mnt/c`) corrupts under load, so the database is not placed on the Windows filesystem. Logical backups are what you copy out.

macOS keeps it on the Lima disk for the same reason. The Lima template mounts `~/Library/Application Support/Logic Ethos ERP/backups` so a finished backup can be copied to the host.

An application upgrade replaces the rootfs (or the WSL/Lima image of it) and never the data directory. On the next start the supervisor compares `/opt/logicethos/VERSION` with `release-marker`. If ERPNext, Frappe or the edition id changed, it runs `bench backup --with-files` and then `bench --site <site> migrate`. A failed migrate leaves the marker unchanged, leaves the backup in `sites/<site>/private/backups/`, and does not start the web server. Restore with:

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

`cloud` returns `available: false`. Its `details` name the intended transport: MariaDB replication, `binlog_format=ROW`, GTID. It does not open a socket. When that work starts, a new class implements the same methods and the edition sets `"backup": { "provider": "cloud" }`. The status object already has a free-form `details` bag for binlog file, GTID and replica lag.

## MariaDB, ready for that replica

`runtime/render_config.py` writes a complete `--defaults-file`, not a snippet dropped into Debian's `my.cnf`. With the default edition the server has:

- `log-bin`, `binlog-format = ROW`, `log-basename = logicethos`
- `server-id` stable per data directory, `gtid-domain-id`, `gtid-strict-mode = ON`
- `log-slave-updates = ON` so this laptop can sit in the middle of a topology later
- `binlog-expire-logs-seconds` = retention days × 86400 (14 days by default)
- `innodb-flush-log-at-trx-commit = 1`, `sync-binlog = 1`, doublewrite left on
- `innodb-use-native-aio = 0` because user namespaces often cannot use native AIO
- `bind-address = 127.0.0.1`

`STATEMENT` binlog format is rejected. Opening the port, or pointing `bind-address` at a private interface, is a deliberate edit in the edition or in `runtime-override.json`. Until cloud sync exists, the books are not reachable from the LAN.

Valkey (BSD-3-Clause) speaks the Redis protocol Frappe expects. Debian's Redis 8 package is the relicensed upstream, which does not combine cleanly with a GPL distribution, so the image installs `valkey-server`. There is no `maxmemory` eviction policy: this instance holds the job queue as well as the cache. The system of record is MariaDB.

## First run

The window opens immediately. The supervisor starts MariaDB and Valkey, then writes `state.json` with phase `needs-setup` if `sites/<name>/site_config.json` is missing. The shell shows a form for the administrator's name, email and password. Submitting writes `setup-request.json` (mode 600) and runs `bench new-site` with `--install-app erpnext`. The password is passed to bench as an argument because that is the interface bench offers; it is not written to the log. The request file is deleted as soon as it has been read.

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

## What has been run, and what has not

The Linux bubblewrap path is the one this repository can prove: build the rootfs, start it, load the ERPNext login page under the status bar, and take a backup that updates the bar. See the README for the result of that run.

Not yet run on real hardware:

- Windows installer, WSL enablement, and the reboot path.
- macOS Lima / Virtualization.framework, including Apple Silicon.
- Code signing (Authenticode, Apple Developer ID). Unsigned installers will be warned about by Windows SmartScreen and macOS Gatekeeper.
- A second edition that compiles an extra app such as HRMS. The manifest and the `bench get-app` step are in the build; the default image only adds MariaDB and Valkey on top of the official ERPNext image.
- Replica connection to a central MariaDB. The configuration is in place; the network path is not.
