"use strict";

const backendDot = document.getElementById("backend-dot");
const backendLabel = document.getElementById("backend-label");
const productName = document.getElementById("product-name");
const tagline = document.getElementById("tagline");
const providerLabel = document.getElementById("provider-label");
const backupWhen = document.getElementById("backup-when");
const backupAbsolute = document.getElementById("backup-absolute");
const healthPill = document.getElementById("health-pill");
const backupButton = document.getElementById("backup-button");
const cloudWhen = document.getElementById("cloud-when");
const cloudAbsolute = document.getElementById("cloud-absolute");
const cloudPill = document.getElementById("cloud-pill");
const progress = document.getElementById("progress");
const progressTitle = document.getElementById("progress-title");
const progressBody = document.getElementById("progress-body");
const setup = document.getElementById("setup");
const formError = document.getElementById("form-error");
const errorCard = document.getElementById("error");
const errorBody = document.getElementById("error-body");
const desk = document.getElementById("desk");

let loadedUrl = "";
let lastPhase = "";

function show(el, on) {
  el.hidden = !on;
}

function apply(snap) {
  document.title = snap.productName || "Logic Ethos ERP";
  productName.textContent = snap.productName || "Logic Ethos ERP";
  tagline.textContent = snap.tagline || "";
  backendLabel.textContent = snap.backendLabel || "Starting";
  backendDot.className = "dot dot-" + (snap.phase || "starting");
  const backup = snap.backup || {};
  providerLabel.textContent = backup.providerLabel || "Backup";
  const relative = backup.lastBackupRelative || "Never";
  backupWhen.textContent = relative === "Never" ? "Last backup never" : `Last backup ${relative}`;
  backupAbsolute.textContent = backup.lastBackupAbsolute || "—";
  healthPill.textContent = backup.healthLabel || "Unknown";
  healthPill.className = "pill pill-" + (backup.running ? "amber" : (backup.health || "unknown"));
  healthPill.title = backup.message || "";
  const canBackup = snap.phase === "running" && backup.available && !backup.running;
  backupButton.disabled = !canBackup;
  backupButton.textContent = backup.running ? "Backing up…" : "Back up now";
  const cloud = snap.cloud || {};
  const cloudRelative = cloud.lastSyncRelative || "Not paired";
  cloudWhen.textContent = cloud.lastSyncAt ? `Last sync ${cloudRelative}` : cloudRelative;
  if (cloud.lagSeconds != null && (cloud.connection === "connected" || cloud.connection === "replicating")) {
    cloudAbsolute.textContent = `Lag ${cloud.lagSeconds}s · ${cloud.lastSyncAbsolute || "—"}`;
  } else {
    cloudAbsolute.textContent = cloud.message || cloud.lastSyncAbsolute || "—";
  }
  cloudPill.textContent = cloud.healthLabel || "Not paired";
  cloudPill.className = "pill pill-" + (cloud.health || "unknown");
  cloudPill.title = cloud.message || "";

  const showForm = snap.phase === "needs-setup" || (snap.phase === "error" && !snap.siteReady);
  const showError = snap.phase === "error" && snap.siteReady;
  const showProgress = !showForm && !showError && snap.phase !== "running";
  show(setup, showForm);
  show(errorCard, showError);
  show(progress, showProgress);
  document.body.classList.toggle("mode-running", snap.phase === "running");

  if (showForm && snap.phase === "error" && snap.backendMessage) {
    formError.hidden = false;
    formError.textContent = snap.backendMessage;
  } else if (snap.phase !== "error") {
    formError.hidden = true;
  }
  if (showError) errorBody.textContent = snap.backendMessage || "See the logs in the data folder.";
  if (showProgress) {
    const titles = {
      starting: "Starting the database",
      "creating-site": "Setting up your database",
      migrating: "Updating your company data",
      stopping: "Closing MariaDB",
    };
    progressTitle.textContent = titles[snap.phase] || "Working";
    progressBody.textContent = snap.backendMessage || "";
  }

  if (snap.phase === "running" && snap.webUrl && loadedUrl !== snap.webUrl + "/login") {
    loadedUrl = snap.webUrl + "/login";
    desk.src = loadedUrl;
  }
  if (snap.phase !== "running") loadedUrl = snap.phase === lastPhase ? loadedUrl : "";
  lastPhase = snap.phase;
}

backupButton.addEventListener("click", async () => {
  backupButton.disabled = true;
  backupButton.textContent = "Backing up…";
  try {
    apply(await window.logicethos.backupNow());
  } catch (err) {
    formError.hidden = false;
    formError.textContent = err.message || "Backup failed";
  }
});

setup.addEventListener("submit", async (event) => {
  event.preventDefault();
  formError.hidden = true;
  const button = document.getElementById("create");
  button.disabled = true;
  try {
    apply(await window.logicethos.submitSetup({
      fullName: document.getElementById("full-name").value,
      email: document.getElementById("email").value,
      password: document.getElementById("password").value,
      confirm: document.getElementById("confirm").value,
    }));
  } catch (err) {
    formError.hidden = false;
    formError.textContent = err.message || "Could not create the administrator";
    button.disabled = false;
  }
});

document.getElementById("retry").addEventListener("click", async () => {
  apply(await window.logicethos.retry());
});
document.getElementById("logs").addEventListener("click", () => window.logicethos.openLogs());

async function tick() {
  try {
    apply(await window.logicethos.getSnapshot());
  } catch (err) {
    /* The main process is still starting. */
  }
}
tick();
setInterval(tick, 1000);
