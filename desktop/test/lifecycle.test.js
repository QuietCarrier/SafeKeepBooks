"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { booksNeedProtection, hasPlaintext, siteAlreadyCreated, realSlots, recoveryNeeded, installIsComplete, discardUncommittedSetup, booksMenuEnabled } = require("../src/lifecycle");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mysecureerp-life-"));
}

test("an older site with no version-2 slot still needs protection", () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, "sites", "frontend"), { recursive: true });
  fs.writeFileSync(path.join(dir, "sites", "frontend", "site_config.json"), "{}");
  fs.mkdirSync(path.join(dir, "keys"), { recursive: true });
  fs.writeFileSync(path.join(dir, "keys", "pending-phrase"), "secret");
  fs.writeFileSync(path.join(dir, "keys", "keystore.json"), JSON.stringify({ slots: [{ type: "device" }] }));
  assert.equal(booksNeedProtection(dir), true);
  assert.equal(siteAlreadyCreated(dir), true);
  assert.deepEqual(realSlots(dir), []);
});

test("an unfinished recovery phrase still needs the phrase step", () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, "keys"), { recursive: true });
  fs.writeFileSync(path.join(dir, "keys", "keystore.json"), JSON.stringify({
    version: 2,
    slots: [{ type: "device" }, { type: "passphrase" }],
  }));
  fs.writeFileSync(path.join(dir, "keys", "pending-phrase"), "one two");
  assert.equal(booksNeedProtection(dir), true);
});

test("no encryption does not ask for a recovery phrase", () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, "keys"), { recursive: true });
  fs.writeFileSync(path.join(dir, "keys", "encryption-off"), "off\n");
  fs.writeFileSync(path.join(dir, "keys", "keystore.json"), JSON.stringify({
    version: 2,
    slots: [{ type: "device" }],
  }));
  assert.equal(recoveryNeeded(dir), false);
});

test("encryption without a phrase still needs the phrase", () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, "keys"), { recursive: true });
  fs.writeFileSync(path.join(dir, "keys", "keystore.json"), JSON.stringify({
    version: 2,
    slots: [{ type: "device" }, { type: "passphrase" }],
  }));
  assert.equal(recoveryNeeded(dir), true);
  fs.writeFileSync(path.join(dir, "keys", "keystore.json"), JSON.stringify({
    version: 2,
    slots: [{ type: "device" }, { type: "passphrase" }, { type: "phrase" }],
  }));
  assert.equal(recoveryNeeded(dir), false);
});

test("no encryption is a remembered choice", () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, "keys"), { recursive: true });
  fs.mkdirSync(path.join(dir, "sites", "frontend"), { recursive: true });
  fs.writeFileSync(path.join(dir, "sites", "frontend", "site_config.json"), "{}");
  fs.writeFileSync(path.join(dir, "keys", "encryption-off"), "off\n");
  assert.equal(booksNeedProtection(dir), false);
});

test("a version-2 passphrase slot is already protected", () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, "sites", "frontend"), { recursive: true });
  fs.writeFileSync(path.join(dir, "sites", "frontend", "site_config.json"), "{}");
  fs.mkdirSync(path.join(dir, "keys"), { recursive: true });
  fs.writeFileSync(path.join(dir, "keys", "keystore.json"), JSON.stringify({
    version: 2,
    slots: [{ type: "device" }, { type: "passphrase" }],
  }));
  assert.equal(booksNeedProtection(dir), false);
  assert.equal(realSlots(dir).length, 1);
});

test("a downloaded runtime without a site is not a finished install", () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, "runtime", "erpnext", "opt", "logicethos"), { recursive: true });
  fs.writeFileSync(path.join(dir, "runtime", "erpnext", "opt", "logicethos", "entrypoint.sh"), "#!/bin/sh\n");
  fs.mkdirSync(path.join(dir, "keys"), { recursive: true });
  fs.writeFileSync(path.join(dir, "keys", "encryption-off"), "off\n");
  fs.writeFileSync(path.join(dir, "setup-request.json"), JSON.stringify({ email: "remembered@example.com" }));
  assert.equal(siteAlreadyCreated(dir), false);
  assert.equal(installIsComplete(dir), false);
  const removed = discardUncommittedSetup(dir);
  assert.equal(fs.existsSync(path.join(dir, "keys")), false);
  assert.equal(fs.existsSync(path.join(dir, "setup-request.json")), false);
  assert.equal(fs.existsSync(path.join(dir, "runtime", "erpnext", "opt", "logicethos", "entrypoint.sh")), true);
  assert.ok(removed.includes("keys"));
});

