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
  setupBack: () => ipcRenderer.invoke("setup-back"),
  setupPhrase: (body) => ipcRenderer.invoke("setup-phrase", body),
  setupOpen: () => ipcRenderer.invoke("setup-open"),
  setupProtected: () => ipcRenderer.invoke("setup-protected"),
  setupUnprotected: () => ipcRenderer.invoke("setup-unprotected"),
  securityProbe: () => ipcRenderer.invoke("security-probe"),
  securitySlots: () => ipcRenderer.invoke("security-slots"),
  securityPassphrase: (password) => ipcRenderer.invoke("security-passphrase", password),
  securityPhrasePending: () => ipcRenderer.invoke("security-phrase-pending"),
  securityPhraseStart: () => ipcRenderer.invoke("security-phrase-start"),
  securityPhraseConfirm: (answers) => ipcRenderer.invoke("security-phrase-confirm", answers),
  securityFido: (label, pin, password) => ipcRenderer.invoke("security-fido", { label, pin, password }),
  securityFidoPending: () => ipcRenderer.invoke("security-fido-pending"),
  securityFidoHold: (label, pin) => ipcRenderer.invoke("security-fido-hold", { label, pin }),
  securitySoftHold: (label) => ipcRenderer.invoke("security-fido-hold-soft", { label }),
  securityState: () => ipcRenderer.invoke("security-state"),
  securityUpgradeBegin: (body) => ipcRenderer.invoke("security-upgrade-begin", body),
  securityUpgradeFinish: (answers) => ipcRenderer.invoke("security-upgrade-finish", answers),
  securityUpgradeCancel: () => ipcRenderer.invoke("security-upgrade-cancel"),
  securityFidoCommit: (password) => ipcRenderer.invoke("security-fido-commit", { password }),
  securitySoftKey: (label, password) => ipcRenderer.invoke("security-soft-key", { label, password }),
  securityRemove: (body) => ipcRenderer.invoke("security-remove", body),
  securitySeal: (folder) => ipcRenderer.invoke("security-seal", folder),
  uninstallInfo: () => ipcRenderer.invoke("uninstall-info"),
  uninstallRun: (body) => ipcRenderer.invoke("uninstall-run", body),
  onOpenUninstall: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("open-uninstall", listener);
    return () => ipcRenderer.removeListener("open-uninstall", listener);
  },
  onOpenSecurity: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("open-security", listener);
    return () => ipcRenderer.removeListener("open-security", listener);
  },
  onOpenBackup: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("open-backup", listener);
    return () => ipcRenderer.removeListener("open-backup", listener);
  },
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
