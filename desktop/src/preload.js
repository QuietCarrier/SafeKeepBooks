"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("logicethos", {
  getSnapshot: () => ipcRenderer.invoke("snapshot"),
  backupNow: () => ipcRenderer.invoke("backup"),
  submitSetup: (form) => ipcRenderer.invoke("setup", form),
  retry: () => ipcRenderer.invoke("retry"),
  openLogs: () => ipcRenderer.invoke("open-logs"),
});
