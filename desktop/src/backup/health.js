"use strict";

function healthFromAge(iso, thresholds = {}, now = Date.now()) {
  const greenHours = Number(thresholds.greenHours ?? 24);
  const amberHours = Number(thresholds.amberHours ?? 72);
  if (!iso) return "red";
  const ageHours = (now - new Date(iso).getTime()) / 36e5;
  if (Number.isNaN(ageHours)) return "unknown";
  if (ageHours <= greenHours) return "green";
  if (ageHours <= amberHours) return "amber";
  return "red";
}

function formatRelative(iso, now = Date.now()) {
  if (!iso) return "Never";
  const seconds = Math.round((now - new Date(iso).getTime()) / 1000);
  if (Number.isNaN(seconds)) return "Unknown";
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return days === 1 ? "1 day ago" : `${days} days ago`;
  return formatAbsolute(iso);
}

function formatCompact(iso, now = Date.now()) {
  if (!iso) return "never";
  const seconds = Math.round((now - new Date(iso).getTime()) / 1000);
  if (Number.isNaN(seconds)) return "unknown";
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes === 1 ? "1 min ago" : `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return hours === 1 ? "1 h ago" : `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return days === 1 ? "1 d ago" : `${days} d ago`;
  return formatAbsolute(iso);
}

function cloudBarState(cloud) {
  const connection = cloud && cloud.connection;
  if (!cloud || connection === "not-paired" || cloud.paired === false && !connection) return "Not set up";
  if (connection === "not-paired" || !cloud.available && connection !== "offline") {
    if (!cloud.paired) return "Not set up";
  }
  if (connection === "connecting" || connection === "syncing") return "Syncing";
  if (connection === "offline" || connection === "suspended" || connection === "error") return "Offline";
  if (!cloud.paired && connection !== "connected" && connection !== "idle" && connection !== "replicating") {
    return "Not set up";
  }
  return "Synced";
}

function barDot(backup, cloud) {
  if (!backup || backup.lastError) return "red";
  if (!backup.lastBackupAt) return "red";
  if (backup.running || backup.health === "amber" || backup.health === "red") return "amber";
  if (cloudBarState(cloud) === "Offline") return "amber";
  return "green";
}

function lockLabel(recovery) {
  if (!recovery || !recovery.confirmed) return "No key";
  if (recovery.yubikeyCount > 0) return "Key + YubiKey";
  return "Key set";
}

function formatAbsolute(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(date);
}

function healthLabel(health, iso, running) {
  if (running) return "Backing up";
  if (!iso && health === "red") return "No backup yet";
  if (health === "green") return "Healthy";
  if (health === "amber") return "Ageing";
  if (health === "red") return "Overdue";
  return "Unknown";
}

function backupMessage(status, thresholds = {}) {
  const green = Number(thresholds.greenHours ?? 24);
  const amber = Number(thresholds.amberHours ?? 72);
  if (status.running) return "Full backup in progress. You can keep working.";
  if (status.lastError && !status.running) return status.lastError;
  if (!status.lastBackupAt) return "No backup has been taken on this computer yet.";
  if (status.health === "green") return `Last full backup is within ${green} hours.`;
  if (status.health === "amber") return `Last full backup is more than ${green} hours old.`;
  if (status.health === "red") return `Last full backup is more than ${amber} hours old.`;
  return "Backup status is unavailable.";
}

const BACKEND_LABELS = {
  starting: "Starting",
  "needs-setup": "Setup",
  "creating-site": "Creating site",
  migrating: "Updating",
  running: "Running",
  error: "Error",
  stopping: "Stopping",
  stopped: "Stopped",
};

function backendLabel(phase) {
  return BACKEND_LABELS[phase] || "Starting";
}

module.exports = {
  healthFromAge,
  formatRelative,
  formatCompact,
  formatAbsolute,
  cloudBarState,
  barDot,
  lockLabel,
  healthLabel,
  backupMessage,
  backendLabel,
};
