# Product modes

MySecureERP, built on ERPNext, has three modes. A customer can start on the first and move to the second or the third later without losing the company.

1. **Local.** The books run on this laptop or PC. An optional backup goes to an SD card or other removable disk. Nobody else's server is involved.
2. **Local, synchronised.** The books still run on this computer. An encrypted copy is stored on a server Logic Ethos runs. The server cannot read it. This is the zero-knowledge sync already sketched in `ARCHITECTURE.md`.
3. **Multi-user, server-assisted.** Several people work in the same company at once, and the ERPNext process runs on a server we operate. This is a product we intend to sell. It is not zero-knowledge. The section on mode 3 says exactly what that means.

ERPNext already has its own login. That login is the name, email and password on the "Create your ERPNext login" screen. It lets someone into the desk. It does not encrypt anything. If we ask for another secret, that secret is for encryption: a strong passphrase, a YubiKey or other FIDO2 key, a passkey, or the 24-word recovery phrase. Several people can each hold their own key, the way a password manager lets more than one person open the same vault with different keys.

Unlocking at app start is a different step from the ERPNext login. The app unwraps the data key first, then the desk asks for the ERPNext user. In the setup window the ERPNext login screen stays as it is. A later screen, **Protect your books**, creates the encryption slots.

This document is a design. It does not pretend the slots below are all built. Where the code already does something, it says so.

## The key model

One random 256-bit **data key** encrypts the books. Nobody types the data key. It is created with the operating system's random source (`os.urandom(32)` in `server/logicethos_zk/crypto.py` today).

The data key is wrapped, not copied, into **key slots**. Any one slot can unwrap it. This is the same shape as:

