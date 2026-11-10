"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { migrateLegacyInstall } = require("../src/migrate");

function home() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mysecureerp-migrate-"));
}

test("first launch moves the old config, data, keys and install directory", () => {
  const root = home();
  const oldData = path.join(root, ".local", "share", "safekeepbooks");
  fs.mkdirSync(path.join(oldData, "secrets"), { recursive: true });
  fs.writeFileSync(path.join(oldData, "secrets", "root-password"), "kept");
  fs.mkdirSync(path.join(oldData, "sites", "frontend"), { recursive: true });
  fs.mkdirSync(path.join(root, ".config", "SafeKeepBooks", "logs"), { recursive: true });
  fs.writeFileSync(path.join(root, ".config", "SafeKeepBooks", "logs", "installer-20260101.log"), "old log\n");
  fs.mkdirSync(path.join(root, ".config", "safekeepbooks"), { recursive: true });
  fs.writeFileSync(path.join(root, ".config", "safekeepbooks", "install.json"), JSON.stringify({ dataDir: oldData }));
  fs.mkdirSync(path.join(root, ".local", "lib", "safekeepbooks", "rootfs"), { recursive: true });
  fs.writeFileSync(path.join(root, ".local", "lib", "safekeepbooks", "rootfs", "VERSION"), "1");
  fs.mkdirSync(path.join(root, ".local", "bin"), { recursive: true });
  fs.writeFileSync(path.join(root, ".local", "bin", "mysecureerp"), "#!/bin/sh\n", { mode: 0o755 });
  fs.writeFileSync(path.join(root, ".local", "bin", "safekeepbooks"), "#!/bin/sh\nexec old\n", { mode: 0o755 });
  fs.mkdirSync(path.join(root, ".local", "share", "applications"), { recursive: true });
  fs.writeFileSync(path.join(root, ".local", "share", "applications", "safekeepbooks.desktop"), "[Desktop Entry]\nName=SafeKeepBooks\n");

  const result = migrateLegacyInstall({ home: root, platform: "linux", env: {} });

  const data = path.join(root, ".local", "share", "mysecureerp");
  assert.equal(fs.readFileSync(path.join(data, "secrets", "root-password"), "utf8"), "kept");
  assert.equal(fs.existsSync(oldData), false);
  assert.equal(fs.readFileSync(path.join(root, ".config", "MySecureERP", "logs", "installer-20260101.log"), "utf8"), "old log\n");
  assert.equal(fs.existsSync(path.join(root, ".local", "lib", "mysecureerp", "rootfs", "VERSION")), true);
  const saved = JSON.parse(fs.readFileSync(path.join(root, ".config", "mysecureerp", "install.json"), "utf8"));
  assert.equal(saved.dataDir, data);
  assert.equal(result.dataDir, data);
  assert.match(fs.readFileSync(path.join(root, ".local", "bin", "safekeepbooks"), "utf8"), /mysecureerp/);
  assert.equal(fs.existsSync(path.join(root, ".local", "share", "applications", "mysecureerp.desktop")), true);
  assert.equal(fs.existsSync(path.join(root, ".local", "share", "applications", "safekeepbooks.desktop")), false);
});

test("a chosen data folder is reused and not moved", () => {
  const root = home();
  const custom = path.join(root, "books");
  fs.mkdirSync(path.join(custom, "secrets"), { recursive: true });
  fs.writeFileSync(path.join(custom, "secrets", "key"), "stay");
  fs.mkdirSync(path.join(root, ".config", "safekeepbooks"), { recursive: true });
  fs.writeFileSync(path.join(root, ".config", "safekeepbooks", "install.json"), JSON.stringify({ dataDir: custom }));

  const result = migrateLegacyInstall({ home: root, platform: "linux", env: {} });

  assert.equal(result.dataDir, custom);
  assert.equal(fs.readFileSync(path.join(custom, "secrets", "key"), "utf8"), "stay");
  assert.equal(fs.existsSync(path.join(root, ".local", "share", "mysecureerp")), false);
  const saved = JSON.parse(fs.readFileSync(path.join(root, ".config", "mysecureerp", "install.json"), "utf8"));
  assert.equal(saved.dataDir, custom);
});

test("an existing virtual machine keeps its data directory", () => {
  const root = home();
  const oldData = path.join(root, "Library", "Application Support", "SafeKeepBooks");
  fs.mkdirSync(path.join(oldData, "secrets"), { recursive: true });
  fs.writeFileSync(path.join(oldData, "secrets", "key"), "vm");

  const result = migrateLegacyInstall({ home: root, platform: "darwin", env: {}, reuseDataDir: true });

  assert.equal(result.dataDir, oldData);
  assert.equal(fs.readFileSync(path.join(oldData, "secrets", "key"), "utf8"), "vm");
  assert.equal(fs.existsSync(path.join(root, "Library", "Application Support", "MySecureERP")), false);
});
