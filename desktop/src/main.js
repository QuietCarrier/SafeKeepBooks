"use strict";

const { app, BrowserWindow, Menu, ipcMain, shell, session, dialog, clipboard, powerMonitor } = require("electron");
const { spawn, execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createBackupProvider } = require("./backup/provider");
const { backendLabel, formatAbsolute, formatRelative } = require("./backup/health");
const { createRuntime } = require("./runtime");
const { createWizardSession, updateInstalledErpnext } = require("./wizard/session");
const { addApp } = require("./setup/add-apps");
const { migrateLegacyInstall } = require("./migrate");
const { keys } = require("./keys");
const { dataRoots, appFiles, removeOwned, PACKAGE_ARGV } = require("./uninstall");
const { reapStale, hasPlaintext, realSlots, booksNeedProtection, siteAlreadyCreated, installIsComplete, discardUncommittedSetup, encryptionOff, recoveryNeeded, booksMenuEnabled } = require("./lifecycle");
const { rememberDataDir } = require("./wizard/session");

const originalConsoleError = console.error;
console.error = (...args) => {
  const text = args.map((item) => (item && item.stack) || String(item)).join(" ");
  if (text.includes("GUEST_VIEW_MANAGER_CALL") && text.includes("ERR_ABORTED")) return;
  originalConsoleError.apply(console, args);
};

const DEV_ROOT = path.resolve(__dirname, "..", "..");

function inContainer() {
  try {
    return /docker|podman|kubepods|containerd|pod-/.test(fs.readFileSync("/proc/1/cgroup", "utf8"));
  } catch (err) {
    return false;
  }
}

const softwareRendering = process.env.LOGICETHOS_NO_SANDBOX === "1" || inContainer();
if (softwareRendering) {
  // Nested desktops often cannot offer /dev/shm or a GPU compositor.
  // A normal Windows, macOS or Linux session does not take this path.
  app.commandLine.appendSwitch("no-sandbox");
  app.commandLine.appendSwitch("disable-dev-shm-usage");
  app.commandLine.appendSwitch("no-zygote");
  app.commandLine.appendSwitch("disable-gpu");
  app.commandLine.appendSwitch("disable-gpu-compositing");
  app.disableHardwareAcceleration();
}

function firstExistingFile(candidates) {
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || candidates[0];
}

function firstChannelDir() {
  const file = firstExistingFile([
    path.join(process.resourcesPath || "", "stable.json"),
    path.join(DEV_ROOT, "channel", "stable.json"),
  ]);
  return path.dirname(file);
}

function firstGlueDir() {
  const file = firstExistingFile([
    path.join(process.resourcesPath || "", "entrypoint.sh"),
    path.join(DEV_ROOT, "runtime", "entrypoint.sh"),
  ]);
  return path.dirname(file);
}

function firstEditionFile() {
  return firstExistingFile([
    process.env.LOGICETHOS_EDITION,
    path.join(process.resourcesPath || "", "edition.json"),
    path.join(DEV_ROOT, "editions", "logic-ethos-uk.json"),
  ].filter(Boolean));
}

