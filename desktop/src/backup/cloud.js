"use strict";

/**
 * Placeholder for laptop-to-cloud MariaDB replication.
 * The bundled server already keeps ROW binlogs, GTID, a stable server_id and
 * crash-safe flush settings so this provider can later tail them. It does not
 * open a network connection and it does not ship data.
 */
class CloudBackupProvider {
  constructor() {
    this.id = "cloud";
    this.label = "Cloud sync";
  }

  describeCapabilities() {
    return {
      id: "cloud",
      available: false,
      supportsFullBackup: false,
      supportsIncremental: false,
      plannedTransport: "mariadb-replication",
      plannedFormat: "ROW",
      plannedGtid: true,
    };
  }

  async getStatus() {
    return {
      provider: "cloud",
      providerLabel: this.label,
      available: false,
      lastBackupAt: null,
      lastBackupRelative: "Never",
      lastBackupAbsolute: "—",
      health: "unknown",
      healthLabel: "Not set up",
      message: "Cloud sync is not set up. Backups stay on this computer for now.",
      running: false,
      lastError: null,
      details: {
        plannedTransport: "mariadb-replication",
        binlogFormat: "ROW",
        gtid: true,
      },
    };
  }

  async runBackup() {
    throw new Error("Cloud sync is not available yet.");
  }
}

module.exports = { CloudBackupProvider };
