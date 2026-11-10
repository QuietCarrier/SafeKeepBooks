"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

function loadChannel(dir) {
  const body = fs.readFileSync(path.join(dir, "stable.json"));
  const sig = Buffer.from(fs.readFileSync(path.join(dir, "stable.sig"), "utf8").trim(), "base64");
  const pub = fs.readFileSync(path.join(dir, "public.pem"));
  if (!crypto.verify(null, body, pub, sig)) {
    throw new Error("The channel manifest signature is not valid. SafeKeepBooks will not install it.");
  }
  const channel = JSON.parse(body.toString("utf8"));
  if (channel.schema !== 1 || !Array.isArray(channel.components)) {
    throw new Error("The channel manifest is not a schema 1 document");
  }
  return channel;
}

function linuxPlatform(arch = process.arch) {
  if (arch === "arm64") return "linux/arm64";
  if (arch === "x64") return "linux/amd64";
  throw new Error(`No Linux image platform for ${arch}`);
}

function formatBytes(size) {
  const n = Number(size) || 0;
  if (n <= 0) return "included above";
  if (n < 1024 * 1024) return `${Math.ceil(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n > 100 * 1024 * 1024 ? 0 : 1)} MB`;
}

function rowsFor(channel, platform, mode) {
  return channel.components.map((component) => {
    const pin = (component.platforms || {})[platform];
    if (!pin) throw new Error(`${component.name} has no tested ${platform} digest`);
    return {
      id: component.id,
      name: component.name,
      version: component.version,
      source: component.source,
      registry: component.registry,
      repository: component.repository,
      registryPage: component.registryPage,
      licence: component.licence,
      licenceUrl: component.licenceUrl,
      digest: pin.digest,
      indexDigest: component.digest,
      size: pin.size,
      sizeLabel: formatBytes(pin.size),
      pull: component.pull !== false,
      sameAs: component.sameAs || null,
      warning: mode === "latest" && component.pull !== false
        ? "Latest upstream stable is not limited to the tested digest."
        : null,
    };
  });
}

function pullsFor(channel, platform, mode) {
  return rowsFor(channel, platform, mode).filter((row) => row.pull).map((row) => ({
    ...row,
    reference: channel.components.find((item) => item.id === row.id).reference,
    image: channel.components.find((item) => item.id === row.id).image,
    expectedIndexDigest: mode === "latest" ? null : row.indexDigest,
    expectedPlatformDigest: mode === "latest" ? null : row.digest,
  }));
}

module.exports = { loadChannel, linuxPlatform, formatBytes, rowsFor, pullsFor };
