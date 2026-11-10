"use strict";

const fs = require("fs");
const path = require("path");
const { loadChannel, linuxPlatform, rowsFor, pullsFor } = require("../channel");
const { pullAndUnpack } = require("../oci/pull");
const { applyGlue } = require("../setup/apply-glue");
const { updateErpnext } = require("../setup/update");
const installerLog = require("../installer-log");
const paths = require("../paths");

function rememberDataDir(dataDir) {
  const file = paths.installJsonFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ dataDir }, null, 2) + "\n");
}

function frappeVersion(root) {
  try {
    const file = path.join(root, "home/frappe/frappe-bench/apps/frappe/frappe/__init__.py");
    const match = /__version__\s*=\s*"([^"]+)"/.exec(fs.readFileSync(file, "utf8"));
    return match ? match[1] : "";
  } catch (err) {
    return "";
  }
}

function installedDigest(dataDir) {
  try {
    const receipt = JSON.parse(fs.readFileSync(path.join(dataDir, "runtime", "erpnext", ".oci-receipt.json"), "utf8"));
    return receipt.platformDigest || "";
  } catch (err) {
    return "";
  }
}

function createWizardSession({ channelDir, glueDir, editionFile, editionId }) {
  const session = {
    channelDir,
    glueDir,
    editionFile,
    editionId: editionId || "logic-ethos-uk",
    stage: "welcome",
    screen: "welcome",
    step: "download",
    phrase: null,
    quiz: null,
    mode: "pinned",
    dataDir: "",
    error: "",
    progress: [],
    verified: [],
    frappeVersion: "",
    revision: 1,
    log: [],
    logOpen: true,
    prompt: null,
    overall: { received: 0, total: 0 },
  };
  const layerClock = new Map();
  let loadedChannel = null;

  function note(line) {
    const text = installerLog.write(line);
    session.log.push(text);
    if (session.log.length > 2000) session.log.splice(0, session.log.length - 2000);
  }

  function channel() {
    if (!loadedChannel) loadedChannel = loadChannel(session.channelDir);
    return loadedChannel;
  }

  function view() {
    const loaded = channel();
    const platform = linuxPlatform();
    return {
      stage: session.stage,
      mode: session.mode,
      platform,
      dataDir: session.dataDir,
      error: session.error,
      warning: session.mode === "latest"
        ? "Latest upstream stable is not the digest MySecureERP has tested. Check the source URLs before continuing."
        : "",
      rows: rowsFor(loaded, platform, session.mode),
      progress: session.progress,
      verified: session.verified,
      frappeVersion: session.frappeVersion,
      revision: session.revision,
      log: session.log,
      logOpen: true,
      logPath: installerLog.logFile(),
      prompt: session.prompt,
      overall: session.overall,
    };
  }

  function touch() {
    session.revision += 1;
  }

  function formatBytes(size) {
    const n = Number(size) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function formatRate(bytesPerSec) {
    if (!bytesPerSec || bytesPerSec <= 0) return "—";
    if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
    return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
  }

  function formatEta(seconds) {
    if (seconds == null || !Number.isFinite(seconds)) return "—";
    const whole = Math.max(0, Math.round(seconds));
    const minutes = Math.floor(whole / 60);
    const rest = whole % 60;
    return minutes ? `${minutes}m ${rest}s` : `${rest}s`;
  }

  async function download(onProgress) {
    session.error = "";
    session.stage = "download";
    session.logOpen = true;
    session.progress = [];
    session.verified = [];
    touch();
    const loaded = channel();
    const platform = linuxPlatform();
    const pulls = pullsFor(loaded, platform, session.mode);
    session.overall = {
      received: 0,
      total: pulls.reduce((sum, item) => sum + (Number(item.size) || 0), 0),
    };
    note(`Download starting. ${pulls.length} images, ${formatBytes(session.overall.total)} expected, platform ${platform}.`);
    pulls.forEach((item) => {
      note(`${item.name} ${item.version} from ${item.registry}/v2/${item.repository}/manifests/${item.reference} expected ${item.expectedPlatformDigest || "latest upstream"}`);
    });
    fs.mkdirSync(session.dataDir, { recursive: true });
    let lastUi = 0;
    const ping = (force) => {
      const now = Date.now();
      if (!force && now - lastUi < 250) return;
      lastUi = now;
      touch();
      if (onProgress) onProgress(view());
    };
    ping(true);
    for (const item of pulls) {
      const dest = path.join(session.dataDir, "runtime", item.id);
      note(`Pulling ${item.name} into ${dest}`);
      const receipt = await pullAndUnpack({
        image: item.image,
        reference: item.reference,
        platform,
        dest,
        cacheDir: path.join(session.dataDir, "runtime", "cache"),
        registry: item.registry,
        expectedIndexDigest: item.expectedIndexDigest || undefined,
        expectedPlatformDigest: item.expectedPlatformDigest || undefined,
        onEvent: (event) => {
          if (event.type === "fetch") note(`Fetching ${event.url}`);
          else if (event.type === "manifest-ok") note(`Verified manifest ${event.digest} from ${event.url}`);
          else if (event.type === "blob-start") note(`Blob ${event.url} expected ${event.digest}${event.resumed ? " (resuming)" : ""}`);
          else if (event.type === "blob-ok") note(`Verified ${event.digest} (${formatBytes(event.size)})${event.cached ? " already in the cache" : ""} from ${event.url}`);
          else if (event.type === "extract") note(`Extracting layer ${event.layer}/${event.layers} ${event.digest}`);
          else if (event.type === "error") note(`Error fetching ${event.url || ""}: ${event.message}`);
        },
        onProgress: (event) => {
          const key = event.digest;
          if (!layerClock.has(key)) layerClock.set(key, { at: Date.now(), base: event.received || 0, logged: 0 });
          const clock = layerClock.get(key);
          const elapsed = (Date.now() - clock.at) / 1000;
          const gained = Math.max(0, (event.received || 0) - clock.base);
          const speed = elapsed > 0.3 ? gained / elapsed : 0;
          const eta = speed > 0 && event.total ? (event.total - event.received) / speed : null;
          const row = {
            id: item.id,
            name: item.name,
            registry: event.registry,
            repository: event.repository,
            url: event.url,
            layer: event.layer,
            layers: event.layers,
            digest: event.digest,
            received: event.received,
            total: event.total,
            speed,
            eta,
          };
          const existing = session.progress.findIndex((entry) => entry.id === item.id);
          if (existing === -1) session.progress.push(row);
          else session.progress[existing] = row;
          const doneBefore = pulls.slice(0, pulls.indexOf(item)).reduce((sum, entry) => sum + (Number(entry.size) || 0), 0);
          session.overall.received = doneBefore + (Number(event.received) || 0);
          if (Date.now() - clock.logged > 2000) {
            clock.logged = Date.now();
            const pct = event.total ? Math.min(100, Math.round((event.received / event.total) * 100)) : 0;
            const overallPct = session.overall.total ? Math.min(100, Math.round((session.overall.received / session.overall.total) * 100)) : 0;
            note(`${item.name} layer ${event.layer}/${event.layers} ${pct}% ${formatBytes(event.received)} / ${formatBytes(event.total)} ${formatRate(speed)} ETA ${formatEta(eta)} overall ${overallPct}% ${event.url || ""}`);
          }
          ping(false);
        },
      });
      note(`${item.name} image digest ${receipt.platformDigest} matches the manifest. Index ${receipt.indexDigest}.`);
      session.verified.push({
        id: item.id,
        name: item.name,
        digest: receipt.platformDigest,
        status: "verified",
      });
    }
    const frappe = loaded.components.find((item) => item.id === "frappe");
    const erp = session.verified.find((item) => item.id === "erpnext");
    if (frappe && erp) {
      session.verified.push({
        id: "frappe",
        name: "Frappe",
        digest: erp.digest,
        status: "verified",
      });
    }
    session.stage = "verify";
    session.logOpen = true;
    note("Every image digest matches. Ready to install the MySecureERP glue on top of the unpacked images.");
    touch();
    return view();
  }

  function install() {
    session.logOpen = true;
    note("Installing MySecureERP glue onto the unpacked ERPNext image. The upstream trees are not modified.");
    const root = path.join(session.dataDir, "runtime", "erpnext");
    session.frappeVersion = frappeVersion(root);
    const loaded = channel();
    const erp = loaded.components.find((item) => item.id === "erpnext");
    applyGlue({
      erpnextRoot: root,
      mariadbRoot: path.join(session.dataDir, "runtime", "mariadb"),
      valkeyRoot: path.join(session.dataDir, "runtime", "valkey"),
      glueDir: session.glueDir,
      editionFile: session.editionFile,
      versionText: [
        `erpnext=${erp.version}`,
        `frappe=${session.frappeVersion || "unknown"}`,
        `edition=${session.editionId}`,
        "built=framework",
        "",
      ].join("\n"),
    });
    rememberDataDir(session.dataDir);
    session.stage = "install";
    note(`Glue applied. Frappe ${session.frappeVersion || "version unread"} was read from the verified image.`);
    touch();
    return view();
  }

  return { session, view, download, install, channel, note, touch, installedDigest: () => installedDigest(session.dataDir) };
}

function swapDirectories(current, staging, previous) {
  fs.rmSync(previous, { recursive: true, force: true });
  if (fs.existsSync(current)) fs.renameSync(current, previous);
  fs.renameSync(staging, current);
}

function restoreDirectory(current, previous) {
  fs.rmSync(current, { recursive: true, force: true });
  if (fs.existsSync(previous)) fs.renameSync(previous, current);
}

async function updateInstalledErpnext({ dataDir, channelDir, glueDir, editionFile, editionId, backup, migrate, onProgress }) {
  const loaded = loadChannel(channelDir);
  const platform = linuxPlatform();
  const component = loaded.components.find((item) => item.id === "erpnext");
  const target = component.platforms[platform].digest;
  const current = installedDigest(dataDir);
  const runtimeDir = path.join(dataDir, "runtime");
  const currentRoot = path.join(runtimeDir, "erpnext");
  const staging = path.join(runtimeDir, "erpnext-next");
  const previous = path.join(runtimeDir, "erpnext-previous");
  return updateErpnext({
    currentDigest: current,
    targetDigest: target,
    backup,
    pull: () => pullAndUnpack({
      image: component.image,
      reference: component.reference,
      platform,
      dest: staging,
      cacheDir: path.join(runtimeDir, "cache"),
      registry: component.registry,
      expectedIndexDigest: component.digest,
      expectedPlatformDigest: target,
      onProgress,
    }),
    swapIn: async () => {
      swapDirectories(currentRoot, staging, previous);
      applyGlue({
        erpnextRoot: currentRoot,
        mariadbRoot: path.join(runtimeDir, "mariadb"),
        valkeyRoot: path.join(runtimeDir, "valkey"),
        glueDir,
        editionFile,
        versionText: `erpnext=${component.version}\nfrappe=${frappeVersion(currentRoot)}\nedition=${editionId || ""}\nbuilt=framework\n`,
      });
    },
    migrate,
    rollback: async () => restoreDirectory(currentRoot, previous),
  });
}

module.exports = {
  createWizardSession,
  rememberDataDir,
  frappeVersion,
  installedDigest,
  swapDirectories,
  restoreDirectory,
  updateInstalledErpnext,
};
