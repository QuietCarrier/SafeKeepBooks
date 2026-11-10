"use strict";

const { healthFromAge, formatRelative, formatAbsolute, healthLabel, backupMessage } = require("./health");

class LocalBackupProvider {
  constructor({ runtime, thresholds }) {
    this.runtime = runtime;
    this.thresholds = thresholds || { greenHours: 24, amberHours: 72 };
    this.id = "local";
    this.label = "This computer";
  }

  describeCapabilities() {
    return {
      id: "local",
      available: true,
      supportsFullBackup: true,
      supportsIncremental: false,
      transport: "bench-backup",
    };
  }

  async getStatus() {
    const raw = (await this.runtime.readBackupStatus()) || {};
    const lastBackupAt = raw.lastBackupAt || null;
    const running = Boolean(raw.running);
    const health = healthFromAge(lastBackupAt, this.thresholds);
    const status = {
      provider: this.id,
      providerLabel: this.label,
      available: true,
      lastBackupAt,
      lastBackupRelative: formatRelative(lastBackupAt),
      lastBackupAbsolute: formatAbsolute(lastBackupAt),
      health,
      healthLabel: healthLabel(health, lastBackupAt, running),
      running,
      lastError: raw.lastError || null,
      details: { path: raw.lastBackupPath || null, transport: "bench-backup" },
    };
    status.message = backupMessage(status, this.thresholds);
    return status;
  }

  async runBackup() {
    await this.runtime.backup();
    return this.getStatus();
  }
}

module.exports = { LocalBackupProvider };
