"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { reapStale } = require("../lifecycle");

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    return {};
  }
}

function waitForExit(child, timeoutMs) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(), timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

class LinuxRuntime {
  constructor({ rootfs, dataDir, launchScript, siteName, keysBin }) {
    this.rootfs = rootfs;
    this.dataDir = dataDir;
    this.launchScript = launchScript;
    this.keysBin = keysBin || "";
    this.siteName = siteName || "frontend";
    this.proc = null;
    this.exitCode = null;
    this.launchError = "";
  }

  available() {
    return fs.existsSync(path.join(this.rootfs, "opt", "logicethos", "entrypoint.sh"));
  }

  start() {
    if (this.proc && this.exitCode === null) return;
    fs.mkdirSync(path.join(this.dataDir, "logs"), { recursive: true });
    fs.rmSync(path.join(this.dataDir, "shutdown.requested"), { force: true });
    fs.rmSync(path.join(this.dataDir, "setup.lock"), { recursive: true, force: true });
    const log = fs.createWriteStream(path.join(this.dataDir, "logs", "launcher.log"), { flags: "a" });
    this.exitCode = null;
    this.launchError = "";
    reapStale(this.dataDir);
    const useWrapper = this.keysBin && fs.existsSync(this.keysBin);
    this.proc = spawn(
      useWrapper ? this.keysBin : this.launchScript,
      useWrapper
        ? ["pdeathsig", this.launchScript, "daemon", "--rootfs", this.rootfs, "--data", this.dataDir]
        : ["daemon", "--rootfs", this.rootfs, "--data", this.dataDir],
      { detached: true, stdio: ["ignore", "pipe", "pipe"] }
    );
    this.proc.stdout.pipe(log);
    this.proc.stderr.pipe(log);
    this.proc.stderr.on("data", (chunk) => {
      this.launchError = (this.launchError + chunk.toString()).slice(-4000);
    });
    this.proc.on("exit", (code) => {
      this.exitCode = code;
    });
  }

  exited() {
    return Boolean(this.proc) && this.exitCode !== null;
  }

  async stop() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(path.join(this.dataDir, "shutdown.requested"), "");
    if (this.proc && this.exitCode === null) {
      const pid = this.proc.pid;
      try { process.kill(-pid, "SIGTERM"); } catch (err) { this.proc.kill("SIGTERM"); }
      await waitForExit(this.proc, 20000);
      if (this.exitCode === null) {
        try { process.kill(-pid, "SIGKILL"); } catch (err) { this.proc.kill("SIGKILL"); }
      }
    }
    reapStale(this.dataDir);
  }

  exec(command) {
    return new Promise((resolve, reject) => {
      const child = spawn(
        this.launchScript,
        ["exec", "--rootfs", this.rootfs, "--data", this.dataDir, "--", command],
        { stdio: ["ignore", "pipe", "pipe"] }
      );
      let output = "";
      child.stdout.on("data", (chunk) => {
        output += chunk.toString();
      });
      child.stderr.on("data", (chunk) => {
        output += chunk.toString();
      });
      child.on("error", reject);
      child.on("exit", (code) => {
        if (code === 0) resolve(output);
        else reject(new Error((output || `${command} failed`).trim().slice(-800)));
      });
    });
  }

  setup(request) {
    const file = path.join(this.dataDir, "setup-request.json");
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(request), { mode: 0o600 });
    return this.exec("setup");
  }

  backup() {
    return this.exec("backup");
  }

  async readState() {
    return readJson(path.join(this.dataDir, "state.json"));
  }

  async readPorts() {
    return readJson(path.join(this.dataDir, "generated", "ports.json"));
  }

  async readBackupStatus() {
    return readJson(path.join(this.dataDir, "backup-status.json"));
  }

  async siteReady() {
    return fs.existsSync(path.join(this.dataDir, "sites", this.siteName, "site_config.json"));
  }
}

module.exports = { LinuxRuntime };
