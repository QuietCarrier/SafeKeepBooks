#!/usr/bin/env node
"use strict";

const path = require("path");
const { pullAndUnpack, describeImage } = require("./pull");

function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  return process.argv[index + 1];
}

async function main() {
  const command = process.argv[2];
  const image = arg("--image");
  const reference = arg("--reference");
  const platform = arg("--platform", "linux/amd64");
  if (!command || !image || !reference) {
    console.error("Usage: cli.js digest|pull --image NAME --reference TAG [--platform linux/amd64] [--dest DIR] [--cache DIR]");
    process.exit(2);
  }
  if (command === "digest") {
    const described = await describeImage({ image, reference });
    console.log(JSON.stringify({
      image,
      reference,
      registry: described.registry,
      repository: described.repository,
      indexDigest: described.indexDigest,
      platforms: described.platforms,
    }, null, 2));
    return;
  }
  if (command === "pull") {
    const dest = arg("--dest");
    const cache = arg("--cache", path.join(dest, ".cache"));
    if (!dest) throw new Error("--dest is required");
    const receipt = await pullAndUnpack({
      image,
      reference,
      platform,
      dest,
      cacheDir: cache,
      expectedIndexDigest: arg("--expect-index") || undefined,
      expectedPlatformDigest: arg("--expect-platform") || undefined,
      onProgress: (event) => {
        const pct = event.total ? Math.floor((event.received / event.total) * 100) : 0;
        process.stderr.write(`\r${event.repository} layer ${event.layer}/${event.layers} ${pct}%   `);
      },
    });
    process.stderr.write("\n");
    console.log(JSON.stringify(receipt, null, 2));
    return;
  }
  throw new Error(`Unknown command ${command}`);
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exit(1);
});
