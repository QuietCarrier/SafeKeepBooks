"use strict";

const fs = require("fs");
const path = require("path");
const { formatRelative, formatAbsolute } = require("./health");

/**
 * Cloud sync status for the zero-knowledge hub.
 * Cloud status is a JSON file written beside the company data. The hub stores ciphertext only.
 * This provider does not open MariaDB and does not see the data key.
 */
function assessCloud(raw, now = Date.now()) {
  if (!raw || !raw.paired) {
    return {
      provider: "cloud",
      providerLabel: "Cloud sync",
      available: false,
      connection: "not-paired",
      lastSyncAt: null,
      lastSyncRelative: "Not paired",
      lastSyncAbsolute: "—",
      lagSeconds: null,
      health: "unknown",
      healthLabel: "Not paired",
      message: "Cloud sync is not set up. Local backups stay on this computer.",
      warning: null,
      lastError: null,
    };
  }
  const lastSyncAt = raw.lastSyncAt || null;
  const lag = raw.lagSeconds == null ? null : Number(raw.lagSeconds);
  let health = "red";
  let healthLabel = "Offline";
  if (raw.warning) {
    health = "red";
    healthLabel = "Catch-up risk";
  } else if (raw.connection === "connected" || raw.connection === "replicating") {
    if (lag == null) {
      health = "amber";
      healthLabel = "Checking";
    } else if (lag <= 30) {
      health = "green";
      healthLabel = "In sync";
    } else if (lag <= 3600) {
      health = "amber";
      healthLabel = "Lagging";
    } else {
      health = "red";
      healthLabel = "Lagging";
    }
  } else if (raw.connection === "connecting" || raw.connection === "idle") {
    health = "amber";
    healthLabel = raw.connection === "idle" ? "Ready" : "Connecting";
  } else if (raw.connection === "suspended") {
    health = "red";
    healthLabel = "Suspended";
  }
  const lagText = lag == null ? "" : lag <= 1 ? " Lag under a second." : ` Lag ${lag}s.`;
  const message = raw.warning || raw.lastError || raw.message || `Hub link is ${raw.connection || "offline"}.${lagText}`;
  return {
    provider: "cloud",
    providerLabel: "Cloud sync",
    available: true,
    connection: raw.connection || "offline",
    lastSyncAt,
    lastSyncRelative: lastSyncAt ? formatRelative(lastSyncAt, now) : "Never",
    lastSyncAbsolute: formatAbsolute(lastSyncAt),
    lagSeconds: lag,
    health,
    healthLabel,
    message,
    warning: raw.warning || null,
    lastError: raw.lastError || null,
    details: {
      transport: "ssh-ciphertext",
      replication: "client-encrypted-binlog",
      binlogFormat: "ROW",
    },
  };
}

class CloudBackupProvider {
  constructor({ runtime } = {}) {
    this.runtime = runtime || {};
    this.id = "cloud";
    this.label = "Cloud sync";
  }

  describeCapabilities() {
    return {
      id: "cloud",
      available: true,
      supportsFullBackup: false,
      supportsIncremental: true,
      transport: "ssh-ciphertext",
      replication: "client-encrypted-binlog",
      binlogFormat: "ROW",
    };
  }

  readRaw() {
    const dir = this.runtime.dataDir;
    if (!dir) return null;
    const pairing = path.join(dir, "cloud-pairing.json");
    const statusPath = path.join(dir, "cloud-status.json");
    if (!fs.existsSync(pairing) && !fs.existsSync(statusPath)) return null;
    try {
      return JSON.parse(fs.readFileSync(statusPath, "utf8"));
    } catch (err) {
      return { paired: fs.existsSync(pairing), connection: "connecting", lastSyncAt: null, lagSeconds: null };
    }
  }

  async getStatus() {
    return assessCloud(this.readRaw());
  }

  async runBackup() {
    return this.getStatus();
  }
}

module.exports = { CloudBackupProvider, assessCloud };
