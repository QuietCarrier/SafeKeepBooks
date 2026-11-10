"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve(output.trim());
      else reject(new Error((output || "Windows runtime command failed").trim().slice(-800)));
    });
  });
}

function distroName() {
  if (distroName.cached) return Promise.resolve(distroName.cached);
  return run(["-Command", "[Console]::OutputEncoding = [Text.Encoding]::Unicode; (wsl.exe -l -q) -join \"`n\""]).then((text) => {
    const names = text.replace(/\u0000/g, "").split(/\r?\n/).map((line) => line.trim());
    distroName.cached = names.includes("SafeKeepBooks") ? "SafeKeepBooks" : "MySecureERP";
    return distroName.cached;
  }).catch(() => {
    distroName.cached = "MySecureERP";
    return distroName.cached;
  });
}

class WindowsRuntime {
  constructor({ launchScript, rootfsTar, siteName }) {
    this.launchScript = launchScript;
    this.rootfsTar = rootfsTar;
    this.siteName = siteName || "frontend";
    this.proc = null;
    this.exitCode = null;
  }

  available() {
    return process.platform === "win32" && fs.existsSync(this.launchScript);
  }

  start() {
    this.exitCode = null;
    this.proc = spawn(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", this.launchScript, "daemon", "-RootfsTar", this.rootfsTar],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
    this.proc.on("exit", (code) => {
      this.exitCode = code;
    });
  }

  exited() {
    return Boolean(this.proc) && this.exitCode !== null;
  }

  async stop() {
    await run(["-File", this.launchScript, "stop", "-RootfsTar", this.rootfsTar]).catch(() => {});
    if (this.proc && this.exitCode === null) this.proc.kill();
  }

  setup(request) {
    return distroName().then((distro) => new Promise((resolve, reject) => {
      const child = spawn(
        "wsl.exe",
        ["-d", distro, "-u", "frappe", "--", "/bin/bash", "-lc", "umask 077; cat > /data/setup-request.json"],
        { stdio: ["pipe", "pipe", "pipe"] }
      );
      let output = "";
      child.stderr.on("data", (chunk) => {
        output += chunk.toString();
      });
      child.on("error", reject);
      child.stdin.end(JSON.stringify(request));
      child.on("exit", (code) => {
        if (code !== 0) {
          reject(new Error(output || "Could not pass the administrator details to WSL"));
          return;
        }
        run(["-File", this.launchScript, "exec", "-RootfsTar", this.rootfsTar, "setup"]).then(resolve, reject);
      });
    }));
  }

  backup() {
    return run(["-File", this.launchScript, "exec", "-RootfsTar", this.rootfsTar, "backup"]);
  }

  async _cat(file) {
    try {
      const distro = await distroName();
      const text = await run(["-Command", `wsl.exe -d ${distro} -u frappe -- /bin/cat ${file}`]);
      return text ? JSON.parse(text) : {};
    } catch (err) {
      return {};
    }
  }

  readState() {
    return this._cat("/data/state.json");
  }
  readPorts() {
    return this._cat("/data/generated/ports.json");
  }
  readBackupStatus() {
    return this._cat("/data/backup-status.json");
  }
  async siteReady() {
    try {
      const distro = await distroName();
      await run([
        "-Command",
        `wsl.exe -d ${distro} -u frappe -- /bin/test -f /data/sites/${this.siteName}/site_config.json`,
      ]);
      return true;
    } catch (err) {
      return false;
    }
  }
}

module.exports = { WindowsRuntime };
