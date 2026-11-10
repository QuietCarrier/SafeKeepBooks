"use strict";

/**
 * BackupProvider
 *
 * A source of "when was this company's data last made safe, and can I do it now?"
 * The status bar talks only to this shape. `local` is a full bench backup on disk.
 * `cloud` is a stub for a later MariaDB replica (ROW binlog, GTID, unique server_id)
 * from each laptop to a central server. Cloud sync itself is not implemented.
 *
 * @typedef {Object} BackupStatus
 * @property {'local'|'cloud'} provider
 * @property {string} providerLabel
 * @property {boolean} available
 * @property {string|null} lastBackupAt ISO-8601
 * @property {string} lastBackupRelative
 * @property {string} lastBackupAbsolute
 * @property {'green'|'amber'|'red'|'unknown'} health
 * @property {string} healthLabel
 * @property {string} message
 * @property {boolean} running
 * @property {string|null} lastError
 * @property {object} details Provider-specific. Cloud will later add binlogFile, gtid, replicaLagSeconds.
 */

const { LocalBackupProvider } = require("./local");
const { CloudBackupProvider } = require("./cloud");

function createBackupProvider(kind, deps) {
  if (kind === "cloud") return new CloudBackupProvider(deps);
  return new LocalBackupProvider(deps);
}

module.exports = { createBackupProvider };
