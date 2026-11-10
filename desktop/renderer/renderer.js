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
const welcome = document.getElementById("welcome");
const restoreCard = document.getElementById("restore");
const restoredCard = document.getElementById("restored");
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
let firstRun = "welcome";

function show(el, on) {
  el.hidden = !on;
}

function apply(snap) {
  lastSnap = snap;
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
  recoveryBanner.hidden = !unconfirmed || !snap.siteReady;
  recoveryBannerText.textContent = recovery.warning || "If you lose the phrase and every YubiKey, nobody can restore your data.";
  if (snap.siteReady && unconfirmed && !recoveryOffered && recoveryDialog.hidden) {
    recoveryOffered = true;
    openRecovery();
  }

  const choosing = snap.phase === "needs-setup" || (snap.phase === "error" && !snap.siteReady);
  if (snap.restored && firstRun === "welcome") firstRun = "done";
  const showError = snap.phase === "error" && snap.siteReady;
  const showProgress = !choosing && !showError && snap.phase !== "running";
  show(welcome, choosing && firstRun === "welcome");
  show(setup, choosing && firstRun === "create");
  show(restoreCard, choosing && (firstRun === "restore" || firstRun === "unlock" || firstRun === "progress"));
  show(restoredCard, choosing && firstRun === "done");
  show(errorCard, showError);
  show(progress, showProgress);
  document.body.classList.toggle("mode-running", snap.phase === "running");

  if (choosing && firstRun === "create" && snap.phase === "error" && snap.backendMessage) {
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

document.getElementById("choose-new").addEventListener("click", () => {
  firstRun = "create";
  applyLast();
});
document.getElementById("setup-back").addEventListener("click", () => {
  firstRun = "welcome";
  applyLast();
});
document.getElementById("choose-restore").addEventListener("click", () => {
  firstRun = "restore";
  showRestoreStep("signin");
  applyLast();
});
document.getElementById("restore-back").addEventListener("click", () => {
  if (firstRun === "unlock") {
    firstRun = "restore";
    showRestoreStep("signin");
  } else if (firstRun !== "progress") {
    firstRun = "welcome";
  }
  applyLast();
});

function showRestoreStep(step) {
  document.getElementById("restore-signin").hidden = step !== "signin";
  document.getElementById("restore-unlock").hidden = step !== "unlock";
  document.getElementById("restore-yubikey").hidden = step !== "unlock";
  document.getElementById("restore-steps").hidden = step !== "progress";
  document.getElementById("restore-title").textContent = step === "unlock"
    ? "Unlock your books"
    : step === "progress" ? "Restoring this computer" : "Sign in";
  document.getElementById("restore-lead").textContent = step === "unlock"
    ? "The recovery phrase or a YubiKey decrypts the download on this computer. The hub never receives it."
    : "This password only lets the hub know which account to send. It does not decrypt your books.";
  document.getElementById("restore-next").textContent = step === "unlock" ? "Restore this computer" : "Continue";
  document.getElementById("restore-next").hidden = step === "progress";
  document.getElementById("restore-back").hidden = step === "progress";
}

function renderRestore(payload) {
  const list = document.getElementById("restore-steps");
  list.replaceChildren();
  for (const step of payload.steps || []) {
    const item = document.createElement("li");
    item.className = "is-" + (step.state || "waiting");
    const mark = document.createElement("span");
    mark.className = "mark";
    mark.textContent = step.state === "done" ? "✓" : step.state === "error" ? "!" : step.state === "active" ? "…" : "·";
    const copy = document.createElement("div");
    copy.textContent = step.label;
    if (step.detail) {
      const detail = document.createElement("span");
      detail.className = "detail";
      detail.textContent = step.detail;
      copy.appendChild(detail);
    }
    item.append(mark, copy);
    list.appendChild(item);
  }
  if (payload.error) {
    const error = document.getElementById("restore-error");
    error.hidden = false;
    error.textContent = payload.error;
  }
}

window.logicethos.onRestoreProgress((payload) => {
  firstRun = payload.done ? "done" : "progress";
  if (!payload.done) showRestoreStep("progress");
  renderRestore(payload);
  if (payload.done && payload.result) {
    const names = (payload.result.revoked || []).length;
    document.getElementById("restored-body").textContent = names
      ? `The books were decrypted on this computer. ${names === 1 ? "The other computer was signed out" : names + " other computers were signed out"}. This computer will keep uploading ciphertext.`
      : "The books were decrypted on this computer. This computer will keep uploading ciphertext, and the hub still cannot read it.";
  }
  applyLast();
});

document.getElementById("restore").addEventListener("submit", async (event) => {
  event.preventDefault();
  const error = document.getElementById("restore-error");
  error.hidden = true;
  if (firstRun === "restore") {
    firstRun = "unlock";
    showRestoreStep("unlock");
    applyLast();
    return;
  }
  if (firstRun !== "unlock") return;
  const hostField = document.getElementById("restore-host").value.trim();
  let host = hostField;
  let port = 2222;
  if (host.includes(":")) {
    const split = host.split(":");
    host = split[0];
    port = Number(split[1]) || 2222;
  }
  const phrase = document.getElementById("restore-phrase").value.trim();
  if (phrase.split(/\s+/).length < 12) {
    error.hidden = false;
    error.textContent = "Enter the 24-word recovery phrase. The account password is not enough to decrypt the books.";
    return;
  }
  firstRun = "progress";
  showRestoreStep("progress");
  document.getElementById("restore-next").disabled = true;
  applyLast();
  try {
    await window.logicethos.restoreCloud({
      host,
      port,
      customerId: document.getElementById("restore-customer").value.trim().toLowerCase(),
      accountPassword: document.getElementById("restore-password").value,
      deviceLabel: document.getElementById("restore-device").value.trim(),
      phrase,
      revokeOthers: document.getElementById("restore-revoke").checked,
    });
    document.getElementById("restore-phrase").value = "";
    document.getElementById("restore-password").value = "";
    firstRun = "done";
    applyLast();
  } catch (err) {
    error.hidden = false;
    error.textContent = err.message || "Restore failed";
    document.getElementById("restore-next").hidden = false;
    document.getElementById("restore-next").disabled = false;
    document.getElementById("restore-next").textContent = "Try again";
    document.getElementById("restore-back").hidden = false;
  }
});
document.getElementById("restore-yubikey").addEventListener("click", async () => {
  const error = document.getElementById("restore-error");
  const result = await window.logicethos.probeYubikey();
  error.hidden = false;
  error.textContent = (result && result.message) || "No YubiKey responded. The recovery phrase still unlocks this computer.";
});

let lastSnap = null;
function applyLast() {
  if (lastSnap) apply(lastSnap);
}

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