test("a failed database setup is discarded and is not a finished install", () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, "sites"), { recursive: true });
  fs.writeFileSync(path.join(dir, "sites", "apps.txt"), "frappe\nerpnext\n");
  fs.writeFileSync(path.join(dir, "sites", "common_site_config.json"), "{}");
  fs.symlinkSync("/opt/logicethos/assets", path.join(dir, "sites", "assets"));
  fs.mkdirSync(path.join(dir, "mariadb"), { recursive: true });
  fs.writeFileSync(path.join(dir, "setup-failed"), "apps.txt Not Found\n");
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ phase: "error" }));
  fs.mkdirSync(path.join(dir, "setup-staging", "keys"), { recursive: true });
  fs.writeFileSync(path.join(dir, "setup-staging", "keys", "encryption-off"), "off\n");
  fs.mkdirSync(path.join(dir, "runtime", "erpnext"), { recursive: true });
  fs.writeFileSync(path.join(dir, "runtime", "erpnext", "keep"), "image");
  assert.equal(installIsComplete(dir), false);
  const removed = discardUncommittedSetup(dir);
  assert.equal(fs.existsSync(path.join(dir, "sites")), false);
  assert.equal(fs.existsSync(path.join(dir, "setup-failed")), false);
  assert.equal(fs.existsSync(path.join(dir, "setup-staging")), false);
  assert.equal(fs.existsSync(path.join(dir, "mariadb")), false);
  assert.equal(fs.readFileSync(path.join(dir, "runtime", "erpnext", "keep"), "utf8"), "image");
  assert.ok(removed.includes("setup-failed"));
});

test("a killed install that already wrote site_config is discarded", () => {
  const dir = tempDir();
  const site = path.join(dir, "sites", "frontend");
  fs.mkdirSync(site, { recursive: true });
  fs.writeFileSync(path.join(site, "site_config.json"), "{}");
  fs.mkdirSync(path.join(dir, "mariadb"), { recursive: true });
  fs.writeFileSync(path.join(dir, "mariadb", "ibdata1"), "partial");
  fs.mkdirSync(path.join(dir, "secrets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "secrets", "init.sql"), "secret");
  fs.mkdirSync(path.join(dir, "setup-staging", "keys"), { recursive: true });
  fs.writeFileSync(path.join(dir, "setup-staging", "keys", "encryption-off"), "off\n");
  fs.mkdirSync(path.join(dir, "setup.lock"), { recursive: true });
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ phase: "creating-site" }));
  fs.mkdirSync(path.join(dir, "runtime", "erpnext"), { recursive: true });
  fs.writeFileSync(path.join(dir, "runtime", "erpnext", "keep"), "image");
  assert.equal(siteAlreadyCreated(dir), true);
  assert.equal(installIsComplete(dir), false);
  const removed = discardUncommittedSetup(dir);
  assert.equal(fs.existsSync(site), false);
  assert.equal(fs.existsSync(path.join(dir, "mariadb")), false);
  assert.equal(fs.existsSync(path.join(dir, "secrets")), false);
  assert.equal(fs.existsSync(path.join(dir, "setup-staging")), false);
  assert.equal(fs.existsSync(path.join(dir, "setup.lock")), false);
  assert.equal(fs.existsSync(path.join(dir, "state.json")), false);
  assert.equal(fs.readFileSync(path.join(dir, "runtime", "erpnext", "keep"), "utf8"), "image");
  assert.ok(removed.includes("sites"));
});

test("an older site with no setup in progress is not discarded", () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, "sites", "frontend"), { recursive: true });
  fs.writeFileSync(path.join(dir, "sites", "frontend", "site_config.json"), "{}");
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ phase: "running" }));
  assert.equal(booksNeedProtection(dir), true);
  assert.deepEqual(discardUncommittedSetup(dir), []);
  assert.equal(fs.existsSync(path.join(dir, "sites", "frontend", "site_config.json")), true);
});

test("a sealed site is still a finished install and is not discarded", () => {
  const dir = tempDir();
  const site = path.join(dir, "sites", "frontend");
  fs.mkdirSync(site, { recursive: true });
  fs.writeFileSync(path.join(site, "site_config.json.leenc"), "sealed");
  fs.mkdirSync(path.join(dir, "keys"), { recursive: true });
  fs.writeFileSync(path.join(dir, "keys", "keystore.json"), JSON.stringify({
    version: 2,
    slots: [{ type: "device" }, { type: "passphrase" }, { type: "phrase" }],
  }));
  fs.writeFileSync(path.join(dir, "keys", "device.key"), "device");
  assert.equal(siteAlreadyCreated(dir), true);
  assert.equal(booksNeedProtection(dir), false);
  assert.equal(installIsComplete(dir), true);
  assert.deepEqual(discardUncommittedSetup(dir), []);
  assert.equal(fs.existsSync(path.join(site, "site_config.json.leenc")), true);
});

test("a finished site is left untouched", () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, "sites", "frontend"), { recursive: true });
  fs.writeFileSync(path.join(dir, "sites", "frontend", "site_config.json"), "{}");
  fs.mkdirSync(path.join(dir, "keys"), { recursive: true });
  fs.writeFileSync(path.join(dir, "keys", "encryption-off"), "off\n");
  assert.equal(installIsComplete(dir), true);
  assert.deepEqual(discardUncommittedSetup(dir), []);
  assert.equal(fs.existsSync(path.join(dir, "keys", "encryption-off")), true);
});

test("backup and security stay disabled until the books are running", () => {
  assert.equal(booksMenuEnabled("welcome", "starting"), false);
  assert.equal(booksMenuEnabled("protect", "starting"), false);
  assert.equal(booksMenuEnabled("done", "starting"), false);
  assert.equal(booksMenuEnabled("done", "creating-site"), false);
  assert.equal(booksMenuEnabled("done", "running"), true);
});

test("plaintext is a non-empty file that is not already sealed", () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "note.txt.leenc"), "sealed");
  assert.equal(hasPlaintext(dir), false);
  fs.writeFileSync(path.join(dir, "note.txt"), "open");
  assert.equal(hasPlaintext(dir), true);
});
