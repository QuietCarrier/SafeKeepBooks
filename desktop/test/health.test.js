"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { healthFromAge, formatRelative, formatCompact, healthLabel, backupMessage, cloudBarState, barDot, lockLabel } = require("../src/backup/health");
const { createBackupProvider } = require("../src/backup/provider");
const { assessCloud } = require("../src/backup/cloud");

const now = Date.parse("2026-11-09T12:00:00Z");

test("backup health follows age thresholds", () => {
  assert.equal(healthFromAge(null, {}, now), "red");
  assert.equal(healthFromAge("2026-11-09T11:00:00Z", { greenHours: 24, amberHours: 72 }, now), "green");
  assert.equal(healthFromAge("2026-11-08T00:00:00Z", { greenHours: 24, amberHours: 72 }, now), "amber");
  assert.equal(healthFromAge("2026-11-01T00:00:00Z", { greenHours: 24, amberHours: 72 }, now), "red");
});

test("relative time is plain English", () => {
  assert.equal(formatRelative(null, now), "Never");
  assert.equal(formatRelative("2026-11-09T11:59:40Z", now), "just now");
  assert.equal(formatRelative("2026-11-09T10:00:00Z", now), "2 hours ago");
  assert.equal(formatRelative("2026-11-07T12:00:00Z", now), "2 days ago");
});

test("the status line uses a short backup age", () => {
  assert.equal(formatCompact(null, now), "never");
  assert.equal(formatCompact("2026-11-09T11:59:40Z", now), "just now");
  assert.equal(formatCompact("2026-11-09T10:00:00Z", now), "2 h ago");
  assert.equal(formatCompact("2026-11-07T12:00:00Z", now), "2 d ago");
});

test("cloud and backup dots use the status-line words", () => {
  assert.equal(cloudBarState(null), "Not set up");
  assert.equal(cloudBarState({ paired: false, connection: "not-paired", available: false }), "Not set up");
  assert.equal(cloudBarState({ paired: true, connection: "connected", health: "green" }), "Synced");
  assert.equal(cloudBarState({ paired: true, connection: "syncing" }), "Syncing");
  assert.equal(cloudBarState({ paired: true, connection: "offline" }), "Offline");
  assert.equal(barDot({ lastBackupAt: null, health: "red", lastError: null }, null), "red");
  assert.equal(barDot({ lastBackupAt: "2026-11-09T11:00:00Z", health: "green", lastError: "disk full" }, null), "red");
  assert.equal(barDot({ lastBackupAt: "2026-11-08T00:00:00Z", health: "amber", lastError: null }, { paired: true, connection: "connected" }), "amber");
  assert.equal(barDot({ lastBackupAt: "2026-11-09T11:00:00Z", health: "green", lastError: null }, { paired: true, connection: "offline" }), "amber");
  assert.equal(barDot({ lastBackupAt: "2026-11-09T11:00:00Z", health: "green", lastError: null }, { paired: true, connection: "connected" }), "green");
  assert.equal(lockLabel({ confirmed: false }), "No key");
  assert.equal(lockLabel({ confirmed: true, yubikeyCount: 0 }), "Key set");
  assert.equal(lockLabel({ confirmed: true, yubikeyCount: 2 }), "Key + YubiKey");
});

test("labels distinguish a missing backup from an old one", () => {
  assert.equal(healthLabel("red", null, false), "No backup yet");
  assert.equal(healthLabel("red", "2026-01-01T00:00:00Z", false), "Overdue");
  assert.equal(healthLabel("green", "2026-11-09T11:00:00Z", true), "Backing up");
});

test("cloud status shows lag beside a missing pairing", () => {
  const unpaired = assessCloud(null, now);
  assert.equal(unpaired.healthLabel, "Not paired");
  const synced = assessCloud({
    paired: true,
    connection: "connected",
    lastSyncAt: "2026-11-09T11:59:30Z",
    lagSeconds: 0,
  }, now);
  assert.equal(synced.health, "green");
  assert.equal(synced.healthLabel, "In sync");
  const stale = assessCloud({
    paired: true,
    connection: "offline",
    lastSyncAt: "2026-10-27T00:00:00Z",
    warning: "This laptop has been offline for 13 days. The hub can only catch up 14 days of database history.",
  }, now);
  assert.equal(stale.health, "red");
  assert.match(stale.message, /13 days/);
  const ready = assessCloud({
    paired: true,
    connection: "idle",
    message: "Transport key is installed.",
  }, now);
  assert.equal(ready.healthLabel, "Ready");
  assert.match(ready.message, /Transport key/);
});

test("local provider reads the status file and computes health", async () => {
  const runtime = {
    async readBackupStatus() {
      return { lastBackupAt: "2026-11-09T11:30:00Z", lastBackupPath: "/data/backups/db.sql.gz", running: false, lastError: null };
    },
    async backup() {
      throw new Error("not used");
    },
  };
  const local = createBackupProvider("local", { runtime, thresholds: { greenHours: 24, amberHours: 72 } });
  const original = Date.now;
  Date.now = () => now;
  try {
    const status = await local.getStatus();
    assert.equal(status.health, "green");
    assert.equal(status.healthLabel, "Healthy");
    assert.equal(status.providerLabel, "This computer");
    assert.match(backupMessage(status, { greenHours: 24, amberHours: 72 }), /within 24 hours/);
    assert.equal(status.details.path, "/data/backups/db.sql.gz");
  } finally {
    Date.now = original;
  }
});
