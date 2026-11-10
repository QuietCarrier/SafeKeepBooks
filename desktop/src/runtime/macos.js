"use strict";

const { spawn } = require("child_process");
const fs = require("fs");

function run(script, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(script, args, { stdio: ["ignore", "pipe", "pipe"] });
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
      else reject(new Error((output || "macOS runtime command failed").trim().slice(-800)));
    });
  });
}

class MacRuntime {
  constructor({ launchScript, rootfsTar, dataDir, siteName }) {
    this.launchScript = launchScript;
    this.rootfsTar = rootfsTar;
    this.dataDir = dataDir;
    this.siteName = siteName || "frontend";
    this.proc = null;
    this.exitCode = null;
  }

  available() {
    return process.platform === "darwin" && fs.existsSync(this.launchScript);
  }

  start() {
    this.exitCode = null;
    this.proc = spawn(
      this.launchScript,
      ["daemon", "--rootfs-tar", this.rootfsTar, "--data", this.dataDir],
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
    await run(this.launchScript, ["stop", "--rootfs-tar", this.rootfsTar, "--data", this.dataDir]).catch(() => {});
    if (this.proc && this.exitCode === null) this.proc.kill("SIGTERM");
  }

  setup(request) {
    const fsMod = require("fs");
    const path = require("path");
    const file = path.join(this.dataDir, "setup-request.json");
    fsMod.mkdirSync(this.dataDir, { recursive: true });
    fsMod.writeFileSync(file, JSON.stringify(request), { mode: 0o600 });
    return run(this.launchScript, ["exec", "--rootfs-tar", this.rootfsTar, "--data", this.dataDir, "--", "setup"]);
  }

  backup() {
    return run(this.launchScript, ["exec", "--rootfs-tar", this.rootfsTar, "--data", this.dataDir, "--", "backup"]);
  }

  async instanceName() {
    if (this.instance) return this.instance;
    try {
      const names = await run("limactl", ["list", "--format", "{{.Name}}"]);
      this.instance = names.split(/\r?\n/).includes("SafeKeepBooks") ? "SafeKeepBooks" : "MySecureERP";
    } catch (err) {
      this.instance = "MySecureERP";
    }
    return this.instance;
  }

  async _limaJson(file) {
    try {
      const text = await run("limactl", ["shell", await this.instanceName(), "--", "cat", file]);
      return text ? JSON.parse(text) : {};
    } catch (err) {
      return {};
    }
  }

  readState() {
    return this._limaJson("/data/state.json");
  }
  readPorts() {
    return this._limaJson("/data/generated/ports.json");
  }
  readBackupStatus() {
    return this._limaJson("/data/backup-status.json");
  }
  async siteReady() {
    try {
      await run("limactl", [
        "shell",
        await this.instanceName(),
        "--",
        "test",
        "-f",
        `/data/sites/${this.siteName}/site_config.json`,
      ]);
      return true;
    } catch (err) {
      return false;
    }
  }
}

module.exports = { MacRuntime };
