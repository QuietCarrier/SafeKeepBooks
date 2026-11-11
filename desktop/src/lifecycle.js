"use strict";

const fs = require("fs");
const path = require("path");

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

function killPid(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch (err) {
    try { process.kill(pid, signal); } catch (again) { /* already gone */ }
  }
}

function readCmdline(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`).toString("utf8").replace(/\0/g, " ");
  } catch (err) {
    return "";
  }
}

function reapStale(dataDir) {
  if (!dataDir) return [];
  const killed = [];
  const pidFile = path.join(dataDir, "run", "supervisor.pid");
  if (fs.existsSync(pidFile)) {
    const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
    if (pid && isAlive(pid)) {
      killPid(pid, "SIGTERM");
      killed.push(pid);
    }
    fs.rmSync(pidFile, { force: true });
  }
  let entries = [];
  try {
    entries = fs.readdirSync("/proc");
  } catch (err) {
    return killed;
  }
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (pid === process.pid) continue;
    const cmd = readCmdline(pid);
    if (!cmd.includes(dataDir)) continue;
    if (!/bwrap|framework-supervise|launch-linux|mariadbd|valkey-server|mysecureerp-keys pdeathsig/.test(cmd)) continue;
    if (isAlive(pid)) {
      killPid(pid, "SIGTERM");
      killed.push(pid);
    }
  }
  if (killed.length) {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && killed.some((pid) => isAlive(pid))) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
    for (const pid of killed) {
      if (isAlive(pid)) killPid(pid, "SIGKILL");
    }
  }
  return killed;
}

function realSlots(dataDir) {
  try {
    const store = JSON.parse(fs.readFileSync(path.join(dataDir, "keys", "keystore.json"), "utf8"));
    if (store.version !== 2) return [];
    return (store.slots || []).filter((slot) => slot && slot.type && slot.type !== "device");
  } catch (err) {
    return [];
  }
}

function encryptionOff(dataDir) {
  return Boolean(dataDir) && fs.existsSync(path.join(dataDir, "keys", "encryption-off"));
}

function recoveryNeeded(dataDir) {
  if (!dataDir || encryptionOff(dataDir)) return false;
  const slots = realSlots(dataDir);
  if (!slots.length) return false;
  return !slots.some((slot) => slot.type === "phrase");
}

function booksNeedProtection(dataDir) {
  if (!dataDir || !fs.existsSync(dataDir)) return false;
  if (fs.existsSync(path.join(dataDir, "keys", "pending-phrase")) || fs.existsSync(path.join(dataDir, "keys", "pending-quiz")) || fs.existsSync(path.join(dataDir, "keys", "pending-fido"))) return true;
  if (realSlots(dataDir).length) return false;
  if (encryptionOff(dataDir)) return false;
  return fs.existsSync(path.join(dataDir, "sites"))
    || fs.existsSync(path.join(dataDir, "mariadb"))
    || fs.existsSync(path.join(dataDir, "keys", "keystore.json"));
}

function siteMarker(dir) {
  return fs.existsSync(path.join(dir, "site_config.json"))
    || fs.existsSync(path.join(dir, "site_config.json.leenc"));
}

function siteAlreadyCreated(dataDir) {
  const sites = path.join(dataDir, "sites");
  if (!fs.existsSync(sites)) return false;
  let names = [];
  try { names = fs.readdirSync(sites); } catch (err) { return false; }
  return names.some((name) => siteMarker(path.join(sites, name)));
}

function installIsComplete(dataDir) {
  return siteAlreadyCreated(dataDir) && !booksNeedProtection(dataDir);
}

// The encryption choice is only real once it has been moved out of setup-staging.
// That happens after ERPNext finishes creating the site.
function setupCommitted(dataDir) {
  return encryptionOff(dataDir) || realSlots(dataDir).length > 0;
}

function setupLeftUnfinished(dataDir) {
  if (!dataDir || setupCommitted(dataDir)) return false;
  const markers = ["setup-staging", "setup.lock", "setup-request.json", "setup-failed"];
  if (markers.some((name) => fs.existsSync(path.join(dataDir, name)))) return true;
  try {
    const state = JSON.parse(fs.readFileSync(path.join(dataDir, "state.json"), "utf8"));
    const phase = state && state.phase;
    if (phase === "creating-site" || phase === "needs-setup" || phase === "error") return true;
  } catch (err) { /* no state file yet */ }
  return false;
}

const UNCOMMITTED_SETUP = [
  "keys",
  "setup-staging",
  "setup-request.json",
  "setup.lock",
  "setup-failed",
  "sites",
  "mariadb",
  "secrets",
  "backups",
  "state.json",
];

function discardUncommittedSetup(dataDir) {
  if (!dataDir) return [];
  if (siteAlreadyCreated(dataDir)) {
    if (setupCommitted(dataDir)) return [];
    // An older site with no setup in progress still needs an encryption choice.
    // A site left behind by a killed install is not one of those.
    if (!setupLeftUnfinished(dataDir)) return [];
  }
  const removed = [];
  for (const name of UNCOMMITTED_SETUP) {
    const target = path.join(dataDir, name);
    if (!fs.existsSync(target)) continue;
    fs.rmSync(target, { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

function booksMenuEnabled(stage, phase) {
  return stage === "done" && phase === "running";
}

function hasPlaintext(dir) {
  if (!fs.existsSync(dir)) return false;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let names = [];
    try { names = fs.readdirSync(current); } catch (err) { continue; }
    for (const name of names) {
      if (name.endsWith(".leenc") || name === "keystore.json" || name === "device.key") continue;
      const full = path.join(current, name);
      let stat;
      try { stat = fs.statSync(full); } catch (err) { continue; }
      if (stat.isDirectory()) stack.push(full);
      else if (stat.isFile() && stat.size > 0) return true;
    }
  }
  return false;
}

module.exports = {
  reapStale,
  hasPlaintext,
  isAlive,
  realSlots,
  booksNeedProtection,
  siteAlreadyCreated,
  installIsComplete,
  setupCommitted,
  setupLeftUnfinished,
  discardUncommittedSetup,
  booksMenuEnabled,
  encryptionOff,
  recoveryNeeded,
};
