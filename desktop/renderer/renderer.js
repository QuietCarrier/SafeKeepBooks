"use strict";

const statusBar = document.getElementById("status-bar");
const statusDot = document.getElementById("status-dot");
const statusBackup = document.getElementById("status-backup");
const statusCloud = document.getElementById("status-cloud");
const statusLock = document.getElementById("status-lock");
const backupDialog = document.getElementById("backup-dialog");
const backupDialogPanel = document.getElementById("backup-dialog-panel");
const dialogBackup = document.getElementById("dialog-backup");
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
desk.addEventListener("did-fail-load", (event) => {
  if (event.errorCode === -3) event.preventDefault();
});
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

function cloudWords(cloud) {
  const connection = cloud && cloud.connection;
  if (!cloud || connection === "not-paired" || (cloud.paired === false && !connection)) return "Not set up";
  if (connection === "connecting" || connection === "syncing") return "Syncing";
  if (connection === "offline" || connection === "suspended" || connection === "error") return "Offline";
  if (!cloud.paired && connection !== "connected" && connection !== "idle" && connection !== "replicating") return "Not set up";
  return "Synced";
}

function dotKind(backup, cloud) {
  if (!backup || backup.lastError || !backup.lastBackupAt) return "red";
  if (backup.running || backup.health === "amber" || backup.health === "red") return "amber";
  if (cloudWords(cloud) === "Offline") return "amber";
  return "green";
}

function lockWords(recovery) {
  if (!recovery || !recovery.confirmed) return "No key";
  if (recovery.yubikeyCount > 0) return "Key + YubiKey";
  return "Key set";
}

function compactAge(iso) {
  if (!iso) return "never";
  const seconds = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (Number.isNaN(seconds)) return "unknown";
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes === 1 ? "1 min ago" : `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return hours === 1 ? "1 h ago" : `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return days === 1 ? "1 d ago" : `${days} d ago`;
  return "earlier";
}

