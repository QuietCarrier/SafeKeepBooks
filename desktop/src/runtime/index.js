"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { LinuxRuntime } = require("./linux");
const { WindowsRuntime } = require("./windows");
const { MacRuntime } = require("./macos");

function firstExisting(candidates) {
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || candidates[0];
}

function createRuntime({ edition, resourcesPath, devRoot }) {
  const siteName = (edition.site && edition.site.name) || "frontend";
  const dataDir = process.env.LOGICETHOS_DATA_DIR || rememberedDataDir() || defaultDataDir();
  const rootfs = process.env.LOGICETHOS_ROOTFS || firstExisting([
    path.join(dataDir, "runtime", "erpnext"),
    path.join(resourcesPath, "rootfs"),
    path.join(devRoot, "build", "rootfs"),
  ]);
  const rootfsTar = process.env.LOGICETHOS_ROOTFS_TAR || firstExisting([
    path.join(resourcesPath, "logicethos-runtime.tar"),
    path.join(devRoot, "build", "logicethos-runtime.tar"),
  ]);

  if (process.platform === "win32") {
    return new WindowsRuntime({
      launchScript: firstExisting([
        path.join(resourcesPath, "launch-windows.ps1"),
        path.join(devRoot, "runtime", "launch-windows.ps1"),
      ]),
      rootfsTar,
      siteName,
    });
  }
  if (process.platform === "darwin") {
    return new MacRuntime({
      launchScript: firstExisting([
        path.join(resourcesPath, "launch-macos.sh"),
        path.join(devRoot, "runtime", "launch-macos.sh"),
      ]),
      rootfsTar,
      dataDir,
      siteName,
    });
  }
  return new LinuxRuntime({
    rootfs,
    dataDir,
    siteName,
    launchScript: firstExisting([
      path.join(resourcesPath, "launch-linux.sh"),
      path.join(devRoot, "runtime", "launch-linux.sh"),
    ]),
  });
}

function rememberedDataDir() {
  try {
    const file = path.join(os.homedir(), ".config", "safekeepbooks", "install.json");
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    if (saved && saved.dataDir) return saved.dataDir;
  } catch (err) {
    return "";
  }
  return "";
}

function defaultDataDir() {
  if (process.env.XDG_DATA_HOME && process.platform === "linux") {
    return path.join(process.env.XDG_DATA_HOME, "safekeepbooks");
  }
  if (process.platform === "linux") return path.join(os.homedir(), ".local", "share", "safekeepbooks");
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "SafeKeepBooks");
  return path.join(process.env.APPDATA || os.homedir(), "SafeKeepBooks");
}

module.exports = { createRuntime, defaultDataDir, rememberedDataDir };
