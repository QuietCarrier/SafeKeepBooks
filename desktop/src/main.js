"use strict";

const { app, BrowserWindow, Menu, ipcMain, shell, session } = require("electron");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { createBackupProvider } = require("./backup/provider");
const { backendLabel } = require("./backup/health");
const { createRuntime } = require("./runtime");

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

function loadRuntimeVersion(rootfs) {
  try {
    return fs.readFileSync(path.join(rootfs, "opt", "logicethos", "VERSION"), "utf8");
  } catch (err) {
    return "";
  }
}

const edition = loadEdition();
const runtime = createRuntime({
  edition,
  resourcesPath: process.resourcesPath || "",
  devRoot: DEV_ROOT,
});
let mainWindow = null;
let quitting = false;
let backupInFlight = null;
let cloudAgent = null;

function startCloudAgent() {
  if (!runtime.dataDir) return;
  const pairingPath = path.join(runtime.dataDir, "cloud-pairing.json");
  const script = path.join(DEV_ROOT, "server", "zk_agent.py");
  if (!fs.existsSync(pairingPath) || !fs.existsSync(script)) return;
  let pairing = {};
  try {
    pairing = JSON.parse(fs.readFileSync(pairingPath, "utf8"));
  } catch (err) {
    return;
  }
  if (pairing.version !== 2) return;
  cloudAgent = spawn(
    "python3",
    [script, "--pairing", pairingPath, "--status", path.join(runtime.dataDir, "cloud-status.json")],
    {
      env: { ...process.env, PYTHONPATH: path.join(DEV_ROOT, "server") },
      stdio: "ignore",
    }
  );
}

function recoveryStatus() {
  const warning = "Write down your recovery phrase. If you lose it and every YubiKey, nobody — including Logic Ethos — can restore your data.";
  const dir = runtime.dataDir ? path.join(runtime.dataDir, "keys") : "";
  const file = dir ? path.join(dir, "keystore.json") : "";
  if (!file || !fs.existsSync(file)) {
    return { exists: false, confirmed: false, methods: [], yubikeyCount: 0, warning };
  }
  try {
    const store = JSON.parse(fs.readFileSync(file, "utf8"));
    const methods = [];
    if (store.recoveryConfirmed) methods.push("phrase");
    if (store.yubikeys && store.yubikeys.length) methods.push("yubikey");
    return {
      exists: true,
      confirmed: Boolean(store.recoveryConfirmed),
      methods,
      yubikeyCount: (store.yubikeys || []).length,
      warning: store.recoveryConfirmed ? null : warning,
    };
  } catch (err) {
    return { exists: false, confirmed: false, methods: [], yubikeyCount: 0, warning };
  }
}

function zkCommand(args, stdin) {
  return new Promise((resolve, reject) => {
    const child = spawn("python3", ["-m", "logicethos_zk", ...args], {
      cwd: path.join(DEV_ROOT, "server"),
      env: { ...process.env, PYTHONPATH: path.join(DEV_ROOT, "server") },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error((err || out).trim() || "Recovery command failed"));
        return;
      }
      try {
        resolve(out.trim() ? JSON.parse(out) : {});
      } catch (parseError) {
        reject(parseError);
      }
    });
    if (stdin) child.stdin.end(stdin);
    else child.stdin.end();
  });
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

