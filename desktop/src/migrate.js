"use strict";

const fs = require("fs");
const path = require("path");
const paths = require("./paths");

function exists(dir) {
  try {
    return fs.existsSync(dir);
  } catch (err) {
    return false;
  }
}

function emptyDir(dir) {
  try {
    return fs.statSync(dir).isDirectory() && fs.readdirSync(dir).length === 0;
  } catch (err) {
    return false;
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    return null;
  }
}

function moveDir(from, to) {
  if (!exists(from)) return "absent";
  if (exists(to)) {
    if (!emptyDir(to)) return "kept";
    fs.rmdirSync(to);
  } else {
    fs.mkdirSync(path.dirname(to), { recursive: true });
  }
  try {
    fs.renameSync(from, to);
    return "moved";
  } catch (err) {
    if (err.code === "EXDEV") return "reuse";
    throw err;
  }
}

function hasBooks(dir) {
  return exists(path.join(dir, "secrets")) || exists(path.join(dir, "sites")) || exists(path.join(dir, "runtime"));
}

function writeInstallJson(file, dataDir) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ dataDir }, null, 2) + "\n");
}

function shSingle(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function migratePrefix(home, actions) {
  const from = paths.legacyLinuxPrefix(home);
  const to = paths.linuxPrefix(home);
  if (!exists(from) || from === to) return;
  if (!exists(to)) {
    const result = moveDir(from, to);
    if (result === "moved") actions.push(`Moved install directory ${from} to ${to}`);
    else if (result === "reuse") actions.push(`Reusing install directory ${from}`);
    return;
  }
  const oldRoot = path.join(from, "rootfs");
  const newRoot = path.join(to, "rootfs");
  if (exists(oldRoot) && !exists(newRoot)) {
    const result = moveDir(oldRoot, newRoot);
    if (result === "moved") actions.push(`Moved runtime ${oldRoot} to ${newRoot}`);
  }
}

function migrateLaunchers(env, home, platform, actions) {
  if (platform !== "linux") return;
  const newBin = path.join(home, ".local", "bin", paths.SLUG);
  const optBin = `/opt/${paths.PRODUCT}/${paths.SLUG}`;
  const target = [newBin, optBin].find((candidate) => exists(candidate));
  const oldBin = path.join(home, ".local", "bin", paths.LEGACY_SLUG);
  if (target && exists(oldBin)) {
    let body = "";
    try {
      body = fs.readFileSync(oldBin, "utf8");
    } catch (err) {
      body = "";
    }
    if (!body.includes(target)) {
      fs.writeFileSync(oldBin, `#!/bin/sh\nexec ${shSingle(target)} "$@"\n`, { mode: 0o755 });
      actions.push(`Old launcher ${oldBin} now starts ${target}`);
    }
  }
  const appDir = path.join(paths.dataHome(env, home, platform), "applications");
  const oldDesktop = path.join(appDir, `${paths.LEGACY_SLUG}.desktop`);
  const newDesktop = path.join(appDir, `${paths.SLUG}.desktop`);
  if (exists(oldDesktop) && !exists(newDesktop)) {
    const exec = target || newBin;
    const icon = [path.join(paths.linuxPrefix(home), `${paths.SLUG}.png`), path.join(paths.legacyLinuxPrefix(home), `${paths.LEGACY_SLUG}.png`)].find((candidate) => exists(candidate)) || "";
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(newDesktop, `[Desktop Entry]
Type=Application
Name=${paths.PRODUCT}
Comment=${paths.PRODUCT}, built on ERPNext
Exec=${exec}
Icon=${icon}
Terminal=false
Categories=Office;
StartupWMClass=${paths.SLUG}
`);
    fs.unlinkSync(oldDesktop);
    actions.push(`Desktop entry is now ${newDesktop}`);
  }
}

function migrateLegacyInstall(options = {}) {
  const env = options.env || process.env;
  const home = options.home || env.HOME || require("os").homedir();
  const platform = options.platform || process.platform;
  const actions = [];

  const configMove = moveDir(paths.legacyProductConfigDir(env, home), paths.productConfigDir(env, home));
  if (configMove === "moved") {
    actions.push(`Moved ${paths.legacyProductConfigDir(env, home)} to ${paths.productConfigDir(env, home)}`);
  }

  const legacyJson = paths.legacyInstallJsonFile(env, home);
  const jsonFile = paths.installJsonFile(env, home);
  if (path.dirname(legacyJson) !== path.dirname(jsonFile)) {
    const slugMove = moveDir(path.dirname(legacyJson), path.dirname(jsonFile));
    if (slugMove === "moved") actions.push(`Moved ${path.dirname(legacyJson)} to ${path.dirname(jsonFile)}`);
  }

  const saved = readJson(jsonFile) || readJson(legacyJson) || {};
  const oldData = paths.legacyDataDir(env, home, platform);
  const newData = paths.defaultDataDir(env, home, platform);
  let dataDir = newData;
  const custom = saved.dataDir && saved.dataDir !== oldData && saved.dataDir !== newData && exists(saved.dataDir);

  if (env.LOGICETHOS_DATA_DIR) {
    dataDir = env.LOGICETHOS_DATA_DIR;
  } else if (custom) {
    dataDir = saved.dataDir;
    actions.push(`Reusing data folder ${dataDir}`);
  } else if (options.reuseDataDir && exists(oldData)) {
    dataDir = oldData;
    actions.push(`Reusing data folder ${dataDir}`);
  } else if (exists(oldData) && (!exists(newData) || emptyDir(newData))) {
    const result = moveDir(oldData, newData);
    if (result === "moved") {
      dataDir = newData;
      actions.push(`Moved data folder ${oldData} to ${newData}`);
    } else {
      dataDir = oldData;
      actions.push(`Reusing data folder ${oldData}`);
    }
  } else if (exists(oldData) && exists(newData)) {
    dataDir = hasBooks(newData) || !hasBooks(oldData) ? newData : oldData;
    actions.push(`Reusing data folder ${dataDir}`);
  }

  if (!env.LOGICETHOS_DATA_DIR && dataDir && (saved.dataDir !== dataDir || !exists(jsonFile))) {
    if (exists(dataDir) || custom || options.reuseDataDir) writeInstallJson(jsonFile, dataDir);
  }

  if (platform === "linux") {
    migratePrefix(home, actions);
    migrateLaunchers(env, home, platform, actions);
  }

  if (actions.length) {
    const text = actions.map((line) => `${new Date().toISOString()} ${line}`).join("\n") + "\n";
    for (const line of actions) console.log(line);
    try {
      const logDir = path.join(paths.productConfigDir(env, home), "logs");
      fs.mkdirSync(logDir, { recursive: true });
      const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      fs.appendFileSync(path.join(logDir, `installer-${day}.log`), text);
    } catch (err) {
      console.error(`Could not record the rename: ${err.message}`);
    }
  }
  return { dataDir, actions };
}

module.exports = { migrateLegacyInstall, moveDir };
