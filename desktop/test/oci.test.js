"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { spawnSync } = require("child_process");
const { pullAndUnpack } = require("../src/oci/pull");
const { applyExtractedLayer } = require("../src/oci/unpack");
const { fileDigest } = require("../src/oci/registry");

function tarGz(dir) {
  const tarPath = path.join(dir, "..", `${path.basename(dir)}.tar`);
  const result = spawnSync("tar", ["-cf", tarPath, "-C", dir, "."], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const gz = zlib.gzipSync(fs.readFileSync(tarPath));
  fs.rmSync(tarPath, { force: true });
  return gz;
}

function digest(buffer) {
  return `sha256:${crypto.createHash("sha256").update(buffer).digest("hex")}`;
}

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

test("whiteouts delete files and opaque directories", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oci-wh-"));
  const dest = path.join(root, "dest");
  const layer1 = path.join(root, "layer1");
  fs.mkdirSync(path.join(layer1, "keep"), { recursive: true });
  fs.mkdirSync(path.join(layer1, "wiped"), { recursive: true });
  fs.writeFileSync(path.join(layer1, "hello.txt"), "one");
  fs.writeFileSync(path.join(layer1, "keep", "old.txt"), "old");
  fs.writeFileSync(path.join(layer1, "wiped", "gone.txt"), "gone");
  fs.writeFileSync(path.join(layer1, "wiped", "stay.txt"), "stay");
  applyExtractedLayer(layer1, dest);

  const layer2 = path.join(root, "layer2");
  fs.mkdirSync(path.join(layer2, "keep"), { recursive: true });
  fs.mkdirSync(path.join(layer2, "wiped"), { recursive: true });
  fs.writeFileSync(path.join(layer2, "hello.txt"), "two");
  fs.writeFileSync(path.join(layer2, "keep", ".wh.old.txt"), "");
  fs.writeFileSync(path.join(layer2, "wiped", ".wh..wh..opq"), "");
  fs.writeFileSync(path.join(layer2, "wiped", "fresh.txt"), "fresh");
  applyExtractedLayer(layer2, dest);

  assert.equal(fs.readFileSync(path.join(dest, "hello.txt"), "utf8"), "two");
  assert.equal(fs.existsSync(path.join(dest, "keep", "old.txt")), false);
  assert.equal(fs.existsSync(path.join(dest, "wiped", "gone.txt")), false);
  assert.equal(fs.existsSync(path.join(dest, "wiped", "stay.txt")), false);
  assert.equal(fs.readFileSync(path.join(dest, "wiped", "fresh.txt"), "utf8"), "fresh");
  assert.equal(fs.existsSync(path.join(dest, "wiped", ".wh..wh..opq")), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test("pull verifies a multi-arch registry and resumes a blob", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oci-reg-"));
  const amd = path.join(root, "amd");
  const arm = path.join(root, "arm");
  fs.mkdirSync(amd);
  fs.mkdirSync(arm);
  fs.writeFileSync(path.join(amd, "arch.txt"), "amd64");
  fs.writeFileSync(path.join(arm, "arch.txt"), "arm64");
  const amdBlob = tarGz(amd);
  const armBlob = tarGz(arm);
  const amdDigest = digest(amdBlob);
  const armDigest = digest(armBlob);
  const amdManifest = {
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.manifest.v1+json",
    layers: [{
      mediaType: "application/vnd.oci.image.layer.v1.tar+gzip",
      digest: amdDigest,
      size: amdBlob.length,
    }],
  };
  const armManifest = {
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.manifest.v1+json",
    layers: [{
      mediaType: "application/vnd.oci.image.layer.v1.tar+gzip",
      digest: armDigest,
      size: armBlob.length,
    }],
  };
  const amdManifestBytes = Buffer.from(JSON.stringify(amdManifest));
  const armManifestBytes = Buffer.from(JSON.stringify(armManifest));
  const index = {
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.index.v1+json",
    manifests: [
      {
        mediaType: amdManifest.mediaType,
        digest: digest(amdManifestBytes),
        size: amdManifestBytes.length,
        platform: { architecture: "amd64", os: "linux" },
      },
      {
        mediaType: armManifest.mediaType,
        digest: digest(armManifestBytes),
        size: armManifestBytes.length,
        platform: { architecture: "arm64", os: "linux" },
      },
    ],
  };
  const indexBytes = Buffer.from(JSON.stringify(index));
  const blobs = new Map([
    [digest(indexBytes), indexBytes],
    [digest(amdManifestBytes), amdManifestBytes],
    [digest(armManifestBytes), armManifestBytes],
    [amdDigest, amdBlob],
    [armDigest, armBlob],
  ]);

  const server = await listen((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/token") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ token: "test-token" }));
      return;
    }
    if (req.headers.authorization !== "Bearer test-token") {
      res.setHeader("www-authenticate", `Bearer realm="http://127.0.0.1:${server.address().port}/token",service="test",scope="repository:example/app:pull"`);
      res.statusCode = 401;
      res.end("unauthorized");
      return;
    }
    const manifest = url.pathname.match(/^\/v2\/example\/app\/manifests\/(.+)$/);
    if (manifest) {
      const reference = decodeURIComponent(manifest[1]);
      const body = reference === "stable" ? indexBytes : blobs.get(reference);
      if (!body) {
        res.statusCode = 404;
        res.end("missing");
        return;
      }
      res.setHeader("content-type", reference === "stable" ? index.mediaType : amdManifest.mediaType);
      res.setHeader("docker-content-digest", digest(body));
      res.end(body);
      return;
    }
    const blob = url.pathname.match(/^\/v2\/example\/app\/blobs\/(sha256:[a-f0-9]{64})$/);
    if (blob) {
      const body = blobs.get(blob[1]);
      if (!body) {
        res.statusCode = 404;
        res.end("missing");
        return;
      }
      const range = req.headers.range;
      if (range) {
        const start = Number(/^bytes=(\d+)-/ .exec(range)[1]);
        res.statusCode = 206;
        res.setHeader("content-range", `bytes ${start}-${body.length - 1}/${body.length}`);
        res.end(body.subarray(start));
        return;
      }
      res.statusCode = 200;
      res.end(body);
      return;
    }
    res.statusCode = 404;
    res.end("nope");
  });

  const port = server.address().port;
  const registry = `http://127.0.0.1:${port}`;
  const dest = path.join(root, "rootfs");
  const cache = path.join(root, "cache");
  const seen = [];
  const receipt = await pullAndUnpack({
    image: `127.0.0.1:${port}/example/app`,
    reference: "stable",
    platform: "linux/arm64",
    registry,
    dest,
    cacheDir: cache,
    expectedIndexDigest: digest(indexBytes),
    expectedPlatformDigest: digest(armManifestBytes),
    onProgress: (event) => seen.push(event.layer),
  });
  assert.equal(fs.readFileSync(path.join(dest, "arch.txt"), "utf8"), "arm64");
  assert.equal(receipt.platformDigest, digest(armManifestBytes));
  assert.ok(seen.includes(1));
  assert.equal(await fileDigest(path.join(cache, "blobs", "sha256", armDigest.slice(7))), armDigest);

  const partial = path.join(cache, "blobs", "sha256", `${amdDigest.slice(7)}.partial`);
  fs.mkdirSync(path.dirname(partial), { recursive: true });
  fs.writeFileSync(partial, amdBlob.subarray(0, 8));
  const amdDest = path.join(root, "amd-root");
  const resumed = await pullAndUnpack({
    image: `127.0.0.1:${port}/example/app`,
    reference: "stable",
    platform: "linux/amd64",
    registry,
    dest: amdDest,
    cacheDir: cache,
    expectedPlatformDigest: digest(amdManifestBytes),
  });
  assert.equal(fs.readFileSync(path.join(amdDest, "arch.txt"), "utf8"), "amd64");
  assert.equal(resumed.indexDigest, digest(indexBytes));

  await assert.rejects(() => pullAndUnpack({
    image: `127.0.0.1:${port}/example/app`,
    reference: "stable",
    platform: "linux/amd64",
    registry,
    dest: path.join(root, "rejected"),
    cacheDir: cache,
    expectedPlatformDigest: "sha256:" + "ab".repeat(32),
  }), /not the pinned/);

  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});
