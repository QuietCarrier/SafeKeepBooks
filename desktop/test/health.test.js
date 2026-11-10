"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { healthFromAge, formatRelative, healthLabel, backupMessage } = require("../src/backup/health");
const { createBackupProvider } = require("../src/backup/provider");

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

test("labels distinguish a missing backup from an old one", () => {
  assert.equal(healthLabel("red", null, false), "No backup yet");
  assert.equal(healthLabel("red", "2026-01-01T00:00:00Z", false), "Overdue");
  assert.equal(healthLabel("green", "2026-11-09T11:00:00Z", true), "Backing up");
});

test("cloud provider is a non-functional plug-in point", async () => {
  const cloud = createBackupProvider("cloud", {});
  const status = await cloud.getStatus();
  assert.equal(status.available, false);
  assert.equal(status.provider, "cloud");
  assert.equal(cloud.describeCapabilities().plannedTransport, "mariadb-replication");
  await assert.rejects(() => cloud.runBackup(), /not available/);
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