async function snapshot() {
  const state = (await runtime.readState()) || {};
  const ports = (await runtime.readPorts()) || {};
  const local = createBackupProvider("local", { runtime, thresholds: edition.backup });
  const cloud = createBackupProvider("cloud", { runtime, thresholds: edition.backup });
  const backup = await local.getStatus();
  const cloudStatus = await cloud.getStatus();
  let phase = state.phase || "starting";
  let message = state.message || "";
  if (!runtime.available()) {
    phase = "error";
    message = "The ERPNext runtime is not installed. Build it with scripts/build.sh, or reinstall Logic Ethos ERP.";
  } else if (runtime.exited() && phase !== "stopped" && phase !== "stopping") {
    phase = "error";
    message = message || `The backend stopped (exit ${runtime.exitCode}).`;
  }
  const versions = versionLine();
  return {
    productName: edition.productName,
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
  };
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

function buildMenu() {
  const template = [
    {
      label: edition.productName,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [
        {
          label: "Back up now",
          click: () => { ipcMain.emit("menu-backup"); },
        },
        {
          label: "Open data folder",
          click: () => shell.openPath(runtime.dataDir || ""),
        },
        { type: "separator" },
        { role: "close" },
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

app.whenReady().then(() => {
  app.setName(edition.productName);
  const versions = versionLine();
  app.setAboutPanelOptions({
    applicationName: edition.productName,
    applicationVersion: versions.erpnext || app.getVersion(),
    copyright: `Copyright © ${new Date().getFullYear()} ${edition.publisher}. ERPNext and Frappe are GPL-3.0.`,
  });
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === "notifications" || permission === "clipboard-sanitized-write");
  });
  app.on("web-contents-created", (_event, contents) => {
    guardNavigation(contents);
  });
  buildMenu();
  createWindow();
  if (runtime.available()) runtime.start();
  startCloudAgent();
  setInterval(broadcast, 1000);
});

ipcMain.handle("snapshot", () => snapshot());
ipcMain.handle("backup", () => runBackup());
ipcMain.handle("setup", async (_event, form) => {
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
ipcMain.handle("recovery-start", () => {
  const dir = path.join(runtime.dataDir, "keys");
  fs.mkdirSync(dir, { recursive: true });
  return zkCommand(["start", "--dir", dir]);
});
ipcMain.handle("recovery-quiz", () => zkCommand(["quiz", "--dir", path.join(runtime.dataDir, "keys")]));
ipcMain.handle("recovery-confirm", (_event, answers) => zkCommand(
  ["confirm", "--dir", path.join(runtime.dataDir, "keys")],
  JSON.stringify({ answers: answers || {} })
));
ipcMain.handle("probe-yubikey", async () => {
  try {
    return await zkCommand(["probe-yubikey", "--dir", path.join(runtime.dataDir, "keys")]);
  } catch (err) {
    const message = String(err.message || "No YubiKey responded").replace(/^Error:\s*/, "");
    return { ok: false, message };
  }
});
ipcMain.handle("restore-cloud", async (event, form) => {
  const request = JSON.stringify({
    hubHost: String((form && form.host) || "").trim(),
    hubPort: Number(form && form.port) || 2222,
    customerId: String((form && form.customerId) || "").trim().toLowerCase(),
    accountPassword: String((form && form.accountPassword) || ""),
    deviceLabel: String((form && form.deviceLabel) || "This computer").trim(),
    phrase: String((form && form.phrase) || ""),
    revokeOthers: Boolean(form && form.revokeOthers),
  });
  await new Promise((resolve, reject) => {
    const child = spawn("python3", ["-m", "logicethos_zk", "restore", "--dir", runtime.dataDir], {
      cwd: path.join(DEV_ROOT, "server"),
      env: { ...process.env, PYTHONPATH: path.join(DEV_ROOT, "server") },
    });
    let buffer = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      buffer += chunk.toString();
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (!line) continue;
        try {
          const payload = JSON.parse(line);
          if (!event.sender.isDestroyed()) event.sender.send("restore-progress", payload);
        } catch (parseError) {
          /* Progress lines are JSON. Anything else is ignored. */
        }
      }
    });
    child.stderr.on("data", (chunk) => { err += chunk.toString(); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error((err || "Restore failed").trim().slice(-500)));
    });
    child.stdin.end(request);
  });
  stopCloudAgent();
  startCloudAgent();
  return snapshot();
});
ipcMain.handle("recovery-enroll", async (_event, label) => {
  const dir = path.join(runtime.dataDir, "keys");
  try {
    return await zkCommand(["enroll-yubikey", "--dir", dir, "--label", label || "YubiKey"]);
  } catch (err) {
    return { ok: false, message: err.message || "No YubiKey responded" };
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

app.on("before-quit", (event) => {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  stopCloudAgent();
  runtime.stop().finally(() => app.quit());
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
