"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

function binaryPath(devRoot) {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, "mysecureerp-keys") : "",
    path.join(devRoot, "keys-rs", "target", "release", "mysecureerp-keys"),
    path.join(devRoot, "keys-rs", "target", "debug", "mysecureerp-keys"),
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
}

function run(devRoot, args, stdin) {
  const bin = binaryPath(devRoot);
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    child.on("error", (error) => reject(new Error(`The security tool could not start (${bin}): ${error.message}`)));
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error((err || out || "The security tool failed").trim()));
        return;
      }
      const text = out.trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch (parseError) {
        reject(new Error(`The security tool returned ${text.slice(0, 200)}`));
      }
    });
    if (stdin) child.stdin.end(stdin);
    else child.stdin.end();
  });
}

function keys(devRoot, dataDir) {
  const dir = dataDir;
  return {
    probe: () => run(devRoot, ["probe", "--dir", dir]),
    slots: () => run(devRoot, ["slots", "--dir", dir]),
    enrollPassphrase: (password) => run(devRoot, ["enroll-passphrase", "--dir", dir], JSON.stringify({ password })),
    phrasePending: () => run(devRoot, ["phrase-pending", "--dir", dir]),
    phraseStart: () => run(devRoot, ["phrase-start", "--dir", dir]),
    phraseConfirm: (answers) => run(devRoot, ["phrase-confirm", "--dir", dir], JSON.stringify({ answers })),
    enrollFido: (label, pin, password) => run(devRoot, ["enroll-fido", "--dir", dir, label || "Security key"], JSON.stringify({ pin: pin || "", password: password || "" })),
    fidoPending: () => run(devRoot, ["fido-pending", "--dir", dir]),
    holdFido: (label, pin) => run(devRoot, ["fido-hold", "--dir", dir, label || "Security key"], JSON.stringify({ pin: pin || "" })),
    holdSoftFido: (label) => run(devRoot, ["fido-hold-soft", "--dir", dir, label || "Security key"]),
    commitFido: (password) => run(devRoot, ["fido-commit", "--dir", dir], JSON.stringify({ password: password || "" })),
    enrollSoftFido: (label, password) => run(devRoot, ["enroll-soft-fido", "--dir", dir, label || "Software security key"], JSON.stringify({ password: password || "" })),
    removeSlot: (id, rotate) => run(devRoot, ["remove-slot", "--dir", dir, id].concat(rotate ? ["--rotate"] : [])),
    proveUnlock: (body) => run(devRoot, ["prove-unlock", "--dir", dir], JSON.stringify(body || {})),
    seal: (folder) => run(devRoot, ["seal", "--dir", dir, folder]),
    open: (folder) => run(devRoot, ["open", "--dir", dir, folder]),
  };
}

module.exports = { keys, binaryPath };
