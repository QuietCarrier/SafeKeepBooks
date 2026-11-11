"use strict";

const fs = require("fs");
const path = require("path");
const paths = require("./paths");

const BLOCKED = new Set(["/", "/home", "/root", "/usr", "/var", "/opt", "/etc", "/tmp", "/bin", "/sbin", "/lib", "/boot"]);
const BLOCKED_PREFIXES = ["/var", "/usr", "/opt", "/etc", "/bin", "/sbin", "/lib", "/boot", "/sys", "/proc", "/dev"];

function isInside(child, parent) {
  const base = path.resolve(parent);
  const full = path.resolve(child);
  return full === base || full.startsWith(base + path.sep);
}

function assertSafe(target, allowedRoots, home) {
  const full = path.resolve(target);
  const blocked = new Set(BLOCKED);
  if (home) blocked.add(path.resolve(home));
  if (blocked.has(full) || BLOCKED_PREFIXES.some((prefix) => full === prefix || full.startsWith(prefix + path.sep))) {
    throw new Error(`Refusing to delete ${full}.`);
  }
  const allowed = allowedRoots.some((root) => root && isInside(full, root));
  if (!allowed) throw new Error(`Refusing to delete ${full}. It is not a MySecureERP folder.`);
  return full;
}

function dataRoots(dataDir, env, home) {
  return [
    dataDir,
    paths.productConfigDir(env, home),
    path.dirname(paths.installJsonFile(env, home)),
    paths.legacyProductConfigDir(env, home),
    path.dirname(paths.legacyInstallJsonFile(env, home)),
  ].filter(Boolean);
}

function launcherIsOurs(file) {
  try {
    const body = fs.readFileSync(file, "utf8");
    return /mysecureerp|LOGICETHOS|MySecureERP/.test(body);
  } catch (err) {
    return false;
  }
}

function appFiles({ home, env, appImage, packaged }) {
  const share = paths.dataHome(env, home, "linux");
  const files = [
    path.join(share, "applications", `${paths.SLUG}.desktop`),
    path.join(share, "applications", `${paths.LEGACY_SLUG}.desktop`),
    path.join(paths.linuxPrefix(home), `${paths.SLUG}.png`),
    path.join(paths.legacyLinuxPrefix(home), `${paths.LEGACY_SLUG}.png`),
    path.join(share, "icons", `${paths.SLUG}.png`),
  ];
  for (const name of [paths.SLUG, paths.LEGACY_SLUG]) {
    const bin = path.join(home, ".local", "bin", name);
    if (launcherIsOurs(bin)) files.push(bin);
  }
  if (appImage && /AppImage$/i.test(path.basename(appImage))) files.push(path.resolve(appImage));
  if (!appImage && !packaged) {
    files.push(paths.linuxPrefix(home));
    files.push(paths.legacyLinuxPrefix(home));
  }
  return files;
}

function removeOwned(targets, allowedRoots, home) {
  const removed = [];
  for (const target of targets) {
    if (!target || !fs.existsSync(target)) continue;
    const full = assertSafe(target, allowedRoots, home);
    fs.rmSync(full, { recursive: true, force: true });
    removed.push(full);
  }
  return removed;
}

const PACKAGE_ARGV = ["pkexec", "apt-get", "remove", "-y", "mysecureerp"];

module.exports = {
  assertSafe,
  dataRoots,
  appFiles,
  launcherIsOurs,
  removeOwned,
  PACKAGE_ARGV,
};
