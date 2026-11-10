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
  formatAbsolute,
  healthLabel,
  backupMessage,
  backendLabel,
};
