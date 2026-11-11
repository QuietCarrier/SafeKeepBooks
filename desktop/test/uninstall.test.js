"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { assertSafe, dataRoots, appFiles, removeOwned, PACKAGE_ARGV } = require("../src/uninstall");

test("uninstall refuses folders that are not ours", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mse-home-"));
  const data = path.join(home, "books");
  fs.mkdirSync(data, { recursive: true });
  const roots = dataRoots(data, {}, home);
  assert.throws(() => assertSafe("/var/lib/docker", roots, home), /Refusing/);
  assert.throws(() => assertSafe("/opt/MySecureERP", roots, home), /Refusing/);
  assert.throws(() => assertSafe(home, roots, home), /Refusing/);
  assert.throws(() => assertSafe("/tmp", roots, home), /Refusing/);
  assert.equal(assertSafe(data, roots, home), path.resolve(data));
  assert.deepEqual(PACKAGE_ARGV, ["pkexec", "apt-get", "remove", "-y", "mysecureerp"]);
});

test("delete everything removes only the scratch data folder", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mse-home-"));
  const data = path.join(home, "books");
  const decoy = path.join(home, "docker-erpnext");
  fs.mkdirSync(path.join(data, "mariadb"), { recursive: true });
  fs.writeFileSync(path.join(data, "mariadb", "ledger.txt"), "ours");
  fs.mkdirSync(path.join(data, "runtime"), { recursive: true });
  fs.writeFileSync(path.join(data, "runtime", "image.bin"), "image");
  fs.mkdirSync(decoy, { recursive: true });
  fs.writeFileSync(path.join(decoy, "secret.txt"), "theirs");
  const roots = dataRoots(data, {}, home);
  assert.throws(() => assertSafe(decoy, roots, home), /Refusing/);
  const removed = removeOwned([data], roots, home);
  assert.equal(fs.existsSync(data), false);
  assert.equal(fs.readFileSync(path.join(decoy, "secret.txt"), "utf8"), "theirs");
  assert.deepEqual(removed, [path.resolve(data)]);
});

test("removing the app deletes only our desktop entry, launcher and AppImage", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mse-home-"));
  const env = { XDG_DATA_HOME: path.join(home, "share"), HOME: home };
  const apps = path.join(env.XDG_DATA_HOME, "applications");
  fs.mkdirSync(apps, { recursive: true });
  fs.mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  const ours = path.join(apps, "mysecureerp.desktop");
  const other = path.join(apps, "docker-erp.desktop");
  fs.writeFileSync(ours, "[Desktop Entry]\nName=MySecureERP\nExec=/tmp/MySecureERP.AppImage\n");
  fs.writeFileSync(other, "[Desktop Entry]\nName=Docker ERP\n");
  fs.writeFileSync(path.join(home, ".local", "bin", "mysecureerp"), "#!/bin/sh\nexec mysecureerp\n");
  fs.writeFileSync(path.join(home, ".local", "bin", "other-tool"), "#!/bin/sh\nexec docker\n");
  const image = path.join(home, "MySecureERP.AppImage");
  fs.writeFileSync(image, "image");
  const files = appFiles({ home, env, appImage: image, packaged: false });
  assert.equal(files.includes(path.join(home, ".local", "bin", "other-tool")), false);
  assert.equal(files.some((file) => file.startsWith("/opt")), false);
  const removed = removeOwned(files, files, home);
  assert.equal(fs.existsSync(ours), false);
  assert.equal(fs.existsSync(image), false);
  assert.equal(fs.existsSync(path.join(home, ".local", "bin", "mysecureerp")), false);
  assert.equal(fs.readFileSync(other, "utf8").includes("Docker ERP"), true);
  assert.equal(fs.readFileSync(path.join(home, ".local", "bin", "other-tool"), "utf8").includes("docker"), true);
  assert.ok(removed.includes(path.resolve(ours)));
  assert.throws(() => assertSafe(other, files, home), /Refusing/);
});
