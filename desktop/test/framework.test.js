"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadChannel, rowsFor, pullsFor } = require("../src/channel");
const { updateErpnext } = require("../src/setup/update");
const { addApp, DESIGN } = require("../src/setup/add-apps");
const { applyGlue } = require("../src/setup/apply-glue");
const { swapDirectories, restoreDirectory } = require("../src/wizard/session");

const channelDir = path.resolve(__dirname, "..", "..", "channel");

test("the shipped channel manifest verifies and pins both CPU architectures", () => {
  const channel = loadChannel(channelDir);
  for (const platform of ["linux/amd64", "linux/arm64"]) {
    const rows = rowsFor(channel, platform, "pinned");
    const pulls = pullsFor(channel, platform, "pinned");
    assert.deepEqual(pulls.map((item) => item.id), ["erpnext", "mariadb", "valkey"]);
    assert.equal(rows.find((item) => item.id === "frappe").pull, false);
    for (const pull of pulls) {
      assert.match(pull.expectedPlatformDigest, /^sha256:[a-f0-9]{64}$/);
      assert.equal(pull.warning, null);
    }
    const latest = rowsFor(channel, platform, "latest").filter((item) => item.pull);
    assert.ok(latest.every((item) => item.warning));
  }
});

test("a tampered channel manifest is refused", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "channel-"));
  for (const name of ["stable.json", "stable.sig", "public.pem"]) {
    fs.copyFileSync(path.join(channelDir, name), path.join(dir, name));
  }
  const jsonPath = path.join(dir, "stable.json");
  fs.writeFileSync(jsonPath, fs.readFileSync(jsonPath, "utf8").replace("v16.54.0", "v0.0.1"));
  assert.throws(() => loadChannel(dir), /signature is not valid/);
});

test("an update backs up, swaps, and rolls back when migrate fails", async () => {
  const calls = [];
  const error = await updateErpnext({
    currentDigest: "sha256:old",
    targetDigest: "sha256:new",
    backup: async () => calls.push("backup"),
    pull: async () => calls.push("pull"),
    swapIn: async () => calls.push("swap"),
    migrate: async () => {
      calls.push("migrate");
      throw new Error("migrate failed");
    },
    rollback: async () => calls.push("rollback"),
  }).then(() => null, (err) => err);
  assert.equal(error.rolledBack, true);
  assert.equal(error.message, "migrate failed");
  assert.deepEqual(calls, ["backup", "pull", "swap", "migrate", "rollback"]);
});

test("an update does nothing when the digest is already installed", async () => {
  let called = false;
  const result = await updateErpnext({
    currentDigest: "sha256:same",
    targetDigest: "sha256:same",
    backup: async () => { called = true; },
    pull: async () => { called = true; },
    swapIn: async () => { called = true; },
    migrate: async () => { called = true; },
    rollback: async () => { called = true; },
  });
  assert.equal(result.action, "none");
  assert.equal(called, false);
});

test("a failed backup does not pull", async () => {
  const calls = [];
  await assert.rejects(() => updateErpnext({
    currentDigest: "sha256:old",
    targetDigest: "sha256:new",
    backup: async () => { throw new Error("disk full"); },
    pull: async () => calls.push("pull"),
    swapIn: async () => calls.push("swap"),
    migrate: async () => calls.push("migrate"),
    rollback: async () => calls.push("rollback"),
  }));
  assert.deepEqual(calls, []);
});

test("add apps is an explicit stub", async () => {
  const error = await addApp().then(() => null, (err) => err);
  assert.equal(error.code, "NOT_IMPLEMENTED");
  assert.equal(error.message, DESIGN);
});

test("an update swaps the ERPNext tree and can put the previous tree back", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swap-"));
  const current = path.join(root, "erpnext");
  const staging = path.join(root, "erpnext-next");
  const previous = path.join(root, "erpnext-previous");
  fs.mkdirSync(current);
  fs.mkdirSync(staging);
  fs.writeFileSync(path.join(current, "marker"), "old");
  fs.writeFileSync(path.join(staging, "marker"), "new");
  swapDirectories(current, staging, previous);
  assert.equal(fs.readFileSync(path.join(current, "marker"), "utf8"), "new");
  assert.equal(fs.readFileSync(path.join(previous, "marker"), "utf8"), "old");
  restoreDirectory(current, previous);
  assert.equal(fs.readFileSync(path.join(current, "marker"), "utf8"), "old");
  fs.rmSync(root, { recursive: true, force: true });
});

test("glue wrappers point at the unpacked MariaDB and Valkey trees", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "glue-"));
  const erp = path.join(root, "erpnext");
  const maria = path.join(root, "mariadb");
  const valkey = path.join(root, "valkey");
  const glue = path.join(root, "glue");
  fs.mkdirSync(path.join(maria, "usr", "sbin"), { recursive: true });
  fs.mkdirSync(path.join(maria, "usr", "bin"), { recursive: true });
  fs.mkdirSync(path.join(valkey, "usr", "local", "bin"), { recursive: true });
  fs.writeFileSync(path.join(maria, "usr", "sbin", "mariadbd"), "");
  fs.writeFileSync(path.join(maria, "usr", "bin", "mariadb"), "");
  fs.writeFileSync(path.join(maria, "usr", "bin", "mariadb-admin"), "");
  fs.writeFileSync(path.join(maria, "usr", "bin", "mariadb-install-db"), "");
  fs.writeFileSync(path.join(valkey, "usr", "local", "bin", "valkey-server"), "");
  fs.writeFileSync(path.join(valkey, "usr", "local", "bin", "valkey-cli"), "");
  fs.mkdirSync(glue);
  for (const name of ["entrypoint.sh", "appliance.py", "render_config.py", "upstream-exec.sh"]) {
    fs.writeFileSync(path.join(glue, name), `stub ${name}\n`);
  }
  const edition = path.join(root, "edition.json");
  fs.writeFileSync(edition, "{}\n");
  const result = applyGlue({
    erpnextRoot: erp,
    mariadbRoot: maria,
    valkeyRoot: valkey,
    glueDir: glue,
    editionFile: edition,
    versionText: "erpnext=v16.54.0\n",
  });
  assert.equal(fs.readFileSync(path.join(erp, "opt", "logicethos", "VERSION"), "utf8"), "erpnext=v16.54.0\n");
  const wrapper = fs.readFileSync(path.join(result.binDir, "mariadbd"), "utf8");
  assert.match(wrapper, /\/opt\/upstream\/mariadb \/usr\/sbin\/mariadbd/);
  const server = fs.readFileSync(path.join(result.binDir, "valkey-server"), "utf8");
  assert.match(server, /\/opt\/upstream\/valkey \/usr\/local\/bin\/valkey-server/);
  fs.rmSync(root, { recursive: true, force: true });
});
