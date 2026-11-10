"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("logicethos", {
  getSnapshot: () => ipcRenderer.invoke("snapshot"),
  backupNow: () => ipcRenderer.invoke("backup"),
  syncNow: () => ipcRenderer.invoke("sync-now"),
  chooseBackupFolder: () => ipcRenderer.invoke("choose-backup-folder"),
  openBackupFolder: () => ipcRenderer.invoke("open-backup-folder"),
  submitSetup: (form) => ipcRenderer.invoke("setup", form),
  wizardStage: (next, dataDir) => ipcRenderer.invoke("wizard-stage", next, dataDir),
  wizardMode: (mode) => ipcRenderer.invoke("wizard-mode", mode),
  wizardLogOpen: (open) => ipcRenderer.invoke("wizard-log-open", open),
  setupContinue: (body) => ipcRenderer.invoke("setup-continue", body),
  setupLogin: (body) => ipcRenderer.invoke("setup-login", body),
  setupPhrase: (body) => ipcRenderer.invoke("setup-phrase", body),
  setupOpen: () => ipcRenderer.invoke("setup-open"),
  copyInstallerLog: () => ipcRenderer.invoke("copy-installer-log"),
  openInstallerLog: () => ipcRenderer.invoke("open-installer-log"),
  retry: () => ipcRenderer.invoke("retry"),
  openLogs: () => ipcRenderer.invoke("open-logs"),
  recoveryStart: () => ipcRenderer.invoke("recovery-start"),
  recoveryQuiz: () => ipcRenderer.invoke("recovery-quiz"),
  recoveryConfirm: (answers) => ipcRenderer.invoke("recovery-confirm", answers),
  recoveryEnroll: (label) => ipcRenderer.invoke("recovery-enroll", label),
  restoreCloud: (form) => ipcRenderer.invoke("restore-cloud", form),
  probeYubikey: () => ipcRenderer.invoke("probe-yubikey"),
  onRestoreProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("restore-progress", listener);
    return () => ipcRenderer.removeListener("restore-progress", listener);
  },
});
