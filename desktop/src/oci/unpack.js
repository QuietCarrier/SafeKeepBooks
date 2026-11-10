"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { pipeline } = require("stream/promises");

const OPAQUE = ".wh..wh..opq";

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    child.stderr.on("data", (chunk) => { err += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(" ")} failed (${code}) ${err.trim()}`));
    });
  });
}

async function decompressLayer(blobPath, mediaType) {
  const head = Buffer.alloc(4);
  const fd = fs.openSync(blobPath, "r");
  fs.readSync(fd, head, 0, 4, 0);
  fs.closeSync(fd);
  const gzip = head[0] === 0x1f && head[1] === 0x8b;
  const zstd = head[0] === 0x28 && head[1] === 0xb5 && head[2] === 0x2f && head[3] === 0xfd;
  const type = mediaType || "";
  if (!gzip && !zstd && !type.includes("gzip") && !type.includes("zstd")) return blobPath;
  const tarPath = `${blobPath}.tar`;
  if (gzip || type.includes("gzip")) {
    await pipeline(fs.createReadStream(blobPath), zlib.createGunzip(), fs.createWriteStream(tarPath));
    return tarPath;
  }
  await run("zstd", ["-d", "-f", "-o", tarPath, blobPath]);
  return tarPath;
}

/**
 * Copy an extracted layer onto dest, honouring OCI whiteouts.
 * `.wh.<name>` deletes `<name>`. `.wh..wh..opq` clears the directory first.
 */
function applyExtractedLayer(stage, dest) {
  applyDirectory(stage, dest);
}

function applyDirectory(stageDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const names = fs.readdirSync(stageDir);
  if (names.includes(OPAQUE)) {
    for (const existing of fs.readdirSync(destDir)) {
      fs.rmSync(path.join(destDir, existing), { recursive: true, force: true });
    }
  }
  for (const name of names) {
    if (name === OPAQUE || name.startsWith(".wh.")) continue;
    const from = path.join(stageDir, name);
    const to = path.join(destDir, name);
    const stat = fs.lstatSync(from);
    if (stat.isDirectory()) applyDirectory(from, to);
  }
  for (const name of names) {
    if (name === OPAQUE) continue;
    if (name.startsWith(".wh.")) {
      const target = path.join(destDir, name.slice(".wh.".length));
      fs.rmSync(target, { recursive: true, force: true });
      continue;
    }
    const from = path.join(stageDir, name);
    const to = path.join(destDir, name);
    const stat = fs.lstatSync(from);
    if (stat.isDirectory()) continue;
    fs.rmSync(to, { recursive: true, force: true });
    if (stat.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(from), to);
    } else if (stat.isFile()) {
      fs.copyFileSync(from, to);
      fs.chmodSync(to, stat.mode & 0o777);
    }
  }
}

async function applyLayerBlob(blobPath, dest, mediaType) {
  const tarPath = await decompressLayer(blobPath, mediaType);
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "oci-layer-"));
  try {
    await run("tar", ["-xf", tarPath, "-C", stage]);
    applyExtractedLayer(stage, dest);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
    if (tarPath !== blobPath) fs.rmSync(tarPath, { force: true });
  }
}

module.exports = { applyExtractedLayer, applyLayerBlob, decompressLayer, OPAQUE };
