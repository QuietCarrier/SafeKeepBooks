# Logic Ethos ERP

Desktop ERPNext for small UK businesses, published by Logic Ethos Ltd.

A customer downloads one installer. The app opens a window, asks who the administrator is, and shows ERPNext. It does not ask them to install Docker Desktop, Python, Node, MariaDB or Redis. MariaDB, Valkey (Redis-compatible), Python, Node and the Frappe site are inside a Linux rootfs that the app starts itself.

The window has a status bar along the top: backend state, when the last full backup was taken (relative and absolute time), whether that backup is healthy, and a **Back up now** button. Backups are `bench backup --with-files`. A cloud provider can be plugged in later; the MariaDB server is already configured for row-based replication.

ERPNext and Frappe are GPL-3.0. This repository is GPL-3.0 for the same reason. See `LICENSE` and `NOTICE`.

## Run a build you already have

Linux, from a checkout that has `build/rootfs` (see below):

```bash
cd desktop
npm install
npm start
```

Company data is stored in `~/.local/share/logicethos-erp` (or `$XDG_DATA_HOME/logicethos-erp`). Reinstalling or upgrading the app does not delete it. Set `LOGICETHOS_DATA_DIR` to put it somewhere else, and `LOGICETHOS_ROOTFS` if the rootfs is not at `build/rootfs`.

The first window asks for the administrator. ERPNext then asks for the company and chart of accounts; choose **United Kingdom**. Creating the site takes a few minutes and only happens once.

## Build the runtime

Docker is required on the **build** machine. It is not required on the customer's machine.

```bash
./scripts/build.sh --edition editions/logic-ethos-uk.json
```

That command:

1. Resolves the ERPNext version (see pinning below).
2. Builds `runtime/Dockerfile` from `frappe/erpnext:<tag>` plus MariaDB and Valkey.
3. Writes `build/rootfs`, `build/logicethos-runtime.tar` and `build/logicethos-runtime.tar.zst`.

A different product is the same command with another manifest:

```bash
./scripts/build.sh --edition editions/example-custom.json
```

`editions/example-custom.json` renames the window and adds Frappe HR. Extra apps are compiled in the image; the default edition does not, because ERPNext is already in the official image.

Pin a release in any of these ways. The first one that is set wins:

| Order | Where |
| --- | --- |
| 1 | `./scripts/build.sh --erpnext-version v16.54.0` or `LOGICETHOS_ERPNEXT_VERSION` |
| 2 | `versions.erpnext` inside the edition file |
| 3 | `config/pin.json` |
| 4 | Highest stable semver on `releaseTrack` (`latest`, or `16`, or `15`) |

`config/pin.json` ships with `"erpnext": null`, which means "resolve at build time".

## Installers

From a machine with the rootfs already built:

```bash
./scripts/package.sh editions/logic-ethos-uk.json
```

| OS | What the script produces | Customer install |
| --- | --- | --- |
| Linux | `dist/LogicEthos-ERP-linux-x64-installer.tar.zst`, plus a `.deb` and an AppImage of the shell | Unpack the tar and run `./install-linux.sh`. That installs a menu entry for the current user. No root. The `.deb` depends on `bubblewrap` and is the Electron shell; the tar is the full install because it also carries the runtime. |
| Windows | NSIS `.exe` and `.msi` (when `package.sh` is run on Windows, or by CI) | One administrator prompt the first time, so WSL2 can be enabled. A reboot if Windows asks. The app imports the rootfs with `wsl --import`. |
| macOS | `.dmg` (when run on macOS, or by CI) | macOS 13 or newer. Lima starts the rootfs with Apple's Virtualization framework. No Docker Desktop. |

CI is `.github/workflows/build.yml`: one Ubuntu job builds the rootfs, then a matrix packages Windows, macOS and Linux. Run it with **Build desktop** (`workflow_dispatch`) or by pushing a `v*` tag. `.github/workflows/test.yml` runs the unit tests on every push.

Unsigned Windows and macOS builds will be warned about by SmartScreen and Gatekeeper. Shipping to customers needs an Authenticode certificate and an Apple Developer ID. electron-builder reads the usual `CSC_LINK` / `WIN_CSC_LINK` environment when those certificates are present; this repo does not contain any.

## Upgrades

Ship a new rootfs built from a newer ERPNext tag. Leave the data directory where it is.

On the next launch the app compares the rootfs version with `release-marker` in the data directory. If ERPNext, Frappe or the edition changed, it takes a full backup and runs `bench migrate`. If migrate fails, the web UI stays down and the backup is kept under `sites/<site>/private/backups/`. Restoring is documented in `ARCHITECTURE.md`.

Rebuilding the same version does not migrate. The build timestamp is not part of the comparison.

## Backups

**Back up now** runs `bench --site frontend backup --with-files`. The status bar reads the timestamp back:

- **Healthy** (green): within 24 hours
- **Ageing** (amber): within 72 hours
- **Overdue** or **No backup yet** (red): older, or never

The edition file can change those hours (`backup.greenHours`, `backup.amberHours`). Seven backup groups are kept.

The bar talks to a provider interface (`desktop/src/backup/provider.js`). `local` is implemented. `cloud` is a stub: it reports that cloud sync is not set up and does not send anything. A later provider can replicate this laptop's MariaDB to a central server. The bundled server already has binary logging in `ROW` format, GTID, a stable `server_id`, 14-day retention, and crash-safe flush (`innodb_flush_log_at_trx_commit=1`, `sync_binlog=1`). It listens on `127.0.0.1` only, until that replication path is opened on purpose.

## Development

```bash
python3 -m unittest tests.test_resolve_version tests.test_render_and_appliance
cd desktop && node --test test/*.test.js
```

`LOGICETHOS_DEVTOOLS=1 npm start` opens DevTools. Inside this kind of container the app turns off the Chromium sandbox and GPU by itself; on a normal desktop it does not.

## Layout

| Path | Role |
| --- | --- |
| `editions/` | One file per product. Branding, apps, ports, MariaDB, backup policy |
| `config/pin.json` | Optional repo-wide ERPNext pin |
| `scripts/build.sh` | Resolve version, build and export the rootfs |
| `scripts/resolve_version.py` | Latest stable tag, or a pin |
| `scripts/package.sh` | Electron installers |
| `runtime/` | Dockerfile, supervisor, MariaDB/nginx/Valkey templates, per-OS launchers |
| `desktop/` | Electron shell and the status bar |
| `ARCHITECTURE.md` | Why this shape, and the trade-offs |

## Verification

Linux, bubblewrap, ERPNext **v16.54.0** / Frappe **16.55.2** (resolved at build time from the latest stable release, not hard-coded as the only option):

- The rootfs builds from `frappe/erpnext:v16.54.0` plus MariaDB and Valkey.
- The Electron window shows the status bar and the ERPNext login page.
- **Back up now** runs a full backup and the bar moves off "No backup yet".

Not verified on real Windows or macOS hardware. WSL import, the Lima VM, code signing, and an extra-app edition such as HRMS are implemented and covered by the CI workflow, and still need a machine of that OS. Details and trade-offs are in `ARCHITECTURE.md`.
