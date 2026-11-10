"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const MANIFEST_ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function parseAuthenticate(header) {
  if (!header) return null;
  const match = /^Bearer\s+(.*)$/i.exec(header.trim());
  if (!match) return null;
  const params = {};
  const re = /([a-z0-9_]+)="([^"]*)"/gi;
  let found;
  while ((found = re.exec(match[1]))) params[found[1].toLowerCase()] = found[2];
  if (!params.realm) return null;
  return params;
}

function digestOf(buffer) {
  return `sha256:${sha256(buffer)}`;
}

class Registry {
  constructor({ registry, repository, fetchImpl }) {
    this.registry = String(registry || "https://registry-1.docker.io").replace(/\/$/, "");
    this.repository = repository;
    this.fetchImpl = fetchImpl || fetch;
    this.token = null;
    this.onEvent = null;
  }

  note(event) {
    if (typeof this.onEvent === "function") this.onEvent(event);
  }

  async authorize(challenge) {
    const params = challenge || {};
    const realm = params.realm || (this.registry.includes("docker.io")
      ? "https://auth.docker.io/token"
      : "");
    if (!realm) return;
    const url = new URL(realm);
    if (!params.realm && this.registry.includes("docker.io")) {
      url.searchParams.set("service", "registry.docker.io");
      url.searchParams.set("scope", `repository:${this.repository}:pull`);
    } else {
      if (params.service) url.searchParams.set("service", params.service);
      if (params.scope) url.searchParams.set("scope", params.scope);
    }
    const response = await this.fetchImpl(url, { headers: { Accept: "application/json" } });
    if (!response.ok) {
      throw new Error(`Registry token request failed (${response.status})`);
    }
    const body = await response.json();
    this.token = body.token || body.access_token || "";
    if (!this.token) throw new Error("Registry token response had no token");
  }

  headers(extra) {
    const headers = { Accept: "application/json", ...extra };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    return headers;
  }