function apply(snap) {
  window.applySnapshot = apply;
  lastSnap = snap;
  const product = snap.productName || "MySecureERP";
  document.title = product;
  const kicker = document.getElementById("progress-kicker");
  if (kicker) kicker.textContent = product;
  const backupEyebrow = document.querySelector("#backup-dialog .eyebrow");
  if (backupEyebrow) backupEyebrow.textContent = product;
  const backup = snap.backup || {};
  const cloud = snap.cloud || {};
  const recovery = snap.recovery || {};
  const age = compactAge(backup.lastBackupAt);
  const cloudLabel = cloudWords(cloud);
  const lock = lockWords(recovery);
  statusBackup.textContent = backup.running ? "Last backup: in progress" : `Last backup: ${age}`;
  statusCloud.textContent = `Cloud: ${cloudLabel}`;
  statusLock.textContent = lock;
  statusDot.className = "status-dot dot-" + dotKind(backup, cloud);
  const exact = backup.lastBackupAbsolute && backup.lastBackupAbsolute !== "—"
    ? `${backup.lastBackupAbsolute}. ${backup.message || ""}`
    : (backup.message || "No backup yet");
  statusBar.title = `${exact} Cloud ${cloudLabel}. ${lock}.`;
  const canBackup = snap.phase === "running" && backup.available && !backup.running;
  dialogBackup.disabled = !canBackup;
  dialogBackup.textContent = backup.running ? "Backing up…" : "Back up now";
  document.getElementById("backup-summary").textContent = backup.message || "";
  document.getElementById("backup-detail").textContent = exact;
  document.getElementById("backup-folder").textContent = snap.backupLocation || "—";
  document.getElementById("cloud-detail").textContent = cloud.message || cloudLabel;
  document.getElementById("dialog-sync").disabled = cloudLabel === "Not set up" || cloudLabel === "Syncing";
  const recoveryWarningText = recovery.confirmed
    ? (recovery.yubikeyCount ? `Recovery phrase confirmed. ${recovery.yubikeyCount} YubiKey${recovery.yubikeyCount === 1 ? "" : "s"} enrolled.` : "Recovery phrase confirmed on this computer.")
    : "No recovery phrase has been confirmed yet.";
  document.getElementById("recovery-detail").textContent = recoveryWarningText;
  const history = document.getElementById("backup-history");
  history.replaceChildren();
  const rows = snap.backupHistory || [];
  if (!rows.length) {
    const empty = document.createElement("li");
    empty.textContent = "No backups yet.";
    history.appendChild(empty);
  } else {
    rows.forEach((row) => {
      const item = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = row.relative || row.name;
      name.title = row.absolute || row.name;
      const result = document.createElement("span");
      result.className = "when";
      result.textContent = row.result || "Saved";
      item.append(name, result);
      history.appendChild(item);
    });
  }
  const unconfirmed = !recovery.confirmed;
  if (!(snap.setup && snap.setup.active) && snap.siteReady && unconfirmed && !recoveryOffered && recoveryDialog.hidden) {
    recoveryOffered = true;
    openRecovery();
  }

  if (snap.setup && window.mysecureerpSetup) window.mysecureerpSetup.render(snap.setup);
  if (snap.setup && snap.setup.active) {
    let current = "";
    try { current = typeof desk.getURL === "function" ? desk.getURL() : ""; } catch (err) { current = ""; }
    if (current && current !== "about:blank") {
      loadedUrl = "";
      desk.src = "about:blank";
    }
    return;
  }

  const wizard = document.getElementById("wizard");
  if (snap.phase === "wizard" && window.safekeepbooksWizard) {
    lastWizard = snap.wizard || lastWizard;
    if (lastWizard) lastWizard.productName = product;
    wizard.hidden = false;
    window.safekeepbooksWizard.renderWizard(wizard, lastWizard, wizardHandlers);
    show(welcome, false);
    show(setup, false);
    show(restoreCard, false);
    show(restoredCard, false);
    show(errorCard, false);
    show(progress, false);
    document.body.classList.remove("mode-running");
    return;
  }
  wizard.hidden = true;

  const showError = snap.phase === "error";
  const choosing = !showError && snap.phase === "needs-setup";
  if (snap.restored && firstRun === "welcome") firstRun = "done";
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

  const setupBusy = snap.setup && snap.setup.active;
  if (!setupBusy && snap.phase === "running" && snap.webUrl && loadedUrl !== snap.webUrl + "/login") {
    loadedUrl = snap.webUrl + "/login";
    desk.src = loadedUrl;
  }
  if (snap.phase !== "running" || setupBusy) loadedUrl = snap.phase === lastPhase && !setupBusy ? loadedUrl : "";
  lastPhase = snap.phase;
}

let dialogReturn = null;

function openBackupDialog() {
  dialogReturn = document.activeElement;
  backupDialog.hidden = false;
  statusBar.setAttribute("aria-expanded", "true");
  backupDialogPanel.focus();
}

function closeBackupDialog() {
  if (backupDialog.hidden) return;
  backupDialog.hidden = true;
  statusBar.setAttribute("aria-expanded", "false");
  const back = dialogReturn && dialogReturn.focus ? dialogReturn : statusBar;
  dialogReturn = null;
  back.focus();
}

statusBar.addEventListener("click", () => openBackupDialog());
document.getElementById("backup-close").addEventListener("click", () => closeBackupDialog());
document.addEventListener("keydown", (event) => {
  if (backupDialog.hidden) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeBackupDialog();
    return;
  }
  if (event.key !== "Tab") return;
  const items = [...backupDialog.querySelectorAll("button, input, textarea, select, a[href]")].filter((el) => !el.hidden && !el.disabled && el.offsetParent !== null);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
});

