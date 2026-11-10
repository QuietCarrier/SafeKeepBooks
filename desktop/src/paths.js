"use strict";

const os = require("os");
const path = require("path");

const PRODUCT = "MySecureERP";
const SLUG = "mysecureerp";
const LEGACY_PRODUCT = "SafeKeepBooks";
const LEGACY_SLUG = "safekeepbooks";
const APP_ID = "uk.co.logicethos.mysecureerp";

function configHome(env = process.env, home = os.homedir()) {
  if (env.XDG_CONFIG_HOME) return env.XDG_CONFIG_HOME;
  return path.join(home, ".config");
}

function dataHome(env = process.env, home = os.homedir(), platform = process.platform) {
  if (platform === "linux") return env.XDG_DATA_HOME || path.join(home, ".local", "share");
  if (platform === "darwin") return path.join(home, "Library", "Application Support");
  return env.APPDATA || path.join(home, "AppData", "Roaming");
}

function defaultDataDir(env = process.env, home = os.homedir(), platform = process.platform) {
  const leaf = platform === "linux" ? SLUG : PRODUCT;
  return path.join(dataHome(env, home, platform), leaf);
}

function legacyDataDir(env = process.env, home = os.homedir(), platform = process.platform) {
  const leaf = platform === "linux" ? LEGACY_SLUG : LEGACY_PRODUCT;
  return path.join(dataHome(env, home, platform), leaf);
}

function productConfigDir(env = process.env, home = os.homedir()) {
  return path.join(configHome(env, home), PRODUCT);
}

function legacyProductConfigDir(env = process.env, home = os.homedir()) {
  return path.join(configHome(env, home), LEGACY_PRODUCT);
}

function installJsonFile(env = process.env, home = os.homedir()) {
  return path.join(configHome(env, home), SLUG, "install.json");
}

function legacyInstallJsonFile(env = process.env, home = os.homedir()) {
  return path.join(configHome(env, home), LEGACY_SLUG, "install.json");
}

function linuxPrefix(home = os.homedir()) {
  return path.join(home, ".local", "lib", SLUG);
}

function legacyLinuxPrefix(home = os.homedir()) {
  return path.join(home, ".local", "lib", LEGACY_SLUG);
}

module.exports = {
  PRODUCT,
  SLUG,
  LEGACY_PRODUCT,
  LEGACY_SLUG,
  APP_ID,
  configHome,
  dataHome,
  defaultDataDir,
  legacyDataDir,
  productConfigDir,
  legacyProductConfigDir,
  installJsonFile,
  legacyInstallJsonFile,
  linuxPrefix,
  legacyLinuxPrefix,
};
