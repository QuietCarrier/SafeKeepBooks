"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("logicethos", {
  getSnapshot: () => ipcRenderer.invoke("snapshot"),
  backupNow: () => ipcRenderer.invoke("backup"),
  submitSetup: (form) => ipcRenderer.invoke("setup", form),
  retry: () => ipcRenderer.invoke("retry"),
  openLogs: () => ipcRenderer.invoke("open-logs"),
  recoveryStart: () => ipcRenderer.invoke("recovery-start"),
  recoveryQuiz: () => ipcRenderer.invoke("recovery-quiz"),
  recoveryConfirm: (answers) => ipcRenderer.invoke("recovery-confirm", answers),
  recoveryEnroll: (label) => ipcRenderer.invoke("recovery-enroll", label),
});
