# MySecureERP

MySecureERP, built on ERPNext, for small UK businesses. Published by Logic Ethos Ltd.

A customer downloads the small MySecureERP app. It does not contain ERPNext. On first launch a setup wizard installs ERPNext from Frappe's official sources, plus the official MariaDB and Valkey images. The customer can see each source URL, licence and download size, and the app checks every file's sha256 before it unpacks it. The app does not ask them to install Docker Desktop, Python, Node, MariaDB or Redis.

A thin status line sits at the top of the window: last backup, cloud sync (Synced, Syncing, Offline, or Not set up), and whether a recovery key is confirmed. A coloured dot is green when the backup is recent, amber when it is overdue or the cloud is offline, and red when a backup has never succeeded or the last one failed. Click the line to open Backup. That dialog holds Back up now, Sync to cloud now, the backup folder, Restore from cloud, recent backups, and the recovery phrase or YubiKey. Backups are `bench backup --with-files`. Cloud copies are encrypted on the laptop before they leave. Logic Ethos cannot read them.

ERPNext and Frappe are GPL-3.0. This repository is GPL-3.0 for the same reason. See `LICENSE` and `NOTICE`.

ERPNext and Frappe are trademarks of Frappe Technologies Pvt. Ltd. MySecureERP is an independent product and is not affiliated with or endorsed by Frappe.

## Run a build you already have

Linux, from a checkout that has `build/rootfs` (see below):

```bash
cd desktop
npm install
npm start
```

Company data is stored in `~/.local/share/mysecureerp` (or `$XDG_DATA_HOME/mysecureerp`). Reinstalling or upgrading the app does not delete it. Set `LOGICETHOS_DATA_DIR` to put it somewhere else, and `LOGICETHOS_ROOTFS` if the rootfs is not at `build/rootfs`. The installed program lives in `~/.local/lib/mysecureerp`.

