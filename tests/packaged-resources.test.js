"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const BUILDER = path.join(ROOT, "desktop", "electron-builder.yml");

// Optional blobs the app looks for and then downloads. They are not packed.
const OPTIONAL = new Set(["rootfs", "logicethos-runtime.tar", "bwrap"]);

function packedNames(yml) {
  const names = new Set();
  let inExtra = false;
  for (const line of yml.split("\n")) {
    if (/^extraResources:/.test(line)) {
      inExtra = true;
      continue;
    }
    if (inExtra && /^[A-Za-z]/.test(line)) break;
    const match = line.match(/^\s+to:\s+(\S+)\s*$/);
    if (inExtra && match) names.add(match[1]);
  }
  return names;
}

function referencedNames(text) {
  const names = new Set();
  const patterns = [
    /\$HERE\/([A-Za-z0-9_.-]+\.[A-Za-z0-9]+)/g,
    /pwd\)\/([A-Za-z0-9_.-]+\.[A-Za-z0-9]+)/g,
    /resourcesPath(?:\s*\|\|\s*"")?\s*,\s*"([^"]+)"/g,
    /path\.join\(\s*dir\s*,\s*"([^"]+)"\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) names.add(match[1]);
  }
  return names;
}

const SCAN = [
  "runtime/launch-linux.sh",
  "runtime/framework-supervise.sh",
  "runtime/launch-macos.sh",
  "runtime/launch-windows.ps1",
  "desktop/src/main.js",
  "desktop/src/keys.js",
  "desktop/src/runtime/index.js",
  "desktop/src/channel.js",
  "desktop/src/setup/apply-glue.js",
];

test("every resources file the app loads is packed into the AppImage", () => {
  const packed = packedNames(fs.readFileSync(BUILDER, "utf8"));
  assert.ok(packed.has("host-files.sh"));
  const missing = [];
  for (const rel of SCAN) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    if (rel.endsWith("apply-glue.js")) {
      const list = text.match(/\[([^\]]+\.sh[^\]]*)\]/);
      if (list) {
        for (const name of list[1].matchAll(/"([^"]+)"/g)) {
          if (!packed.has(name[1])) missing.push(`${rel} -> ${name[1]}`);
        }
      }
    }
    for (const name of referencedNames(text)) {
      if (OPTIONAL.has(name)) continue;
      if (!packed.has(name)) missing.push(`${rel} -> ${name}`);
    }
  }
  assert.deepEqual(missing, [], `Add these to desktop/electron-builder.yml extraResources:\n${missing.join("\n")}`);
});
