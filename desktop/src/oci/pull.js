"use strict";

const fs = require("fs");
const path = require("path");
const { Registry, selectPlatform, layerSize } = require("./registry");
const { applyLayerBlob } = require("./unpack");

function splitImage(image) {
  const slash = image.indexOf("/");
  if (slash === -1) return { registry: "https://registry-1.docker.io", repository: `library/${image}` };
  if (image.startsWith("localhost") || image.includes(".:") || image.startsWith("127.")) {
    const host = image.slice(0, slash);
    return { registry: host.startsWith("http") ? host : `http://${host}`, repository: image.slice(slash + 1) };
  }
  if (image.split("/")[0].includes(".") || image.split("/")[0].includes(":")) {
    const host = image.slice(0, slash);
    return { registry: `https://${host}`, repository: image.slice(slash + 1) };
  }
  return { registry: "https://registry-1.docker.io", repository: image };
}

async function describeImage({ image, reference, registry, fetchImpl, onEvent }) {
  const parsed = splitImage(image);
  const client = new Registry({
    registry: registry || parsed.registry,
    repository: parsed.repository,
    fetchImpl,
  });
  client.onEvent = onEvent;
  const top = await client.manifest(reference);
  const platforms = {};
  if (!Array.isArray(top.manifest.manifests)) {
    platforms["linux/amd64"] = { digest: top.digest, size: layerSize(top.manifest) };
    return {
      client,
      indexDigest: top.digest,
      registry: client.registry,
      repository: client.repository,
      platforms,
    };
  }
  for (const item of top.manifest.manifests) {
    const plat = item.platform || {};
    if (plat.os !== "linux" || !["amd64", "arm64"].includes(plat.architecture)) continue;
    if (plat.variant && plat.variant !== "v8") continue;
    const key = `${plat.os}/${plat.architecture}`;
    const imageManifest = await client.manifest(item.digest);
    if (imageManifest.digest !== item.digest) {
      throw new Error(`Platform manifest digest ${imageManifest.digest} did not match the index entry ${item.digest}`);
    }
    platforms[key] = { digest: imageManifest.digest, size: layerSize(imageManifest.manifest) };
  }
  return {
    client,
    indexDigest: top.digest,
    registry: client.registry,
    repository: client.repository,
    platforms,
  };
}

async function resolveImage({ image, reference, platform, registry, fetchImpl, onEvent }) {
  const parsed = splitImage(image);
  const client = new Registry({
    registry: registry || parsed.registry,
    repository: parsed.repository,
    fetchImpl,
  });
  client.onEvent = onEvent;
  const top = await client.manifest(reference);
  const index = top.manifest;
  const isList = Array.isArray(index.manifests);
  if (!isList) {
    return {
      client,
      indexDigest: top.digest,
      platformDigest: top.digest,
      manifest: index,
      size: layerSize(index),
      platform,
    };
  }
  const chosen = selectPlatform(index, platform);
  const imageManifest = await client.manifest(chosen.digest);
  if (imageManifest.digest !== chosen.digest) {
    throw new Error(`Platform manifest digest ${imageManifest.digest} did not match the index entry ${chosen.digest}`);
  }
  return {
    client,
    indexDigest: top.digest,
    platformDigest: imageManifest.digest,
    manifest: imageManifest.manifest,
    size: layerSize(imageManifest.manifest),
    platform,
  };
}

/**
 * Pull one image and unpack it. Every blob is checked against the manifest
 * digest. `expectedPlatformDigest` refuses a tag that has moved.
 */
async function pullAndUnpack({
  image,
  reference,
  platform,
  dest,
  cacheDir,
  registry,
  expectedIndexDigest,
  expectedPlatformDigest,
  fetchImpl,
  onProgress,
  onEvent,
}) {
  const resolved = await resolveImage({ image, reference, platform, registry, fetchImpl, onEvent });
  if (expectedIndexDigest && resolved.indexDigest !== expectedIndexDigest) {
    throw new Error(`Index digest ${resolved.indexDigest} is not the pinned ${expectedIndexDigest}`);
  }
  if (expectedPlatformDigest && resolved.platformDigest !== expectedPlatformDigest) {
    throw new Error(`Image digest ${resolved.platformDigest} is not the pinned ${expectedPlatformDigest}`);
  }
  const layers = resolved.manifest.layers || [];
  fs.mkdirSync(dest, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  for (let i = 0; i < layers.length; i += 1) {
    const layer = layers[i];
    const digest = layer.digest;
    const blobPath = path.join(cacheDir, "blobs", "sha256", digest.slice("sha256:".length));
    await resolved.client.blob(digest, blobPath, (progress) => {
      if (onProgress) {
        onProgress({
          image,
          reference,
          registry: resolved.client.registry,
          repository: resolved.client.repository,
          layer: i + 1,
          layers: layers.length,
          digest,
          url: progress.url,
          received: progress.received,
          total: progress.total,
        });
      }
    });
    if (typeof onEvent === "function") onEvent({ type: "extract", digest, layer: i + 1, layers: layers.length, dest });
    await applyLayerBlob(blobPath, dest, layer.mediaType);
  }
  const receipt = {
    image,
    reference,
    platform,
    registry: resolved.client.registry,
    repository: resolved.client.repository,
    indexDigest: resolved.indexDigest,
    platformDigest: resolved.platformDigest,
    size: resolved.size,
    layers: layers.map((layer) => ({ digest: layer.digest, size: layer.size, mediaType: layer.mediaType })),
  };
  fs.writeFileSync(path.join(dest, ".oci-receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
  return receipt;
}

module.exports = { pullAndUnpack, resolveImage, describeImage, splitImage };
