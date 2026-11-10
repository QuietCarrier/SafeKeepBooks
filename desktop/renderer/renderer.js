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
const recoveryBanner = document.getElementById("recovery-banner");
const recoveryBannerText = document.getElementById("recovery-banner-text");
const recoveryDialog = document.getElementById("recovery-dialog");
const recoveryTitle = document.getElementById("recovery-title");
const recoveryWarning = document.getElementById("recovery-warning");
const recoveryWords = document.getElementById("recovery-words");
const recoveryQuiz = document.getElementById("recovery-quiz");
const recoveryResult = document.getElementById("recovery-result");
const recoveryError = document.getElementById("recovery-error");
const recoveryWrote = document.getElementById("recovery-wrote");
const recoveryNext = document.getElementById("recovery-next");

let loadedUrl = "";
let lastPhase = "";
let recoveryOffered = false;
let recoveryStep = "phrase";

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
  const recovery = snap.recovery || {};
  const unconfirmed = !recovery.confirmed;
  recoveryBanner.hidden = !unconfirmed;
  recoveryBannerText.textContent = recovery.warning || "If you lose the phrase and every YubiKey, nobody can restore your data.";
  if (unconfirmed && !recoveryOffered && recoveryDialog.hidden) {
    recoveryOffered = true;
    openRecovery();
  }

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

function recoveryFail(message) {
  recoveryError.hidden = !message;
  recoveryError.textContent = message || "";
}

async function openRecovery() {
  recoveryFail("");
  recoveryDialog.hidden = false;
  recoveryResult.hidden = true;
  try {
    const started = await window.logicethos.recoveryStart();
    recoveryStep = "phrase";
    recoveryTitle.textContent = "Write down this phrase";
    recoveryWarning.textContent = started.warning;
    recoveryWords.hidden = false;
    recoveryWords.replaceChildren();
    started.words.forEach((word) => {
      const item = document.createElement("li");
      item.textContent = word;
      recoveryWords.appendChild(item);
    });
    recoveryQuiz.hidden = true;
    recoveryWrote.hidden = false;
    recoveryNext.hidden = false;
    recoveryNext.textContent = "I wrote it down";
    document.getElementById("recovery-ack").checked = false;
  } catch (err) {
    recoveryFail(err.message || "Could not start the recovery phrase");
  }
}

document.getElementById("recovery-open").addEventListener("click", () => {
  recoveryOffered = true;
  openRecovery();
});
document.getElementById("recovery-close").addEventListener("click", () => {
  recoveryDialog.hidden = true;
});
document.getElementById("recovery-card").addEventListener("submit", async (event) => {
  event.preventDefault();
  recoveryFail("");
  if (recoveryStep === "phrase") {
    if (!document.getElementById("recovery-ack").checked) {
      recoveryFail("Tick the box after the phrase is written down. It will not be shown again once you confirm the words.");
      return;
    }
    const quiz = await window.logicethos.recoveryQuiz();
    recoveryStep = "quiz";
    recoveryTitle.textContent = "Confirm three words";
    recoveryWords.hidden = true;
    recoveryWrote.hidden = true;
    recoveryQuiz.hidden = false;
    recoveryQuiz.replaceChildren();
    quiz.questions.forEach((question) => {
      const label = document.createElement("label");
      label.textContent = `Word ${question.position} `;
      const input = document.createElement("input");
      input.autocomplete = "off";
      input.spellcheck = false;
      input.dataset.index = String(question.index);
      input.required = true;
      label.appendChild(input);
      recoveryQuiz.appendChild(label);
    });
    recoveryNext.textContent = "Confirm recovery phrase";
    return;
  }
  const answers = {};
  recoveryQuiz.querySelectorAll("input").forEach((input) => {
    answers[input.dataset.index] = input.value;
  });
  recoveryNext.disabled = true;
  try {
    await window.logicethos.recoveryConfirm(answers);
    recoveryStep = "done";
    recoveryTitle.textContent = "Recovery phrase confirmed";
    recoveryWords.hidden = true;
    recoveryWrote.hidden = true;
    recoveryQuiz.hidden = true;
    recoveryNext.hidden = true;
    recoveryResult.hidden = false;
    recoveryResult.textContent = "The phrase is confirmed and has been removed from this computer. Either that phrase or any enrolled YubiKey can restore a new computer. If you lose both, nobody can.";
    recoveryBanner.hidden = true;
  } catch (err) {
    recoveryFail(err.message || "Those words did not match");
  } finally {
    recoveryNext.disabled = false;
  }
});
document.getElementById("recovery-enroll").addEventListener("click", async () => {
  recoveryFail("");
  const result = await window.logicethos.recoveryEnroll("Desk key");
  recoveryResult.hidden = false;
  recoveryResult.textContent = (result && result.message) || (result && result.label)
    ? `Enrolled ${result.label}.`
    : "No YubiKey responded. Plug one in and try again. The recovery phrase still works without a key.";
  if (result && result.message) recoveryResult.textContent = result.message;
});

async function tick() {
  try {
    apply(await window.logicethos.getSnapshot());
  } catch (err) {
    /* The main process is still starting. */
  }
}
tick();
setInterval(tick, 1000);
