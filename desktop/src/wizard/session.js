"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadChannel, linuxPlatform, rowsFor, pullsFor } = require("../channel");
const { pullAndUnpack } = require("../oci/pull");
const { applyGlue } = require("../setup/apply-glue");
const { updateErpnext } = require("../setup/update");

function rememberDataDir(dataDir) {
  const file = path.join(os.homedir(), ".config", "safekeepbooks", "install.json");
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
    mode: "pinned",
    dataDir: "",
    error: "",
    progress: [],
    verified: [],
    frappeVersion: "",
  };

  function channel() {
    return loadChannel(session.channelDir);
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
        ? "Latest upstream stable is not the digest SafeKeepBooks has tested. Check the source URLs before continuing."
        : "",
      rows: rowsFor(loaded, platform, session.mode),
      progress: session.progress,
      verified: session.verified,
      frappeVersion: session.frappeVersion,
    };
  }

  async function download(onProgress) {
    session.error = "";
    session.stage = "download";
    session.progress = [];
    session.verified = [];
    const loaded = channel();
    const platform = linuxPlatform();
    const pulls = pullsFor(loaded, platform, session.mode);
    fs.mkdirSync(session.dataDir, { recursive: true });
    for (const item of pulls) {
      const dest = path.join(session.dataDir, "runtime", item.id);
      const receipt = await pullAndUnpack({
        image: item.image,
        reference: item.reference,
        platform,
        dest,
        cacheDir: path.join(session.dataDir, "runtime", "cache"),
        registry: item.registry,
        expectedIndexDigest: item.expectedIndexDigest || undefined,
        expectedPlatformDigest: item.expectedPlatformDigest || undefined,
        onProgress: (event) => {
          const row = {
            id: item.id,
            name: item.name,
            registry: event.registry,
            repository: event.repository,
            layer: event.layer,
            layers: event.layers,
            received: event.received,
            total: event.total,
          };
          const existing = session.progress.findIndex((entry) => entry.id === item.id);
          if (existing === -1) session.progress.push(row);
          else session.progress[existing] = row;
          if (onProgress) onProgress(view());
        },
      });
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
    return view();
  }

  function install() {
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
    return view();
  }

  return { session, view, download, install, channel, installedDigest: () => installedDigest(session.dataDir) };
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