The first launch of this name looks for a SafeKeepBooks install. `~/.config/SafeKeepBooks`, `~/.local/share/safekeepbooks`, and `~/.local/lib/safekeepbooks` are moved to the MySecureERP paths when the new folders are not already in use, so keys and backups stay with the company. A data folder the customer chose themselves is left where it is. The `.deb` package name is `mysecureerp` and it declares `Replaces` and `Conflicts` for `safekeepbooks`, so apt removes the old package. The GitHub repository stays [QuietCarrier/SafeKeepBooks](https://github.com/QuietCarrier/SafeKeepBooks).

The first window asks for the administrator. The desk then asks for the company and chart of accounts; choose **United Kingdom**. Creating the site takes a few minutes and only happens once.

## Install on Ubuntu

On Ubuntu or Debian, the `.deb` is the simplest option. Install that package; apt also installs `bubblewrap`, which the app uses to start the books. The package also loads an AppArmor profile so Chromium's sandbox and bubblewrap work on Ubuntu 24.04 and later, where unprivileged user namespaces are restricted. An AppImage is published as well (`MySecureERP-<version>-x86_64.AppImage`). It runs on a stock Ubuntu without installing `libfuse2`. If user namespaces are blocked it opens anyway and explains how to allow the books runtime; the `.deb` is still the simplest way to get the full sandbox.

The first window welcomes you and asks for Continue. No admin rights are needed. Continue downloads ERPNext from Frappe's official source into `~/.local/share/mysecureerp` (Change location is there if you want another folder). A progress screen shows the step, a plain-English status, and the detailed log. The login it asks for is the password for your books on this computer, not your computer's password. The same log lines go to `~/.config/MySecureERP/logs` and the terminal. Reinstalling the app does not delete the data folder.

Developers can package that same small app with:

```bash
./scripts/package.sh editions/logic-ethos-uk.json
```

`MySecureERP-<version>-amd64.deb` and `MySecureERP-<version>-x86_64.AppImage` are written under `dist/`. The version matches `package.json`, or the `v*` tag when the package is built in GitHub Actions.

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

`editions/example-custom.json` renames the window and adds the hrms app. Extra apps are compiled in the image; the default edition does not, because the books application is already in the base image.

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
| Linux | `MySecureERP-<version>-amd64.deb` and `MySecureERP-<version>-x86_64.AppImage` | On Ubuntu or Debian, the `.deb` is the simplest option. It depends on `bubblewrap`. The AppImage runs without `libfuse2`. |
| Windows | `MySecureERP-<version>-windows-<arch>.exe` (when `package.sh` is run on Windows, or by CI) | Untested preview. One administrator prompt the first time, so WSL2 can be enabled. |
| macOS | `MySecureERP-<version>-mac-<arch>.dmg` (when run on macOS, or by CI) | Untested preview. macOS 13 or newer. |

CI is `.github/workflows/build.yml`. It packages the small app for Linux (AppImage and `.deb`), Windows (NSIS) and macOS (dmg) on **Build desktop** (`workflow_dispatch`) or a `v*` tag. A tag also publishes a GitHub Release. Windows and Mac jobs are untested previews and do not block the Linux release. `.github/workflows/test.yml` runs the unit tests on every push.

The tested set of images is `channel/stable.json`, signed with `channel/stable.sig`. The wizard installs those digests unless the customer turns on the advanced "latest upstream stable" option, which shows a warning. Publishing a new pin is described in `ARCHITECTURE.md`.

Unsigned Windows and macOS builds will be warned about by SmartScreen and Gatekeeper. Shipping to customers needs an Authenticode certificate and an Apple Developer ID. electron-builder reads the usual `CSC_LINK` / `WIN_CSC_LINK` environment when those certificates are present; this repo does not contain any.

## Upgrades

Ship a new rootfs built from a newer ERPNext tag. Leave the data directory where it is.

On the next launch the app compares the rootfs version with `release-marker` in the data directory. If ERPNext, Frappe or the edition changed, it takes a full backup and runs `bench migrate`. If migrate fails, the web UI stays down and the backup is kept under `sites/<site>/private/backups/`. Restoring is documented in `ARCHITECTURE.md`.

Rebuilding the same version does not migrate. The build timestamp is not part of the comparison.

## Backups

**Back up now**, inside the Backup dialog, runs `bench --site frontend backup --with-files`. The status line reads the timestamp back:

- **Healthy** (green): within 24 hours
- **Ageing** (amber): within 72 hours
- **Overdue** or **No backup yet** (red): older, or never

The edition file can change those hours (`backup.greenHours`, `backup.amberHours`). Seven backup groups are kept.

The bar shows two providers (`desktop/src/backup/provider.js`). **This computer** is a full `bench backup`. **Cloud sync** is the last encrypted upload and how far behind the hub is. The laptop MariaDB keeps row-based binary logs, GTID, a stable `server_id`, 14-day retention, and crash-safe flush, and it listens on `127.0.0.1` only. Those logs are encrypted on the laptop and pushed out. The hub never opens the database.

On a new computer the first screen offers two paths. **Create a new company** makes an empty set of books and a data key, then shows a 24-word recovery phrase once. You confirm three of the words. After that the phrase is wiped from the computer. **Restore from cloud** signs in with the account password (transport only), unlocks with the recovery phrase or a YubiKey, downloads the encrypted backup, binlogs and attachments, decrypts them on this computer, and rebuilds the company. The other computers can be signed out. You can also enrol more than one YubiKey; either the phrase or any enrolled key restores the data. **If you lose the phrase and every YubiKey, nobody can recover the data. Logic Ethos cannot reset it.** The account password cannot decrypt anything either.

## Sync hub

The hub stores ciphertext for each customer and nothing it can decrypt. There is no MariaDB on the hub and no server-held data key. Plan for about 100 laptops on 16 cores, 64 GB RAM and 2 TB NVMe: the hub is an object store plus sshd, so the RAM budget is the OS and the upload buffers, not a hundred database replicas. Sizing and the key split are in `ARCHITECTURE.md`.

```bash
export LOGICETHOS_HUB_ROOT=/var/lib/logicethos-hub
cd server
python3 -m logicethos_hub init
python3 -m logicethos_hub add-customer harbour --hub-host hub.example.com --out harbour.pair.json
python3 -m logicethos_hub list
python3 -m logicethos_hub status harbour
python3 -m logicethos_hub suspend-customer harbour
```

`add-customer` prints an account password once. That password signs a new computer in. It is not stored on the hub, and it is not the recovery phrase. `harbour.pair.json` is an SSH transport key for the first computer. It can upload and download ciphertext. It cannot decrypt it. Put it on that laptop as `cloud-pairing.json` inside the app data directory. A replacement computer does not need that file: it signs in with the account password and gets its own key.

To rehearse two customers, a disconnect, and a restore onto a fresh database:

```bash
python3 server/prove_zk.py
```

The script checks that hub objects do not contain the plaintext markers, that a row written while a laptop is offline is uploaded on the next push, and that the other customer's store does not contain the first customer's secret. It then signs in as a new computer with the account password (a wrong password is rejected), unlocks with the recovery phrase, rebuilds a fresh database from the encrypted backup and binlogs, restores the attachment, signs the old computer out, and uploads a further row from the replacement. YubiKey enrolment of two keys is in `server/tests/test_zk.py` with a mock of FIDO2 hmac-secret. A real key has to be plugged in; this VM has none.

## Development

```bash
python3 -m unittest tests.test_resolve_version tests.test_render_and_appliance
(cd server && python3 -m unittest tests.test_hub_logic tests.test_zk)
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
| `server/` | Zero-knowledge hub: ciphertext store, transport SSH, recovery phrase |
| `ARCHITECTURE.md` | Why this shape, and the trade-offs |

## Verification

Linux, bubblewrap, ERPNext **v16.54.0** / Frappe **16.55.2** (resolved at build time from the latest stable release, not hard-coded as the only option):

- The rootfs builds from `frappe/erpnext:v16.54.0` plus MariaDB and Valkey.
- The Electron window shows the status bar and the ERPNext login page.
- **Back up now** runs a full backup and the bar moves off "No backup yet".

On this same machine, `server/prove_zk.py` ran two simulated customers against a hub that has no MariaDB:

- Each laptop encrypted its dump, binlog tails, and an attachment, and pushed them over its own SSH transport key.
- The hub directories did not contain the plaintext markers. Alpha's secret was not in beta's store.
- A row written while alpha was offline was absent from the hub until the next push, then present.
- A fresh MariaDB, unlocked with alpha's recovery phrase only, replayed the base backup and the binlogs and got both rows and the attachment. Beta's row was not in that database.

`server/tests/test_zk.py` checks the BIP39 test vector, that a phrase and two mock YubiKeys unwrap the same data key, and that a quota rejects another object. No YubiKey was plugged into this VM.

Not verified on real Windows or macOS hardware, or on a 100-customer server, or with a physical YubiKey. WSL import, the Lima VM, code signing, an extra-app edition such as HRMS, and a laptop that really is on another network still need that hardware. The encrypted push and the phrase restore were proved here with containers on one host.