- LUKS, where several keyslots wrap one master key ([cryptsetup on-disk format](https://gitlab.com/cryptsetup/cryptsetup/-/wikis/LUKS-standard/on-disk-format.pdf), and the [cryptsetup FAQ](https://gitlab.com/cryptsetup/cryptsetup/-/wikis/FrequentlyAskedQuestions) on multiple passphrases).
- age, where one file key is wrapped to several recipients ([age](https://github.com/FiloSottile/age)).
- 1Password, where a vault key is wrapped by account keys the server cannot all assemble ([1Password Security Design](https://1passwordstatic.com/files/security/1password-white-paper.pdf)).

A slot stores only ciphertext: AES-256-GCM of the data key under a key-encryption key, with the associated data `logicethos-dek`. `wrap_key` / `unwrap_key` in `crypto.py` already do that. Adding a slot does not re-encrypt the books. Removing a slot that has never been used does not either. Revoking a person who has already unlocked is different, and is covered below.

### Slot types

| Slot | What the person holds | How the key-encryption key is made | Today |
| --- | --- | --- | --- |
| Strong passphrase | A memorable password, not the ERPNext password | Argon2id, then AES-GCM | Not built. The ERPNext password must not be reused here. |
| YubiKey or any FIDO2 key | The token | CTAP hmac-secret: the token computes HMAC-SHA256 over a salt we store. The HMAC key does not leave the token. | Designed and unit-tested with `MockHmacSecret`. A real token has not been enrolled in CI. |
| Passkey | A platform or roaming passkey | WebAuthn PRF extension (`hmac-secret` exposed to the web). The PRF output wraps the data key. | Not built. Same idea as the YubiKey slot, different API. |
| 24-word recovery phrase | The phrase, written on paper | BIP39, 256 bits of entropy. The first 32 bytes of the BIP39 seed wrap the data key. | Built. Shown once, three words confirmed, then the pending copy is shredded. |
| Per-person or per-device key | An X25519 secret key on that person's device | Their public key wraps the data key (age-style X25519 recipient). | Not built. `device.key` today is a random file on one computer, not a public key other people can be given. |

Sources for those choices:

- Argon2id parameters: [RFC 9106](https://www.rfc-editor.org/rfc/rfc9106). The first recommended parameter set is 2 GiB of memory, which is a poor fit for a laptop that is also starting MariaDB. The second recommended set is **64 MiB, 3 iterations, parallelism 4**. That is the default for the passphrase slot. It can be raised. A passphrase is low entropy, so this KDF is doing the real work. The 24-word phrase is not low entropy (256 bits), so it does not need Argon2id to be safe. It stays BIP39 ([BIP 39](https://github.com/bitcoin/bips/blob/master/bip-0039.mediawiki)) so the words mean the same thing in ten years. Today's code derives that key with PBKDF2-HMAC-SHA512, 2048 rounds, empty passphrase, and keeps the first 32 bytes (`phrase_kek`). That is the BIP39 seed, not a password hash. Leave it.
- FIDO2 hmac-secret: [CTAP 2.1, hmac-secret extension](https://fidoalliance.org/specs/fido-v2.1-ps-20210615/fido-client-to-authenticator-protocol-v2.1-ps-errata-20220621.html#sctn-hmac-secret-extension). Yubico's note on why the secret stays inside the token: [hmac-secret](https://developers.yubico.com/WebAuthn/). We do not use PIV. PIV can be told to export a key. We do not use age-plugin-yubikey. That plugin has to be installed on every restore.
- Passkeys: the [WebAuthn PRF extension](https://w3c.github.io/webauthn/#prf-extension) (Level 3). A passkey that does not support PRF cannot wrap a data key. The screen must say so and offer a YubiKey or the phrase instead. Do not pretend a login-only passkey encrypts anything.
- X25519: [RFC 7748](https://www.rfc-editor.org/rfc/rfc7748). age's recipient format is the model for "add a person by their public key" ([age recipients](https://github.com/FiloSottile/age)).

### Add and revoke

Adding a person enrolls a new slot. They bring a public key, or they enrol a YubiKey or passkey on this computer. The data key is wrapped to that slot. The books are not re-encrypted.

Revoking a person who might already have unwrapped the data key is not "delete the slot". They can have saved the 32 bytes. Revoke means:

1. Generate a new data key.
2. Wrap it to every remaining slot. The revoked slot is not wrapped.
3. Re-encrypt the local books and any cloud objects under the new data key.
4. Delete the old ciphertext after the new copy has been checked.

Until step 4 finishes, the old objects are still readable by anyone who kept the old data key. The screen should say that, and the job should keep running after the window closes.

`device.key` today wraps the data key so the phrase is not typed on every launch. It is mode 600 in the data directory and is never uploaded. That remains the "this computer, already unlocked" slot. Losing the laptop loses that file. The phrase, a YubiKey, a passkey, or another person's key still opens a copy.

### What the ERPNext password is not

The ERPNext password is checked by ERPNext. It is stored the way Frappe stores user passwords, inside the database. It is not a slot. Setup must not offer "use my ERPNext password for encryption". People reuse those, and resetting an ERPNext user must not be described as recovering the books.

## What is encrypted on disk today

**Cloud copies, yes. The live books on the laptop, no.**

Mode 2 encrypts, on the laptop, before anything is uploaded:

- the `mariadb-dump` (with the binlog position inside the object),
- the binlog tails,
- attachment files and their manifest.

The format is chunked AES-256-GCM under the data key (`encrypt` / `decrypt` in `crypto.py`). The hub stores those bytes and a size. It does not have the data key.

The live tree is not encrypted. In the data directory (`~/.local/share/mysecureerp`, or whatever folder was chosen):

- `mariadb/` is ordinary InnoDB files and binlogs,
- `sites/` holds the Frappe site, uploaded files, and bench backups,
- `secrets/` holds the MariaDB and Valkey passwords, mode 600, but the files are not encrypted,
- `redis/` holds Valkey's dump.

No MariaDB option turns on data-at-rest encryption. There is no `innodb_encrypt_tables`, no key-management plugin, and no encrypted container around the directory. A bench backup written to a chosen folder (`backup-location.json`) is a normal SQL dump and file archive. Anyone who can read that folder can read the books. Shutting the lid does not change that.

`server/logicethos_hub/volume.py` can create a gocryptfs volume with `sudo`. `ARCHITECTURE.md` already rejects that for the hub: the passphrase would be one we hold, and the mount would be plaintext to the operator. It is not the design for the laptop either, because it asks for root.

## Mode 1: local, and an SD card

The threat we can close without root is a stolen or copied disk while the app is not running. While the app is running, MariaDB and ERPNext have to see plaintext. Encryption at rest does not stop the person sitting at the logged-in laptop. The bubblewrap sandbox is not a boundary against that person.

What the laptop app does today: `secrets/`, `sites/`, `mariadb/` and `backups/` are sealed with the data key when MySecureERP exits, and opened again on the next start before MariaDB launches. The plaintext window is the time the app is intentionally running. Closing the window, quitting, SIGTERM, SIGINT, SIGHUP and a desktop logout all stop the supervisor and then seal. The supervisor is started with `PR_SET_PDEATHSIG`, so if the app is killed outright the database processes die with it. They can still leave plaintext behind, because a kill does not get to run the seal. The next start notices that, writes it in the installer log, seals the leftover files, and only then opens them if the books are actually going to run. A copy taken during that window, or while the app is open, is readable. There is no smaller window that still lets MariaDB run.

### Proposed approach

Put the whole data directory in one user-space encrypted filesystem, and feed it the unwrapped data key when the app starts.

**Preferred: gocryptfs** ([gocryptfs design](https://nuetzlich.net/gocryptfs/threat_model/)), AES-256-GCM per file, run as the user, no `sudo`. The master key of the filesystem is the data key, or a key the data key wraps. One mount covers InnoDB files, binlogs, attachments, secrets and local bench backups. MariaDB does not need to know.

Why not only MariaDB's own encryption: MariaDB can encrypt tablespaces with the `file_key_management` plugin ([MariaDB data-at-rest encryption](https://mariadb.com/kb/en/data-at-rest-encryption-overview/)). The server can be given the key at start and not write it into the config. That still leaves attachments, `secrets/`, the error log, and any backup folder outside InnoDB. Those are the files an SD card backup is made of. A plugin is a useful second lock later. It is not enough on its own.

Why not LUKS on a file: a loop device and `cryptsetup` need root on typical desktops. Mode 1 is user space. The welcome screen already says no admin rights are needed.

FUSE is the cost of gocryptfs. The AppImage was deliberately built so it does not need `libfuse.so.2`. gocryptfs needs a FUSE device (`/dev/fuse`), which on Ubuntu is fuse3. If `/dev/fuse` is missing, mode 1 still runs, the books are stored as they are today, and the Protect screen says the disk is not encrypted and why. We do not block the install on FUSE.

### SD card and other removable disks

Detect removable media instead of guessing a path:

- Linux: `removable` in `/sys/block/<name>/removable`, and the mount from udisks or `/run/media`.
- The existing "choose a backup folder" action stays for a fixed disk.

What gets written to the card is the same AES-GCM object we already upload, not a raw `.sql.gz`. A card formatted as exFAT can be read on another machine later, but only after a slot unwraps the data key. We do not ask the customer to LUKS-format the card. That usually needs root, and a LUKS card is useless on a phone or a Windows PC that does not have the volume mounted.

The status line keeps treating a local backup as the "this computer" backup. A backup that exists only on a card that is not plugged in is not a recent backup.

## Mode 2: local, plus zero-knowledge sync

This is the hub in `ARCHITECTURE.md` and `server/logicethos_zk/`. The laptop runs MariaDB. The hub is an object store over SSH. One Unix account per customer, `authorized_keys` restricted, no port forwarding. The account password is a transport credential (a hash on the hub, used to enrol an SSH key). It is not a slot and it cannot decrypt.

The slots above are how the laptop gets the data key. The bytes on the hub do not change when a slot is added. They change when the data key is rotated.

### New laptop, re-sync

Already specified, and proved in `server/prove_zk.py` for the phrase path:

1. Install the app. It does not have `device.key`.
2. Sign in with the account password. The hub enrols a new SSH key for this computer. Wrong passwords are rejected. The password never becomes the data key.
3. Unlock with any slot: the phrase, a YubiKey, a passkey with PRF, or a per-person key that was enrolled on the old computer.
4. Download the newest encrypted dump, the binlog tails, and the attachments. Decrypt on this computer. Load the dump. Replay binlogs from the position stored inside the dump.
5. Optionally sign the old computer out. Its SSH key is removed. Ciphertext stays. This computer writes a new `device.key` slot and keeps syncing.

The catch-up window is the binlog retention on the laptop that was uploading (14 days unless the edition says otherwise). A laptop that was offline longer than that needs the latest full dump, which is still encrypted.

## Mode 3: multi-user, and what we must not claim

ERPNext for several people at once is one database and one set of workers. If that process runs on our server, the server sees plaintext while it runs a query, renders a PDF, or builds a ledger. Wrapping the disk does not change that. The process has to decrypt to work. **True zero-knowledge is impossible for server-side ERPNext.** Marketing must not say "we cannot see your books" for mode 3.

Three real options:

**(i) Every user runs a local node. Our server only relays and merges ciphertext.** This stays zero-knowledge. It is a bad fit for ERPNext. Invoices, stock and the general ledger are not a document CRDT. Two people editing the same sales order offline will fork, and "merge" means an accountant, not an algorithm. We should not sell this as multi-user ERPNext.

**(ii) ERPNext runs in confidential computing.** The guest is an AMD SEV-SNP VM or an Intel TDX trust domain ([AMD SEV-SNP](https://www.amd.com/content/dam/amd/en/documents/epyc-technical-docs/white-papers/sev-snp-strengthening-vm-isolation-with-integrity-protection-and-more.pdf), [Intel TDX](https://www.intel.com/content/www/us/en/developer/tools/trust-domain-extensions/overview.html)). The disk is encrypted at rest under the customer's data key. The guest receives that key only after the customer's app, or a small release tool, checks the attestation quote against a measurement we publish. Our control plane does not store the data key. The host operator is outside the guest and, in the threat model AMD and Intel publish, cannot read guest memory.

What (ii) does **not** give us:

- It is not zero-knowledge. The ERPNext process inside the guest sees plaintext. A bug, a shell we leave open, or a malicious app we installed in the image can read the books.
- Attestation binds a measurement. It does not bind "Logic Ethos will never log a SQL statement". That is an operational rule: no query logs with row data, no support console with SQL, dumps leave the guest only as ciphertext under the customer's data key.
- SNP and TDX have had errata. We cite the current vendor advisory rather than claiming the hardware is perfect.

**(iii) Hybrid.** Mode 2 remains the copy the customer can always restore on a laptop. Mode 3 is an attested guest for the people who need to be in the same company during the day. The guest encrypts its dumps back to the same hub, with the same data key, so leaving mode 3 is a mode 2 restore.

### Recommendation

Sell mode 3 as **(iii) built on (ii)**. Do not build (i) as the product.

- Mode 2 is the zero-knowledge product. The sentence we can say is: the sync server stores ciphertext and does not have the data key.
- Mode 3 is "ERPNext hosted for your company, in an attested VM, disk encrypted with your key". The sentence we can say is: we cannot read the disk, and we release the key only to a guest whose attestation matches the build we published. The sentence we cannot say is: we cannot see the data. The application inside the guest can.

Customers who want zero-knowledge stay on mode 1 or mode 2. The upgrade screen says this in plain language before anyone moves to mode 3.

## Upgrades, without losing the company

Nothing in an upgrade deletes the data directory. A move is finished only after the new side has been opened and a backup has been taken.

**1 → 2.** Protect your books must already exist, or this upgrade creates the data key and at least two slots (the phrase, plus a passphrase or a key). Local files are encrypted as in mode 1 if FUSE is available. The app then creates the hub account, enrols an SSH transport key, and uploads a full encrypted dump, the binlogs and the attachments. The laptop keeps working throughout. If the upload fails, mode 1 is unchanged.

**1 → 3.** Same preparation of the data key. The customer is shown the mode 3 wording and has to accept that the attested server will process plaintext. We restore a bench backup inside the guest after attestation, then ask them to log in there and confirm the company is intact. The laptop copy is kept until they say so. If the guest restore fails, they are still on mode 1.

**2 → 3.** The hub already has ciphertext. The guest is restored from that ciphertext after the customer unlocks a slot and the attestation check passes. The hub remains the backup. Going back to mode 2 is "new laptop, re-sync" onto a computer, or simply continuing on the laptop that was already in mode 2. Mode 3 does not become the only copy.

**Revoke during any mode.** Follow the rotation steps above. A mode 3 guest must be given the new data key the same way it was given the old one (attestation, then release). Old hub objects are deleted only after the new generation is on the hub and the guest is open.

## Unlock from a phone

Not built. The owner wants an unlock that uses a smartphone and a QR code. Two different mechanisms get talked about as if they were the same thing. They are not.

**(a) FIDO2 hybrid transport.** The phone is a passkey authenticator. The computer shows a QR code (CTAP 2.2 hybrid, formerly caBLE). The phone scans it, the two devices speak Bluetooth Low Energy, and the phone performs a WebAuthn assertion. Chrome, Edge and Safari already do this for passkeys. Electron can use it only where Chromium's WebAuthn stack can reach a platform authenticator or a hybrid authenticator:

- Windows: Chromium uses the Windows WebAuthn API, which does hybrid QR with a phone. Electron's `navigator.credentials` can reach that on a current Electron.
- Mac: Chromium uses the system passkey UI, including hybrid QR, on recent macOS. Electron can reach it the same way.
- Linux: Chromium's hybrid support is behind the platform authenticator, and on Linux that stack is incomplete. `chrome://flags` and recent Chrome builds have had hybrid behind a flag or missing the Bluetooth side. Electron on Linux should not be treated as able to show a working phone QR until that Chromium build, on that distro, completes a hybrid assertion. A YubiKey over USB is the Linux path that exists today.

Hybrid still has to produce a 32-byte hmac-secret (or an equivalent PRF output) to wrap our data key. A passkey assertion that only signs a challenge does not unlock the books. The `hmac-secret` extension over hybrid is not something we have seen shipping in the phone authenticators, and the PRF extension is a newer, separate option. Until a phone authenticator returns that secret, hybrid QR unlocks a website login and does not unwrap the data key.

**(b) Our own companion app.** The phone runs a small app we ship. Pairing shows a QR code that contains an ephemeral X25519 public key and a pairing id, nothing that is itself a slot. The phone generates the slot secret, wraps it to that ephemeral key, and sends the ciphertext back. After pairing, the phone holds one key slot. An unlock is an approval on the phone: the computer shows a new QR (or the phone sees the request on the LAN), the phone unwraps its copy of the slot secret, and returns a wrap of the data key for this request only. The relay is either the local network, when both devices can see each other, or our server carrying ciphertext it cannot open. The server never holds the slot secret or the data key. This works the same on Linux, Windows and Mac because it does not depend on Chromium's WebAuthn stack. It does mean a second app, a pairing ceremony, and a phone that can be lost (the recovery phrase still exists for that).

(a) is the standard passkey QR, and it is the one people expect, but it does not yet give us an encryption key on Linux and it may not give us hmac-secret from the phone at all. (b) is more software for us to write, and it is the one that actually unlocks the books from a phone. Neither is in this build.

## Setup screens

Order, once this is built:

1. Welcome, then download, verify and install. Unchanged.
2. **Create your ERPNext login.** Name, email, password, confirm. This is the ERPNext administrator account. It is separate from the encryption password.
3. **Encryption.** One choice: No encryption, Password, or Security key. No encryption continues straight on, and the books stay in the clear until encryption is turned on later from Security settings. Turning it on encrypts the existing files. The security key page only asks for the key to be inserted and touched. The password page is next: required after Password, optional after a key. A password added after a key means both are required. The recovery phrase is the page after that, and the three-word check is the page after the words. No encryption skips both. The phrase cannot be removed. It can be replaced from Security settings, which is available after setup from the status-bar menu. This screen does not ask for sudo.
4. Done.

On a later launch, if `device.key` is present and the encrypted volume (or the current plaintext tree, until mode 1 encryption ships) opens, the app does not ask again. If `device.key` is missing, it asks for any other slot, then the ERPNext login. Those two prompts are never the same form.