function loadEdition() {
  const candidates = [
    process.env.LOGICETHOS_EDITION,
    path.join(process.resourcesPath || "", "edition.json"),
    path.join(DEV_ROOT, "editions", "logic-ethos-uk.json"),
  ].filter(Boolean);
  const file = candidates.find((candidate) => fs.existsSync(candidate));
  if (!file) throw new Error("Edition manifest not found");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function explainUsernsRestriction() {
  if (process.env.LOGICETHOS_USERNS_RESTRICTED !== "1") return;
  const flag = path.join(app.getPath("userData"), "userns-notice-shown");
  if (fs.existsSync(flag)) return;
  const notice = firstExistingFile([
    path.join(process.resourcesPath || "", "userns-restricted.txt"),
    path.join(DEV_ROOT, "desktop", "linux", "userns-restricted.txt"),
  ]);
  let detail = "Ubuntu is blocking unprivileged user namespaces. Install the MySecureERP .deb for a full sandbox.";
  try {
    if (notice && fs.existsSync(notice)) detail = fs.readFileSync(notice, "utf8").trim();
  } catch (err) {
    /* The short sentence above is enough. */
  }
  fs.mkdirSync(path.dirname(flag), { recursive: true });
  fs.writeFileSync(flag, "");
  dialog.showMessageBox({
    type: "warning",
    title: "Sandbox restricted",
    message: "The .deb is the simplest way to run with a full sandbox",
    detail,
  });
}

function loadRuntimeVersion(rootfs) {
  try {
    return fs.readFileSync(path.join(rootfs, "opt", "logicethos", "VERSION"), "utf8");
  } catch (err) {
    return "";
  }
}

function legacyLimaInstance() {
  if (process.platform !== "darwin") return false;
  try {
    const names = execFileSync("limactl", ["list", "--format", "{{.Name}}"], { encoding: "utf8" });
    return names.split(/\r?\n/).includes("SafeKeepBooks");
  } catch (err) {
    return false;
  }
}

const edition = loadEdition();
migrateLegacyInstall({ reuseDataDir: legacyLimaInstance() });
const wizard = createWizardSession({
  channelDir: firstChannelDir(),
  glueDir: firstGlueDir(),
  editionFile: firstEditionFile(),
  editionId: edition.id,
});
wizard.session.dataDir = process.env.LOGICETHOS_DATA_DIR || "";
const runtime = createRuntime({
  edition,
  resourcesPath: process.resourcesPath || "",
  devRoot: DEV_ROOT,
});
if (runtime.dataDir) discardUncommittedSetup(runtime.dataDir);
if (installIsComplete(runtime.dataDir)) wizard.session.stage = "done";
else if (booksNeedProtection(runtime.dataDir)) {
  wizard.session.stage = "protect";
  wizard.session.screen = "protect";
}
if (!wizard.session.dataDir) wizard.session.dataDir = runtime.dataDir;
let mainWindow = null;
let quitting = false;
let backupInFlight = null;
let cloudAgent = null;

function startCloudAgent() {
  if (!runtime.dataDir) return;
  const pairingPath = path.join(runtime.dataDir, "cloud-pairing.json");
  if (!fs.existsSync(pairingPath)) return;
  const statusPath = path.join(runtime.dataDir, "cloud-status.json");
  const status = {
    paired: true,
    connection: "offline",
    message: "Cloud sync is paired. Uploads are encrypted by the bundled key tool. This debug build does not start a background sync process.",
  };
  try {
    fs.writeFileSync(statusPath, JSON.stringify(status, null, 2));
  } catch (err) {
    wizard.note(`Cloud status was not written: ${err.message}`);
  }
}

function recoveryStatus() {
  const warning = "Write down your recovery phrase. If you lose it and every security key, nobody — including Logic Ethos — can restore your data.";
  const needed = recoveryNeeded(runtime.dataDir);
  const phrase = realSlots(runtime.dataDir).some((slot) => slot.type === "phrase");
  const fido = realSlots(runtime.dataDir).filter((slot) => slot.type === "fido").length;
  return {
    exists: phrase,
    confirmed: phrase,
    required: needed,
    methods: phrase ? ["phrase"] : [],
    yubikeyCount: fido,
    warning: needed ? warning : null,
  };
}

function pendingChoicesDir() {
  return path.join(runtime.dataDir, "setup-staging");
}

function keystoreDir() {
  if (!runtime.dataDir) return wizard.session.dataDir || "";
  if (siteAlreadyCreated(runtime.dataDir)) return runtime.dataDir;
  return pendingChoicesDir();
}

function keyTool() {
  return keys(DEV_ROOT, keystoreDir());
}

function commitSetupChoices() {
  const stagingKeys = path.join(pendingChoicesDir(), "keys");
  if (!fs.existsSync(stagingKeys)) return;
  const dest = path.join(runtime.dataDir, "keys");
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(stagingKeys, dest);
  fs.rmSync(pendingChoicesDir(), { recursive: true, force: true });
  rememberDataDir(runtime.dataDir);
}

const SEALED_TREES = ["secrets", "sites", "mariadb", "backups"];

async function openBooks() {
  if (!runtime.dataDir) return;
  const tool = keyTool();
  for (const name of SEALED_TREES) {
    const folder = path.join(runtime.dataDir, name);
    if (!fs.existsSync(folder)) continue;
    await tool.open(folder).catch(() => {});
  }
}

function encryptionIsOff() {
  return encryptionOff(runtime.dataDir) && !realSlots(runtime.dataDir).length;
}

function noteEncryptionOn() {
  if (!runtime.dataDir) return;
  fs.rmSync(path.join(runtime.dataDir, "keys", "encryption-off"), { force: true });
}

async function enableEncryptionInPlace() {
  const wasOff = encryptionOff(runtime.dataDir);
  noteEncryptionOn();
  if (!wasOff) return;
  const running = Boolean(runtime.proc) && runtime.exitCode === null;
  if (running) await runtime.stop();
  await sealBooks();
  wizard.note(running
    ? "Encryption is on. The books were encrypted on disk, then opened again."
    : "Encryption is on. Books that were stored in the clear are now encrypted.");
  if (running && wizard.session.stage === "done") {
    await openBooks();
    runtime.start();
  }
}

async function sealBooks() {
  if (!runtime.dataDir || !siteAlreadyCreated(runtime.dataDir) || encryptionIsOff()) return;
  const tool = keyTool();
  for (const name of SEALED_TREES) {
    const folder = path.join(runtime.dataDir, name);
    if (!fs.existsSync(folder)) continue;
    await tool.seal(folder).catch(() => {});
  }
}

function stopCloudAgent() {
  if (cloudAgent && cloudAgent.exitCode === null) cloudAgent.kill("SIGTERM");
  cloudAgent = null;
}

function versionLine() {
  const text = runtime.rootfs ? loadRuntimeVersion(runtime.rootfs) : "";
  const values = {};
  for (const line of text.split("\n")) {
    if (!line.includes("=")) continue;
    const [key, value] = line.split("=", 2);
    values[key.trim()] = value.trim();
  }
  return values;
}

function followSetupLog() {
  if (!runtime.dataDir) return;
  const file = path.join(runtime.dataDir, "logs", "setup.log");
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch (err) { return; }
  const parts = text.split(/\r|\n/).map((line) => line.trim()).filter(Boolean);
  const last = parts.length ? parts[parts.length - 1] : "";
  if (!last || last === wizard.session.setupLogLast || last.length > 240) return;
  wizard.session.setupLogLast = last;
  wizard.note(last);
}

async function snapshot() {
  const state = (await runtime.readState()) || {};
  const ports = (await runtime.readPorts()) || {};
  const local = createBackupProvider("local", { runtime, thresholds: edition.backup });
  const cloud = createBackupProvider("cloud", { runtime, thresholds: edition.backup });
  const backup = await local.getStatus();
  const cloudStatus = await cloud.getStatus();
  let phase = state.phase || "starting";
  let message = state.message || "";
  if (runtime.exited() && runtime.launchError && wizard.session.runtimeError !== runtime.launchError) {
    wizard.session.runtimeError = runtime.launchError;
    wizard.session.error = runtime.launchError.trim();
    wizard.note(`The books runtime stopped.\n${runtime.launchError.trim()}`);
  }
  if (wizard.session.stage !== "done") {
    phase = "wizard";
    message = wizard.session.error || message || `${edition.productName}, built on ERPNext, installs ERPNext from Frappe's official sources.`;
  } else if (runtime.exited() && phase !== "stopped" && phase !== "stopping") {
    phase = "error";
    message = (runtime.launchError && runtime.launchError.trim()) || message || `The backend stopped (exit ${runtime.exitCode}).`;
  }
  const versions = versionLine();
  const runtimeLine = [state.phase, state.message].filter(Boolean).join(" — ");
  if (runtimeLine && wizard.session.lastRuntimeLine !== runtimeLine && wizard.session.stage !== "done") {
    wizard.session.lastRuntimeLine = runtimeLine;
    wizard.note(`Runtime: ${runtimeLine}`);
  }
  if (wizard.session.stage !== "done") followSetupLog();
  const setupActive = wizard.session.stage !== "done";
  return {
    productName: edition.productName,
    setup: {
      active: setupActive,
      screen: setupActive ? (wizard.session.screen || "welcome") : "done",
      step: wizard.session.step || "download",
      status: friendlyStatus(),
      received: (wizard.session.overall && wizard.session.overall.received) || 0,
      total: (wizard.session.overall && wizard.session.overall.total) || 0,
      lines: wizard.session.log,
      dataDir: wizard.session.dataDir || runtime.dataDir,
      error: wizard.session.error || "",
      phrase: wizard.session.screen === "recovery" ? wizard.session.phrase : null,
      quiz: wizard.session.screen === "recovery" ? wizard.session.quiz : null,
    },
    publisher: edition.publisher,
    tagline: edition.tagline,
    phase,
    backendLabel: backendLabel(phase),
    backendMessage: message,
    webUrl: ports.webUrl || null,
    siteReady: await runtime.siteReady(),
    version: versions.erpnext || state.version || "",
    backup,
    cloud: cloudStatus,
    recovery: recoveryStatus(),
    restored: restoreMarker(),
    backupLocation: backupLocation(),
    backupHistory: backupHistory(),
    wizard: phase === "wizard" ? wizard.view() : null,
  };
}

function preferredBackupFolder() {
  if (!runtime.dataDir) return "";
  const pref = path.join(runtime.dataDir, "backup-location.json");
  try {
    const saved = JSON.parse(fs.readFileSync(pref, "utf8"));
    if (saved && saved.path) return saved.path;
  } catch (err) {
    /* The site backup folder is the default. */
  }
  return "";
}

function siteBackupFolder() {
  const site = (edition.site && edition.site.name) || "frontend";
  return runtime.dataDir ? path.join(runtime.dataDir, "sites", site, "private", "backups") : "";
}

function backupLocation() {
  return preferredBackupFolder() || siteBackupFolder() || "";
}

function backupHistory() {
  const folders = [preferredBackupFolder(), siteBackupFolder()].filter(Boolean);
  const seen = new Set();
  const rows = [];
  for (const folder of folders) {
    if (!folder || seen.has(folder) || !fs.existsSync(folder)) continue;
    seen.add(folder);
    let names = [];
    try {
      names = fs.readdirSync(folder);
    } catch (err) {
      continue;
    }
    for (const name of names) {
      if (!/database/.test(name) && !name.endsWith(".sql.gz")) continue;
      const match = name.match(/^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/);
      let at = null;
      try {
        at = match
          ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`
          : fs.statSync(path.join(folder, name)).mtime.toISOString();
      } catch (err) {
        at = null;
      }
      rows.push({
        name,
        at,
        relative: formatRelative(at),
        absolute: formatAbsolute(at),
        result: "Saved",
      });
    }
  }
  rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return rows.slice(0, 5);
}

function restoreMarker() {
  if (!runtime.dataDir) return null;
  const file = path.join(runtime.dataDir, "restore-complete.json");
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    return null;
  }
}

function broadcast() {
  refreshMenu();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  snapshot().then((snap) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("snapshot", snap);
  }).catch(() => {});
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: "#1c242b",
    title: edition.productName,
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: !softwareRendering,
      webviewTag: true,
    },
  });
  mainWindow.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
  if (process.env.LOGICETHOS_DEVTOOLS === "1") mainWindow.webContents.openDevTools({ mode: "detach" });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function booksAreRunning() {
  let phase = "";
  try {
    phase = JSON.parse(fs.readFileSync(path.join(runtime.dataDir, "state.json"), "utf8")).phase || "";
  } catch (err) {
    phase = "";
  }
  return booksMenuEnabled(wizard.session.stage, phase);
}

let menuReady = null;

function refreshMenu() {
  const ready = booksAreRunning();
  if (ready === menuReady && Menu.getApplicationMenu()) return;
  menuReady = ready;
  buildMenu();
}

function sendToWindow(channel) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel);
}

function buildMenu() {
  const ready = menuReady === true;
  const template = [
    {
      label: "File",
      submenu: [
        {
          label: "Backup",
          enabled: ready,
          click: () => sendToWindow("open-backup"),
        },
        {
          label: "Security",
          enabled: ready,
          click: () => sendToWindow("open-security"),
        },
        {
          label: "Check for updates",
          click: () => { ipcMain.emit("menu-update"); },
        },
        {
          label: "Uninstall",
          enabled: ready,
          click: () => sendToWindow("open-uninstall"),
        },
        {
          label: "Close",
          click: () => shutdown("menu"),
        },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function runBackup() {
  if (backupInFlight) return snapshot();
  const provider = createBackupProvider(edition.backup && edition.backup.provider, {
    runtime,
    thresholds: edition.backup,
  });
  if (!provider.describeCapabilities().available) return snapshot();
  backupInFlight = provider.runBackup().finally(() => {
    backupInFlight = null;
  });
  try {
    await backupInFlight;
  } catch (err) {
    // The appliance writes lastError into the status file. Surface it via snapshot.
  }
  return snapshot();
}

function guardNavigation(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    const allowed = (portsOrigin()) || "";
    if (allowed && url.startsWith(allowed)) return { action: "allow" };
    shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("did-fail-load", (_event, code) => {
    if (code === -3) return;
  });
  contents.on("will-navigate", (event, url) => {
    const allowed = portsOrigin();
    if (!allowed) return;
    if (url.startsWith("file://")) return;
    if (!url.startsWith(allowed)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });
}

function portsOrigin() {
  try {
    const ports = JSON.parse(fs.readFileSync(path.join(runtime.dataDir, "generated", "ports.json"), "utf8"));
    return ports.webUrl || "";
  } catch (err) {
    return "";
  }
}

function surfaceFailure(kind, reason) {
  const text = reason && reason.stack ? reason.stack : String(reason);
  try {
    wizard.note(`${kind}: ${text}`);
    wizard.session.error = `${text.split("\n")[0]}\n\n${suggestedFix(reason)}`;
    wizard.touch();
  } catch (err) {
    console.error(text);
  }
  if (app.isReady()) {
    dialog.showErrorBox(edition.productName, text.split("\n")[0]);
  }
}

process.on("unhandledRejection", (reason) => surfaceFailure("Unhandled rejection", reason));
process.on("uncaughtException", (err) => surfaceFailure("Uncaught exception", err));

app.whenReady().then(async () => {
  app.setName(edition.productName);
  const versions = versionLine();
  app.setAboutPanelOptions({
    applicationName: edition.productName,
    applicationVersion: versions.erpnext || app.getVersion(),
    copyright: `Copyright © ${new Date().getFullYear()} ${edition.publisher}. ERPNext and Frappe are licensed under GPL-3.0. ERPNext and Frappe are trademarks of Frappe Technologies Pvt. Ltd. ${edition.productName}, built on ERPNext, is an independent product and is not affiliated with or endorsed by Frappe.`,
  });
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === "notifications" || permission === "clipboard-sanitized-write");
  });
  app.on("web-contents-created", (_event, contents) => {
    guardNavigation(contents);
  });
  refreshMenu();
  logEnvironment();
  wizard.session.dataDir = wizard.session.dataDir || runtime.dataDir;
  const stale = reapStale(runtime.dataDir);
  if (stale.length) wizard.note(`Stopped ${stale.length} leftover books process${stale.length === 1 ? "" : "es"} from an earlier run.`);
  fs.rmSync(path.join(runtime.dataDir, "keys", "dek.open"), { force: true });
  if (fs.existsSync(path.join(runtime.dataDir, "keys", "device.key")) && !encryptionIsOff()) {
    const leftOpen = ["secrets", "sites", "mariadb", "backups"].filter((name) => hasPlaintext(path.join(runtime.dataDir, name)));
    if (leftOpen.length) {
      wizard.note(`The books were left unencrypted after a crash or a kill (${leftOpen.join(", ")}). Sealing them before continuing.`);
      await sealBooks();
    }
  }
  if (booksNeedProtection(runtime.dataDir)) {
    wizard.session.stage = "protect";
    wizard.session.screen = "protect";
    wizard.session.step = "setup";
    const unfinished = fs.existsSync(path.join(runtime.dataDir, "keys", "pending-phrase"));
    wizard.note(unfinished
      ? "The recovery phrase was started and not confirmed. That step is required before the books open."
      : "This data folder already has books, and they are not encrypted yet. Choose how to protect them. The database stays stopped until that is done.");
  } else if (wizard.session.stage !== "done") {
    wizard.session.screen = "welcome";
    wizard.session.step = "download";
    wizard.note("Ready. Waiting for Continue. No admin rights needed.");
  }
  createWindow();
  explainUsernsRestriction();
  if (runtime.available() && wizard.session.stage === "done") {
    openBooks().finally(() => runtime.start());
  }
  powerMonitor.on("shutdown", () => shutdown("logout"));
  startCloudAgent();
  setInterval(broadcast, 1000);
});

ipcMain.handle("snapshot", () => snapshot());
ipcMain.handle("wizard-mode", (_event, mode) => {
  wizard.session.mode = mode === "latest" ? "latest" : "pinned";
  return snapshot();
});
function suggestedFix(err) {
  const text = String((err && err.message) || err || "");
  if (/user namespace|bubblewrap|apparmor/i.test(text)) {
    return `Install the ${edition.productName} .deb. It allows user namespaces only for this app. The AppImage cannot change that without an administrator.`;
  }
  if (/digest|sha256/i.test(text)) {
    return "The download was discarded. Start the download again. A mismatch means those bytes were not the official image.";
  }
  if (/ENOTFOUND|ECONN|network|fetch/i.test(text)) {
    return "Check the network connection and try again. The activity log lists the URL that failed.";
  }
    return "The detail log has the same error. Use Copy log if you need to send it.";
}

function formatBytes(size) {
  const n = Number(size) || 0;
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  const mb = n / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

function friendlyStatus() {
  const step = wizard.session.step || "download";
  const overall = wizard.session.overall || {};
  const received = Number(overall.received) || 0;
  const total = Number(overall.total) || 0;
  const row = (wizard.session.progress || []).filter((item) => item && item.name).slice(-1)[0];
  if (step === "download") {
    const name = (row && row.name) || "ERPNext, MariaDB and Valkey";
    const amount = total ? `${formatBytes(received)} of ${formatBytes(total)}` : "starting";
    return `Downloading ${name} from the official Docker Hub registry, ${amount}`;
  }
  if (step === "verify") return "Verifying every download. Each sha256 has to match the official image.";
  if (step === "install") return "Installing on top of the official images. Your computer's password is not used.";
  if (step === "setup") return wizard.session.screen === "progress" ? "Setting up your database." : "Setting up your books on this computer.";
  return "Preparing.";
}

async function runInstall(dir) {
  wizard.session.dataDir = dir;
  runtime.dataDir = dir;
  runtime.rootfs = path.join(dir, "runtime", "erpnext");
  wizard.session.error = "";
  wizard.note(`Using data folder ${dir}`);
  wizard.note("No admin rights needed. This install does not use sudo.");
  if (runtime.available()) {
    wizard.session.step = "install";
    wizard.install();
    if (!runtime.proc || runtime.exited()) runtime.start();
    wizard.session.step = "setup";
    wizard.session.screen = "protect";
    wizard.note("The ERPNext runtime is already on this computer. Choose how to protect your books. This is separate from the login you will use inside the books.");
    return;
  }
  wizard.session.screen = "progress";
  wizard.session.step = "download";
  wizard.note("Downloading the pinned images from their registries.");
  broadcast();
  await wizard.download(() => broadcast());
  wizard.session.step = "verify";
  wizard.note("Every download was checked.");
  broadcast();
  wizard.session.step = "install";
  wizard.install();
  wizard.session.step = "setup";
  wizard.session.screen = "protect";
  wizard.note("Choose how to protect your books. This is separate from the login you will use inside the books.");
}

function logEnvironment() {
  wizard.note(`${edition.productName} ${app.getVersion()} starting on ${os.type()} ${os.release()} (${os.arch()}).`);
  wizard.note(`Electron ${process.versions.electron}, Chromium ${process.versions.chrome}.`);
  wizard.note(`Data folder default: ${runtime.dataDir}`);
  try {
    execFileSync("unshare", ["--user", "--map-root-user", "true"], { stdio: "ignore", timeout: 5000 });
    wizard.note("User namespaces: available.");
  } catch (err) {
    wizard.note(`User namespaces: the unshare probe failed (${err.message}). This does not change setup. MySecureERP runs the database with bubblewrap, which is checked next.`);
  }
  try {
    execFileSync("bwrap", ["--unshare-user", "--uid", "1000", "--gid", "0", "--ro-bind", "/", "/", "--", "/bin/true"], { stdio: "ignore", timeout: 5000 });
    wizard.note("bubblewrap: can create a user namespace.");
  } catch (err) {
    wizard.note(`bubblewrap: could not create a user namespace. ${suggestedFix(err)}`);
  }
  let instances = "";
  try { instances = fs.readFileSync("/proc/sys/fs/inotify/max_user_instances", "utf8").trim(); } catch (err) { instances = ""; }
  const probe = path.join(os.tmpdir(), `mysecureerp-inotify-${process.pid}`);
  try {
    fs.writeFileSync(probe, "x");
    const watcher = fs.watch(probe);
    watcher.close();
    wizard.note(`File watching is available. If Chromium prints "inotify_init() failed: Too many open files (24)", that is the kernel inotify instance limit (fs.inotify.max_user_instances is ${instances || "set by the system"}), which fills up when many apps are open. The 24 is the error number, not a count of files. It is not a fault in MySecureERP and it does not block setup.`);
  } catch (err) {
    wizard.note(`File watching is busy because the kernel inotify instance limit is exhausted (fs.inotify.max_user_instances is ${instances || "set by the system"}, ${err.code || err.message}). That is normal on a machine running many apps. It is not a fault in MySecureERP, and setup continues.`);
  } finally {
    fs.rmSync(probe, { force: true });
  }
  try {
    const limit = execFileSync("bash", ["-lc", "ulimit -n"], { encoding: "utf8", timeout: 2000 }).trim();
    wizard.note(`Open-file limit (ulimit -n): ${limit}`);
  } catch (err) {
    wizard.note(`Open-file limit: could not be read (${err.message}).`);
  }
  wizard.note("MySecureERP, built on ERPNext. ERPNext and Frappe are trademarks of Frappe Technologies Pvt. Ltd. MySecureERP is an independent product and is not affiliated with or endorsed by Frappe.");
}

function showLogin(message) {
  wizard.session.screen = "login";
  wizard.session.step = "setup";
  wizard.session.error = message || "";
}

async function beginRecovery() {
  const dir = path.join(runtime.dataDir, "keys");
  fs.mkdirSync(dir, { recursive: true });
  const started = await zkCommand(["start", "--dir", dir]);
  wizard.session.phrase = started.words || [];
  const quiz = await zkCommand(["quiz", "--dir", dir]);
  wizard.session.quiz = quiz.questions || [];
  wizard.session.screen = "recovery";
  wizard.session.step = "setup";
  wizard.session.error = "";
  wizard.note(started.warning || "Write down the recovery phrase shown on screen. It is not your computer's password.");
}

let consoleBusy = false;

ipcMain.handle("setup-continue", async (_event, body) => {
  if (consoleBusy) return snapshot();
  consoleBusy = true;
  try {
    const dir = String((body && body.dataDir) || "").trim() || wizard.session.dataDir || runtime.dataDir;
    await runInstall(dir);
    return snapshot();
  } catch (err) {
    const reason = (err && err.message) || String(err);
    wizard.session.screen = "progress";
    wizard.session.error = `${reason}\n\n${suggestedFix(err)}`;
    wizard.note(`Failed: ${reason}`);
    wizard.note(suggestedFix(err));
    return snapshot();
  } finally {
    consoleBusy = false;
  }
});

ipcMain.handle("setup-back", async () => {
  wizard.session.stage = "protect";
  wizard.session.screen = "protect";
  wizard.session.error = "";
  return snapshot();
});

ipcMain.handle("setup-login", async (_event, form) => {
  const fullName = String((form && form.fullName) || "").trim() || "Administrator";
  const email = String((form && form.email) || "").trim() || "admin@localhost";
  const password = String((form && form.password) || "");
  const confirm = String((form && form.confirm) || "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    showLogin("Enter an email address with a domain, such as admin@example.com. ERPNext does not accept admin@localhost.");
    return snapshot();
  }
  if (password.length < 8) {
    showLogin("Use at least 8 characters. This is the ERPNext administrator password, not your computer's password and not the encryption password.");
    return snapshot();
  }
  if (password !== confirm) {
    showLogin("Those passwords do not match.");
    return snapshot();
  }
  if (consoleBusy) return snapshot();
  consoleBusy = true;
  try {
    wizard.session.error = "";
    wizard.session.screen = "progress";
    wizard.session.step = "setup";
    const choices = keystoreDir();
    const chose = encryptionOff(choices) || realSlots(choices).length > 0;
    if (!chose && !siteAlreadyCreated(runtime.dataDir)) {
      showLogin("Choose encryption before creating the ERPNext administrator. Nothing from this attempt has been kept.");
      return snapshot();
    }
    wizard.note(`Creating the ERPNext login for ${email}. This is the administrator account for ERPNext. It stays on this computer.`);
    wizard.note("Setting up your database. This takes a few minutes and only happens once.");
    if (!runtime.proc || runtime.exited()) {
      await openBooks();
      runtime.start();
    }
    broadcast();
    await runtime.setup({ fullName, email, password });
    if (!siteAlreadyCreated(runtime.dataDir)) {
      throw new Error("ERPNext did not finish creating the site.");
    }
    commitSetupChoices();
    rememberDataDir(runtime.dataDir);
    wizard.note("The ERPNext login was created on this computer. The encryption choice is saved now that ERPNext is up.");
    wizard.session.screen = "done";
    wizard.session.step = "setup";
    return snapshot();
  } catch (err) {
    const reason = (err && err.message) || String(err);
    wizard.note(`Failed: ${reason}`);
    wizard.note(suggestedFix(err));
    showLogin(`${reason} ${suggestedFix(err)}`);
    return snapshot();
  } finally {
    consoleBusy = false;
  }
});

ipcMain.handle("setup-phrase", async (_event, body) => {
  try {
    const dir = path.join(keystoreDir(), "keys");
    await zkCommand(["confirm", "--dir", dir], JSON.stringify({ answers: (body && body.answers) || {} }));
    wizard.session.phrase = null;
    wizard.session.quiz = null;
    wizard.session.error = "";
    wizard.session.screen = "done";
    wizard.note("Recovery phrase confirmed. It has been removed from this computer.");
    return snapshot();
  } catch (err) {
    const reason = (err && err.message) || String(err);
    wizard.session.screen = "recovery";
    wizard.session.error = reason;
    wizard.note(`Failed: ${reason}`);
    return snapshot();
  }
});

ipcMain.handle("setup-unprotected", async () => {
  const folder = path.join(keystoreDir(), "keys");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "encryption-off"), "The books on this computer are not encrypted.\n");
  wizard.note("Continuing without encryption. It can be turned on later from Security settings.");
  const existing = siteAlreadyCreated(runtime.dataDir);
  if (existing) {
    wizard.session.stage = "done";
    wizard.session.screen = "done";
    wizard.note("These books already exist. They are not encrypted. Opening them.");
    if (!runtime.proc || runtime.exited()) runtime.start();
  } else {
    wizard.session.screen = "login";
    wizard.session.step = "setup";
  }
  return snapshot();
});

ipcMain.handle("setup-protected", async () => {
  const choices = keystoreDir();
  if (siteAlreadyCreated(runtime.dataDir)) noteEncryptionOn();
  if (!realSlots(choices).some((slot) => slot.type === "phrase")) {
    wizard.session.screen = "protect";
    wizard.session.error = "Write down the recovery phrase and confirm the three words. This step is required.";
    return snapshot();
  }
  for (const name of ["pending-phrase", "pending-quiz"]) {
    const file = path.join(choices, "keys", name);
    if (fs.existsSync(file) && !realSlots(choices).some((slot) => slot.type === "phrase")) {
      fs.rmSync(file, { force: true });
      wizard.note("Removed an unfinished recovery phrase left by an earlier version.");
    }
  }
  const existing = siteAlreadyCreated(runtime.dataDir);
  wizard.session.screen = existing ? "done" : "login";
  wizard.session.step = "setup";
  wizard.note(existing
    ? "These books already exist. They will be encrypted whenever MySecureERP is closed. Opening them."
    : "Encryption is set. It is kept only in this session until ERPNext is up. Next is the ERPNext login. It is the administrator account for ERPNext, and it is separate from the encryption password.");
  if (existing) {
    try {
      const folder = path.join(runtime.dataDir, "backups");
      fs.mkdirSync(folder, { recursive: true });
      const marker = path.join(folder, "readme.txt");
      if (!fs.existsSync(marker)) fs.writeFileSync(marker, "Backups in this folder are encrypted with your data key.\n");
      await keyTool().seal(folder);
      wizard.note("Local backups are encrypted on disk with your data key.");
    } catch (err) {
      wizard.note(`Backups were not sealed yet: ${err.message}`);
    }
  }
  if (existing) {
    wizard.session.stage = "done";
    wizard.session.screen = "done";
    await openBooks();
    if (!runtime.proc || runtime.exited()) runtime.start();
  }
  return snapshot();
});

ipcMain.handle("setup-open", async () => {
  if (!installIsComplete(runtime.dataDir)) {
    wizard.session.stage = "welcome";
    wizard.session.screen = "welcome";
    wizard.note("ERPNext is not up yet, so this attempt was not saved. Setup starts again.");
    return snapshot();
  }
  wizard.session.stage = "done";
  wizard.session.screen = "done";
  wizard.note("Opening the books.");
  if (!runtime.proc || runtime.exited()) {
    await openBooks();
    runtime.start();
  }
  return snapshot();
});

ipcMain.handle("wizard-stage", async (_event, next, dataDir) => {
  wizard.note(`Action: ${next}${dataDir ? ` (data folder ${dataDir})` : ""}`);
  try {
    if (dataDir) wizard.session.dataDir = dataDir;
    if (!wizard.session.dataDir) wizard.session.dataDir = runtime.dataDir;
    wizard.session.error = "";
    if (next === "download") {
      await wizard.download(() => broadcast());
      return snapshot();
    }
    if (next === "install") {
      wizard.install();
      runtime.dataDir = wizard.session.dataDir;
      runtime.rootfs = path.join(runtime.dataDir, "runtime", "erpnext");
      wizard.session.stage = "admin";
      wizard.note("Starting the books runtime to create the ERPNext administrator.");
      if (!runtime.proc || runtime.exited()) runtime.start();
      wizard.touch();
      return snapshot();
    }
    wizard.session.stage = next || wizard.session.stage;
    if (["download", "verify", "install"].includes(wizard.session.stage)) wizard.session.logOpen = true;
    wizard.touch();
    return snapshot();
  } catch (err) {
    const reason = (err && err.message) || String(err);
    wizard.session.error = `${reason}\n\n${suggestedFix(err)}`;
    wizard.note(`Failed: ${err && err.stack ? err.stack : reason}`);
    wizard.touch();
    return snapshot();
  }
});
ipcMain.handle("wizard-log-open", (_event, open) => {
  wizard.session.logOpen = Boolean(open);
  wizard.touch();
  return snapshot();
});
ipcMain.handle("copy-installer-log", () => {
  clipboard.writeText((wizard.session.log || []).join("\n"));
  wizard.note("Copied the console to the clipboard.");
  return snapshot();
});
ipcMain.handle("open-installer-log", () => {
  const dir = require("./installer-log").logDir();
  fs.mkdirSync(dir, { recursive: true });
  return shell.openPath(dir);
});
ipcMain.on("menu-update", async () => {
  try {
    if (runtime.available()) await runtime.stop();
    await updateInstalledErpnext({
      dataDir: runtime.dataDir,
      channelDir: firstChannelDir(),
      glueDir: firstGlueDir(),
      editionFile: firstEditionFile(),
      editionId: edition.id,
      backup: () => runtime.backup(),
      migrate: () => runtime.exec("migrate-if-needed"),
    });
    runtime.rootfs = path.join(runtime.dataDir, "runtime", "erpnext");
    runtime.start();
  } catch (err) {
    dialog.showErrorBox("Check for updates", err.message || "The update did not finish");
  }
});
ipcMain.on("menu-add-app", () => {
  addApp().catch((err) => {
    dialog.showErrorBox("Add an app", err.message || "Add apps is not available yet");
  });
});
ipcMain.handle("backup", () => runBackup());
ipcMain.handle("sync-now", async () => {
  const pairing = runtime.dataDir ? path.join(runtime.dataDir, "cloud-pairing.json") : "";
  if (!pairing || !fs.existsSync(pairing)) {
    throw new Error("Cloud sync is not set up.");
  }
  const statusPath = path.join(runtime.dataDir, "cloud-status.json");
  let current = {};
  try {
    current = JSON.parse(fs.readFileSync(statusPath, "utf8"));
  } catch (err) {
    current = { paired: true };
  }
  fs.writeFileSync(statusPath, JSON.stringify({
    ...current,
    paired: true,
    connection: "syncing",
    lastError: null,
    message: "Sync requested. This computer encrypts the upload. The hub cannot read it.",
  }, null, 2));
  return snapshot();
});
ipcMain.handle("choose-backup-folder", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Choose backup folder",
    properties: ["openDirectory", "createDirectory"],
  });
  if (!result.canceled && result.filePaths && result.filePaths[0] && runtime.dataDir) {
    fs.mkdirSync(runtime.dataDir, { recursive: true });
    fs.writeFileSync(
      path.join(runtime.dataDir, "backup-location.json"),
      JSON.stringify({ path: result.filePaths[0] }, null, 2)
    );
  }
  return snapshot();
});
ipcMain.handle("open-backup-folder", () => {
  const folder = backupLocation();
  if (folder) {
    fs.mkdirSync(folder, { recursive: true });
    return shell.openPath(folder);
  }
  return "";
});
ipcMain.handle("setup", async (_event, form) => {
  if (!installIsComplete(runtime.dataDir)) {
    throw new Error("Create the ERPNext administrator from the setup screens. An unfinished attempt is not saved.");
  }
  const fullName = String((form && form.fullName) || "").trim();
  const email = String((form && form.email) || "").trim();
  const password = String((form && form.password) || "");
  const confirm = String((form && form.confirm) || "");
  if (!fullName) throw new Error("Enter your name");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address");
  if (password.length < 8) throw new Error("Password must be at least 8 characters");
  if (password !== confirm) throw new Error("Passwords do not match");
  await runtime.setup({ fullName, email, password });
  return snapshot();
});
ipcMain.handle("retry", async () => {
  if (runtime.dataDir) {
    fs.rmSync(path.join(runtime.dataDir, "setup-failed"), { force: true });
    fs.rmSync(path.join(runtime.dataDir, "shutdown.requested"), { force: true });
  }
  if (!runtime.proc || runtime.exited()) runtime.start();
  return snapshot();
});
function packagedDeb() {
  return process.platform === "linux" && fs.existsSync("/opt/MySecureERP/mysecureerp");
}

ipcMain.handle("uninstall-info", () => {
  const slots = realSlots(runtime.dataDir);
  const off = encryptionOff(runtime.dataDir);
  return {
    encrypted: !off && slots.length > 0,
    slots,
    dataDir: runtime.dataDir,
    appImage: process.env.APPIMAGE || "",
    packaged: packagedDeb(),
  };
});

ipcMain.handle("uninstall-run", async (_event, body) => {
  const mode = body && body.mode === "app" ? "app" : "all";
  if (mode === "all" && String((body && body.confirm) || "") !== "DELETE") {
    throw new Error("Type DELETE to confirm. This cannot be undone.");
  }
  if (mode === "app" && !(body && body.confirmed)) {
    throw new Error("Confirm that the application files should be removed. The books stay on this computer.");
  }
  const slots = realSlots(runtime.dataDir);
  const encrypted = !encryptionOff(runtime.dataDir) && slots.length > 0;
  if (mode === "all" && encrypted) {
    await keyTool().proveUnlock({
      method: body.method,
      password: body.password,
      phrase: body.phrase,
      pin: body.pin,
    });
  }
  if (runtime && typeof runtime.stop === "function") await runtime.stop();
  const home = os.homedir();
  const removed = [];
  if (mode === "all") {
    const roots = dataRoots(runtime.dataDir, process.env, home);
    removed.push(...removeOwned(roots, roots, home));
  } else if (packagedDeb()) {
    const removedPackage = await new Promise((resolve) => {
      const child = spawn(PACKAGE_ARGV[0], PACKAGE_ARGV.slice(1), { stdio: "ignore" });
      child.on("error", () => resolve(false));
      child.on("exit", (code) => resolve(code === 0));
    });
    if (!removedPackage) {
      throw new Error("The package is still installed. Remove it with: sudo apt remove mysecureerp");
    }
  } else {
    const files = appFiles({
      home,
      env: process.env,
      appImage: process.env.APPIMAGE || "",
      packaged: false,
    });
    removed.push(...removeOwned(files, files, home));
  }
  setTimeout(() => app.exit(0), 400);
  return { removed, deb: packagedDeb() ? "sudo apt remove mysecureerp" : "" };
});

ipcMain.handle("security-state", async () => ({
  encrypted: !encryptionOff(runtime.dataDir) && realSlots(runtime.dataDir).length > 0,
  slots: await keyTool().slots(),
}));
async function abandonUnfinishedUpgrade() {
  if (!runtime.dataDir || !encryptionOff(runtime.dataDir)) return;
  const keysDir = path.join(runtime.dataDir, "keys");
  for (const name of ["pending-phrase", "pending-quiz", "pending-fido"]) {
    fs.rmSync(path.join(keysDir, name), { force: true });
  }
  for (const slot of realSlots(runtime.dataDir)) {
    if (slot.type === "phrase") continue;
    try { await keyTool().removeSlot(slot.id, false); } catch (err) { /* the books stay unencrypted */ }
  }
}

ipcMain.handle("security-upgrade-begin", async (_event, body) => {
  if (!encryptionOff(runtime.dataDir)) {
    throw new Error("Encryption is already on. Change the password or the security keys from this screen.");
  }
  const method = body && body.method;
  const password = String((body && body.password) || "");
  const name = String((body && body.name) || "").trim();
  const pin = String((body && body.pin) || "");
  try {
    if (method === "password") {
      await keyTool().enrollPassphrase(password);
    } else if (method === "key" || method === "both") {
      if (!name) throw new Error("Give this security key a name.");
      if (method === "both" && password.length < 8) {
        throw new Error("Use at least 8 characters. This is not your computer's password.");
      }
      const probe = await keyTool().probe();
      if (probe.hardware > 0 || pin) {
        try {
          await keyTool().holdFido(name, pin);
        } catch (err) {
          if (!(probe.simulated || probe.softAvailable)) throw err;
          await keyTool().holdSoftFido(name);
        }
      } else if (probe.simulated || probe.softAvailable) {
        await keyTool().holdSoftFido(name);
      } else {
        throw new Error(probe.message || "Plug in a security key and touch it.");
      }
      await keyTool().commitFido(method === "both" ? password : "");
    } else {
      throw new Error("Choose a password or a security key.");
    }
    return await keyTool().phraseStart();
  } catch (err) {
    await abandonUnfinishedUpgrade();
    throw err;
  }
});
ipcMain.handle("security-upgrade-finish", async (_event, answers) => {
  await keyTool().phraseConfirm(answers || {});
  await enableEncryptionInPlace();
  return {
    ok: true,
    message: "The books on this computer are now encrypted. You can add or remove security keys at any time from File > Security.",
  };
});
ipcMain.handle("security-upgrade-cancel", async () => {
  await abandonUnfinishedUpgrade();
  return { ok: true };
});
ipcMain.handle("security-probe", () => keyTool().probe());
ipcMain.handle("security-slots", () => keyTool().slots());
ipcMain.handle("security-passphrase", async (_event, password) => {
  const result = await keyTool().enrollPassphrase(password);
  await enableEncryptionInPlace();
  return result;
});
ipcMain.handle("security-phrase-pending", () => keyTool().phrasePending());
ipcMain.handle("security-phrase-start", () => keyTool().phraseStart());
ipcMain.handle("security-phrase-confirm", async (_event, answers) => {
  const result = await keyTool().phraseConfirm(answers || {});
  await enableEncryptionInPlace();
  return result;
});
ipcMain.handle("security-fido-pending", () => keyTool().fidoPending());
ipcMain.handle("security-fido-hold", (_event, body) => keyTool().holdFido((body && body.label) || "", body && body.pin));
ipcMain.handle("security-fido-hold-soft", (_event, body) => keyTool().holdSoftFido((body && body.label) || ""));
ipcMain.handle("security-fido-commit", async (_event, body) => {
  const result = await keyTool().commitFido(body && body.password);
  await enableEncryptionInPlace();
  return result;
});
ipcMain.handle("security-fido", async (_event, body) => {
  const result = await keyTool().enrollFido(body && body.label, body && body.pin, body && body.password);
  await enableEncryptionInPlace();
  return result;
});
ipcMain.handle("security-soft-key", async (_event, body) => {
  const result = await keyTool().enrollSoftFido(body && body.label, body && body.password);
  await enableEncryptionInPlace();
  return result;
});
ipcMain.handle("security-remove", (_event, body) => keyTool().removeSlot(body && body.id, Boolean(body && body.rotate)));
ipcMain.handle("security-seal", async (_event, folder) => {
  const target = folder || path.join(runtime.dataDir, "backups");
  fs.mkdirSync(target, { recursive: true });
  const marker = path.join(target, "readme.txt");
  if (!fs.existsSync(marker) && !fs.existsSync(`${marker}.leenc`)) {
    fs.writeFileSync(marker, "MySecureERP backups in this folder are encrypted with your data key.\n");
  }
  return keyTool().seal(target);
});
ipcMain.handle("recovery-start", () => keyTool().phraseStart());
ipcMain.handle("recovery-quiz", async () => {
  const started = await keyTool().phraseStart();
  return { questions: started.questions || [] };
});
ipcMain.handle("recovery-confirm", (_event, answers) => keyTool().phraseConfirm(answers || {}));
ipcMain.handle("probe-yubikey", async () => {
  const probe = await keyTool().probe();
  return { ok: false, message: probe.message, simulated: probe.simulated };
});
ipcMain.handle("restore-cloud", async () => {
  throw new Error("Cloud restore runs on this computer with the bundled key tool. Sign in, then unlock with a recovery phrase or security key. This debug build does not start a host scripting language.");
});
ipcMain.handle("recovery-enroll", async (_event, label) => {
  try {
    if (process.env.MYSECUREERP_SOFT_FIDO === "1") return await keyTool().enrollSoftFido(label || "Software security key");
    const probe = await keyTool().probe();
    return { ok: false, message: probe.message };
  } catch (err) {
    return { ok: false, message: err.message || "No security key responded" };
  }
});
ipcMain.handle("open-logs", () => {
  const log = runtime.dataDir ? path.join(runtime.dataDir, "logs") : "";
  if (log) return shell.openPath(log);
  return "";
});
ipcMain.on("menu-backup", () => {
  runBackup().then(broadcast);
});

function shutdown(reason) {
  if (quitting) return;
  quitting = true;
  try {
    wizard.note(`Closing (${reason}). The database is stopped, then the books are encrypted.`);
  } catch (err) { /* the log is best-effort while exiting */ }
  stopCloudAgent();
  Promise.resolve()
    .then(() => runtime.stop())
    .then(() => sealBooks())
    .catch((err) => {
      try { wizard.note(`The books could not be sealed on exit: ${err.message || err}`); } catch (again) { /* ignore */ }
    })
    .finally(() => app.exit(0));
}

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  process.on(signal, () => shutdown(signal));
}

app.on("before-quit", (event) => {
  if (quitting) return;
  event.preventDefault();
  shutdown("window");
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
