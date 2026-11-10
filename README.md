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

The bar shows two providers (`desktop/src/backup/provider.js`). **This computer** is a full `bench backup`. **Cloud sync** is the hub replica: last sync time, replica lag, and whether the outbound tunnel is up. The laptop MariaDB already keeps row-based binary logs, GTID, a stable `server_id`, 14-day retention, and crash-safe flush. It listens on `127.0.0.1` only. The hub reaches it through a tunnel the laptop opens.

## Sync hub

One Linux server holds a read-only MariaDB replica and the attachments for each customer. Plan for about 100 laptops on 16 cores, 64 GB RAM and 2 TB NVMe. Sizing, key management, and why each choice was made are in `ARCHITECTURE.md`.

```bash
export LOGICETHOS_HUB_ROOT=/var/lib/logicethos-hub
cd server
python3 -m logicethos_hub init
python3 -m logicethos_hub add-customer harbour --hub-host hub.example.com --out harbour.pair.json
python3 -m logicethos_hub serve
python3 -m logicethos_hub list
python3 -m logicethos_hub suspend-customer harbour
python3 -m logicethos_hub remove-customer harbour --shred
```

`harbour.pair.json` is the only copy of that laptop's tunnel private key. Put it on the laptop as `cloud-pairing.json` inside the app data directory. The desktop app then opens the tunnel and rsyncs attachments. To rehearse the whole path on one machine, with two fake laptops:

```bash
python3 server/prove_sync.py
```

That script checks replication across a disconnect, that a second customer is unaffected, that a non-ERP database is not replicated, that attachment files land on the encrypted volume, and that destroying one customer's key does not unlock their ciphertext and does not touch the other customer.

## Development

```bash
python3 -m unittest tests.test_resolve_version tests.test_render_and_appliance
(cd server && python3 -m unittest tests.test_hub_logic)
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
| `server/` | Sync hub: per-customer replica, encrypted volume, SSH tunnel, `hubctl` |
| `ARCHITECTURE.md` | Why this shape, and the trade-offs |

## Verification

Linux, bubblewrap, ERPNext **v16.54.0** / Frappe **16.55.2** (resolved at build time from the latest stable release, not hard-coded as the only option):

- The rootfs builds from `frappe/erpnext:v16.54.0` plus MariaDB and Valkey.
- The Electron window shows the status bar and the ERPNext login page.
- **Back up now** runs a full backup and the bar moves off "No backup yet".

On this same machine, `server/prove_sync.py` ran the hub plus two simulated laptops:

- Each replica is its own MariaDB 11.8 container (128 MB buffer pool, `read_only`, GTID, TLS, `replicate-do-db=frontend`).
- A row written on a laptop while its tunnel was down did not appear on the hub, and did appear after the laptop dialled back in. The other laptop kept replicating the whole time.
- A table outside `frontend` was not replicated.
- An attachment file arrived through rsync and was not visible in the gocryptfs ciphertext.
- Suspending one customer closed their SSH key and left the other replica connected (`lagSeconds: 0`).
- Shredding the suspended customer's sealed key made their volume unmountable. The other customer's rows were still readable.

Not verified on real Windows or macOS hardware, or on a 100-customer server. WSL import, the Lima VM, code signing, an extra-app edition such as HRMS, and a laptop that really is on another network still need that hardware. The tunnel, replication, and encryption were proved here with containers on one host, which is the same software path, not the same network path.