  async request(url, headers, redirects = 0) {
    if (redirects > 5) throw new Error(`Too many redirects for ${url}`);
    const response = await this.fetchImpl(url, { headers, redirect: "manual" });
    if (response.status === 401 && !this.token) {
      const challenge = parseAuthenticate(response.headers.get("www-authenticate"));
      await this.authorize(challenge);
      return this.request(url, this.headers(headers), redirects);
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location) throw new Error(`Redirect from ${url} had no location`);
      const next = new URL(location, url);
      const nextHeaders = next.host === new URL(url).host ? headers : {};
      return this.request(next, nextHeaders, redirects + 1);
    }
    return response;
  }

  async manifest(reference) {
    const url = `${this.registry}/v2/${this.repository}/manifests/${reference}`;
    this.note({ type: "fetch", url, what: "manifest" });
    const response = await this.request(url, this.headers({ Accept: MANIFEST_ACCEPT }));
    if (!response.ok) {
      const detail = await response.text();
      const error = new Error(`Manifest ${this.repository}:${reference} failed (${response.status}) ${detail.slice(0, 180)}`);
      this.note({ type: "error", url, message: error.message });
      throw error;
    }
    const raw = Buffer.from(await response.arrayBuffer());
    const digest = digestOf(raw);
    const headerDigest = response.headers.get("docker-content-digest");
    if (headerDigest && headerDigest !== digest) {
      const error = new Error(`Manifest digest mismatch for ${reference}: registry said ${headerDigest}, bytes are ${digest}`);
      this.note({ type: "error", url, message: error.message });
      throw error;
    }
    this.note({ type: "manifest-ok", url, digest });
    return {
      digest,
      mediaType: response.headers.get("content-type") || "",
      manifest: JSON.parse(raw.toString("utf8")),
      raw,
    };
  }

  /**
   * Download a blob, resuming a sibling .partial file when the registry
   * honours Range. The completed file is kept only after its sha256 matches.
   */
  async blob(digest, dest, onProgress) {
    if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error(`Refusing blob digest ${digest}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const url = `${this.registry}/v2/${this.repository}/blobs/${digest}`;
    this.note({ type: "fetch", url, what: "blob", digest });
    if (fs.existsSync(dest) && await fileDigest(dest) === digest) {
      const size = fs.statSync(dest).size;
      this.note({ type: "blob-ok", url, digest, size, cached: true });
      if (onProgress) onProgress({ digest, received: size, total: size, url });
      return dest;
    }
    const partial = `${dest}.partial`;
    let start = fs.existsSync(partial) ? fs.statSync(partial).size : 0;
    const headers = this.headers({});
    if (start > 0) headers.Range = `bytes=${start}-`;
    let response = await this.request(url, headers);
    if (start > 0 && response.status === 200) {
      fs.rmSync(partial, { force: true });
      start = 0;
      delete headers.Range;
      response = await this.request(url, headers);
    }
    if (!(response.status === 200 || response.status === 206)) {
      const detail = await response.text();
      const error = new Error(`Blob ${digest} failed (${response.status}) ${detail.slice(0, 180)}`);
      this.note({ type: "error", url, message: error.message });
      throw error;
    }
    this.note({ type: "blob-start", url, digest, resumed: start });
    const hash = crypto.createHash("sha256");
    if (start > 0 && response.status === 206) {
      await hashFileInto(partial, hash);
    } else {
      start = 0;
      fs.rmSync(partial, { force: true });
    }
    const totalHeader = response.headers.get("content-range");
    let total = Number(response.headers.get("content-length")) + start;
    if (totalHeader) {
      const match = /\/(\d+)$/.exec(totalHeader);
      if (match) total = Number(match[1]);
    }
    const out = fs.createWriteStream(partial, { flags: start ? "a" : "w" });
    const reader = response.body.getReader();
    let received = start;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        hash.update(value);
        await writeAll(out, value);
        received += value.length;
        if (onProgress) onProgress({ digest, received, total: total || received, url });
      }
    } finally {
      await new Promise((resolve) => out.end(resolve));
    }
    const got = `sha256:${hash.digest("hex")}`;
    if (got !== digest) {
      fs.rmSync(partial, { force: true });
      const error = new Error(`Blob ${digest} verified as ${got}. The download was discarded. Try again; a mismatch means the bytes were not the official image.`);
      this.note({ type: "error", url, message: error.message, expected: digest, got });
      throw error;
    }
    fs.renameSync(partial, dest);
    this.note({ type: "blob-ok", url, digest, size: received });
    return dest;
  }
}

function writeAll(stream, chunk) {
  return new Promise((resolve, reject) => {
    stream.write(Buffer.from(chunk), (err) => (err ? reject(err) : resolve()));
  });
}

function hashFileInto(file, hash) {
  return new Promise((resolve, reject) => {
    const input = fs.createReadStream(file);
    input.on("data", (chunk) => hash.update(chunk));
    input.on("error", reject);
    input.on("end", resolve);
  });
}

function fileDigest(file) {
  const hash = crypto.createHash("sha256");
  return hashFileInto(file, hash).then(() => `sha256:${hash.digest("hex")}`);
}

function selectPlatform(index, platform) {
  const [os, arch] = platform.split("/");
  const manifests = index.manifests || [];
  const matches = manifests.filter((item) => {
    const plat = item.platform || {};
    return plat.os === os && plat.architecture === arch;
  });
  if (!matches.length) {
    throw new Error(`No ${platform} manifest in the index`);
  }
  return matches.find((item) => !item.platform.variant || item.platform.variant === "v8") || matches[0];
}

function layerSize(manifest) {
  return (manifest.layers || []).reduce((sum, layer) => sum + (Number(layer.size) || 0), 0);
}

module.exports = {
  Registry,
  selectPlatform,
  layerSize,
  parseAuthenticate,
  digestOf,
  fileDigest,
  MANIFEST_ACCEPT,
};