dialogBackup.addEventListener("click", async () => {
  dialogBackup.disabled = true;
  dialogBackup.textContent = "Backing up…";
  try {
    apply(await window.logicethos.backupNow());
  } catch (err) {
    document.getElementById("backup-summary").textContent = err.message || "Backup failed";
    dialogBackup.disabled = false;
    dialogBackup.textContent = "Back up now";
  }
});
document.getElementById("dialog-sync").addEventListener("click", async () => {
  const note = document.getElementById("sync-note");
  note.hidden = true;
  try {
    apply(await window.logicethos.syncNow());
  } catch (err) {
    note.hidden = false;
    note.textContent = err.message || "Cloud sync is not set up.";
  }
});
document.getElementById("backup-choose-folder").addEventListener("click", async () => {
  apply(await window.logicethos.chooseBackupFolder());
});
document.getElementById("backup-open-folder").addEventListener("click", () => window.logicethos.openBackupFolder());
document.getElementById("dialog-restore").addEventListener("click", () => {
  closeBackupDialog();
  firstRun = "restore";
  showRestoreStep("signin");
  document.body.classList.add("restore-overlay");
  applyLast();
});
document.getElementById("dialog-phrase").addEventListener("click", () => {
  closeBackupDialog();
  openRecovery();
});
document.getElementById("dialog-yubikey").addEventListener("click", async () => {
  const note = document.getElementById("yubikey-note");
  const result = await window.logicethos.probeYubikey();
  note.hidden = false;
  note.textContent = (result && result.message) || "No YubiKey responded. Plug in a FIDO2 key and try again. The recovery phrase still works.";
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
    formError.textContent = err.message || "Could not create the ERPNext administrator";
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
    document.body.classList.remove("restore-overlay");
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
    /* The phrase confirmation is reflected by the lock token on the status line. */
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

let wizardEpoch = 0;
let lastWizard = { stage: "welcome", log: [], logOpen: false };

function showWizard(model) {
  lastWizard = model || lastWizard;
  if (lastSnap && lastSnap.productName) lastWizard.productName = lastSnap.productName;
  const wizard = document.getElementById("wizard");
  wizard.hidden = false;
  window.safekeepbooksWizard.renderWizard(wizard, lastWizard, wizardHandlers);
}

function wizardFailure(err) {
  const message = (err && err.message) || String(err || "That step failed");
  showWizard({ ...lastWizard, error: message });
}

const wizardHandlers = {
  stage(next, dataDir) {
    const my = ++wizardEpoch;
    showWizard({
      ...lastWizard,
      stage: next,
      error: "",
      logOpen: ["download", "verify", "install"].includes(next) ? true : lastWizard.logOpen,
    });
    window.logicethos.wizardStage(next, dataDir).then((snap) => {
      if (my !== wizardEpoch) return;
      apply(snap);
    }).catch((err) => {
      if (my !== wizardEpoch) return;
      wizardFailure(err);
    });
  },
  mode(value) {
    const my = ++wizardEpoch;
    window.logicethos.wizardMode(value).then((snap) => {
      if (my !== wizardEpoch) return;
      apply(snap);
    }).catch(wizardFailure);
  },
  toggleLog(open) {
    const my = ++wizardEpoch;
    showWizard({ ...lastWizard, logOpen: open });
    window.logicethos.wizardLogOpen(open).then((snap) => {
      if (my !== wizardEpoch) return;
      apply(snap);
    }).catch(wizardFailure);
  },
  copyLog() {
    window.logicethos.copyInstallerLog().then(apply).catch(wizardFailure);
  },
  openLogFolder() {
    window.logicethos.openInstallerLog().catch(wizardFailure);
  },
  admin(form) {
    const my = ++wizardEpoch;
    showWizard({ ...lastWizard, error: "", logOpen: true });
    window.logicethos.submitSetup({ ...form, confirm: form.password }).then((snap) => {
      if (my !== wizardEpoch) return;
      apply(snap);
    }).catch((err) => {
      if (my !== wizardEpoch) return;
      wizardFailure(err);
    });
  },
  recovery(kind) {
    if (kind === "phrase") openRecovery();
    else if (kind === "yubikey") window.logicethos.probeYubikey().catch(wizardFailure);
    else if (kind === "cloud") {
      firstRun = "restore";
      document.body.classList.add("restore-overlay");
    }
  },
};

async function tick() {
  const my = wizardEpoch;
  try {
    if (!window.logicethos) return;
    const snap = await window.logicethos.getSnapshot();
    if (my !== wizardEpoch) return;
    apply(snap);
  } catch (err) {
    if (my !== wizardEpoch) return;
    if (lastWizard && document.getElementById("wizard") && !document.getElementById("wizard").hidden) {
      wizardFailure(err);
    }
  }
}

window.addEventListener("error", (event) => {
  wizardFailure(event.error || event.message);
});
window.addEventListener("unhandledrejection", (event) => {
  wizardFailure(event.reason);
});
if (window.safekeepbooksWizard && window.safekeepbooksWizard.mountWizardShot()) {
  /* A static screen for the setup-wizard screenshots. */
} else {
  tick();
  setInterval(tick, 1000);
}
