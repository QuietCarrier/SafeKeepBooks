"use strict";

let rendered = 0;
let quizKey = "";
let followLog = true;
let stickingLog = false;

function logNearBottom(pre) {
  return pre.scrollHeight - pre.clientHeight - pre.scrollTop <= 48;
}

function stickLogToBottom() {
  const pre = document.getElementById("setup-log");
  if (!pre || !followLog) return;
  stickingLog = true;
  pre.scrollTop = pre.scrollHeight;
  requestAnimationFrame(() => {
    const node = document.getElementById("setup-log");
    if (node && followLog) node.scrollTop = node.scrollHeight;
    stickingLog = false;
  });
}

function appendLines(lines) {
  const pre = document.getElementById("setup-log");
  if (!pre || !lines) return;
  if (lines.length < rendered) {
    pre.textContent = "";
    rendered = 0;
  }
  const fresh = lines.slice(rendered);
  if (!fresh.length) return;
  pre.append(document.createTextNode((rendered ? "\n" : "") + fresh.join("\n")));
  rendered = lines.length;
  if (followLog) stickLogToBottom();
}

function showScreen(name) {
  ["welcome", "progress", "protect", "login", "recovery", "done"].forEach((id) => {
    const node = document.getElementById(`setup-${id}`);
    if (node) node.hidden = id !== name;
  });
}

function paintSteps(step, screen) {
  const order = ["download", "verify", "install", "setup"];
  let current = order.indexOf(step);
  if (screen === "recovery" || screen === "done") current = order.length;
  document.querySelectorAll("#setup-steps li").forEach((item) => {
    const index = order.indexOf(item.dataset.step);
    item.classList.toggle("is-done", index < current);
    item.classList.toggle("is-active", index === current);
  });
}

function strengthHint(password) {
  if (!password) return "Use at least 8 characters.";
  if (password.length < 8) return "Too short. Use at least 8 characters.";
  let kinds = 0;
  if (/[a-z]/.test(password)) kinds += 1;
  if (/[A-Z]/.test(password)) kinds += 1;
  if (/[0-9]/.test(password)) kinds += 1;
  if (/[^A-Za-z0-9]/.test(password)) kinds += 1;
  if (password.length >= 12 && kinds >= 3) return "Strong password.";
  if (kinds >= 2) return "Good. A longer password is harder to guess.";
  return "Add a number or a capital letter.";
}

function showError(id, text) {
  const node = document.getElementById(id);
  if (!node) return;
  node.hidden = !text;
  node.textContent = text || "";
}

function showQuiz(quiz) {
  const host = document.getElementById("setup-quiz");
  const key = JSON.stringify(quiz || []);
  if (key === quizKey) return;
  quizKey = key;
  host.replaceChildren();
  (quiz || []).forEach((item) => {
    const label = document.createElement("label");
    label.append(document.createTextNode(`Word ${item.position}`));
    const input = document.createElement("input");
    input.autocomplete = "off";
    input.spellcheck = false;
    input.dataset.index = String(item.index);
    input.required = true;
    label.append(input);
    host.append(label);
  });
}

function renderSetup(model) {
  const screen = document.getElementById("setup-screen");
  if (!screen || !model) return;
  const active = Boolean(model.active);
  screen.hidden = !active;
  document.body.classList.toggle("setup-open", active);
  const stage = document.getElementById("stage");
  const wizard = document.getElementById("wizard");
  if (stage) stage.hidden = active;
  if (wizard) wizard.hidden = true;
  if (!active) return;
  const which = model.screen || "welcome";
  showScreen(which);
  const folder = document.getElementById("setup-folder-label");
  if (folder) folder.textContent = model.dataDir || "";
  const input = document.getElementById("setup-folder");
  if (input && !input.value) input.value = model.dataDir || "";
  paintSteps(model.step || "download", which);
  const status = document.getElementById("setup-status");
  if (status) status.textContent = model.status || "Preparing.";
  const total = Number(model.total) || 0;
  const received = Number(model.received) || 0;
  const pct = total ? Math.min(100, Math.round((received / total) * 100)) : (which === "welcome" ? 0 : 100);
  const bar = document.getElementById("setup-bar");
  if (bar) bar.style.width = `${which === "welcome" ? 0 : pct}%`;
  appendLines(model.lines || []);
  if (followLog) stickLogToBottom();
  const progressHeading = document.querySelector("#setup-progress h1");
  if (progressHeading) {
    progressHeading.textContent = which === "progress" && model.step === "setup"
      ? "Setting up your database"
      : "Setting up your books";
  }
  const retry = document.getElementById("setup-retry");
  if (retry) retry.hidden = !(which === "progress" && model.error);
  showError("setup-welcome-error", which === "welcome" ? model.error : "");
  showError("setup-progress-error", which === "progress" ? model.error : "");
  showError("setup-login-error", which === "login" ? model.error : "");
  showError("setup-recovery-error", which === "recovery" ? model.error : "");
  if (which === "protect") prepareProtect();
  if (which === "recovery") {
    const list = document.getElementById("setup-words");
    list.replaceChildren();
    (model.phrase || []).forEach((word) => {
      const item = document.createElement("li");
      item.textContent = word;
      list.append(item);
    });
    showQuiz(model.quiz);
  }
}

function chosenFolder() {
  const box = document.getElementById("setup-location");
  const input = document.getElementById("setup-folder");
  if (box && !box.hidden && input && input.value.trim()) return input.value.trim();
  return "";
}

document.getElementById("setup-continue").addEventListener("click", () => {
  const button = document.getElementById("setup-continue");
  button.disabled = true;
  window.logicethos.setupContinue({ dataDir: chosenFolder() }).then((snap) => {
    button.disabled = false;
    if (window.applySnapshot) window.applySnapshot(snap);
  }).catch((err) => {
    button.disabled = false;
    showError("setup-welcome-error", (err && err.message) || String(err));
  });
});

document.getElementById("setup-change").addEventListener("click", () => {
  const box = document.getElementById("setup-location");
  box.hidden = !box.hidden;
  if (!box.hidden) document.getElementById("setup-folder").focus();
});

document.getElementById("setup-retry").addEventListener("click", () => {
  document.getElementById("setup-continue").click();
});

document.getElementById("setup-copy").addEventListener("click", () => {
  window.logicethos.copyInstallerLog().then((snap) => {
    if (window.applySnapshot) window.applySnapshot(snap);
  }).catch((err) => {
    showError("setup-progress-error", (err && err.message) || String(err));
  });
});

document.getElementById("login-password").addEventListener("input", (event) => {
  document.getElementById("login-strength").textContent = strengthHint(event.target.value);
});

document.getElementById("setup-login-back").addEventListener("click", () => {
  window.logicethos.setupBack().then((snap) => {
    showProtectStep("choose");
    if (window.applySnapshot) window.applySnapshot(snap);
  }).catch((err) => {
    showError("setup-login-error", (err && err.message) || String(err));
  });
});
document.getElementById("setup-login").addEventListener("submit", (event) => {
  event.preventDefault();
  const password = document.getElementById("login-password").value;
  const confirm = document.getElementById("login-confirm").value;
  if (password !== confirm) {
    showError("setup-login-error", "Those passwords do not match.");
    return;
  }
  const button = document.getElementById("setup-login-submit");
  button.disabled = true;
  window.logicethos.setupLogin({
    fullName: document.getElementById("login-name").value,
    email: document.getElementById("login-email").value,
    password,
    confirm,
  }).then((snap) => {
    button.disabled = false;
    if (window.applySnapshot) window.applySnapshot(snap);
  }).catch((err) => {
    button.disabled = false;
    showError("setup-login-error", (err && err.message) || String(err));
  });
});

document.getElementById("setup-recovery").addEventListener("submit", (event) => {
  event.preventDefault();
  const answers = {};
  document.querySelectorAll("#setup-quiz input").forEach((input) => {
    answers[input.dataset.index] = input.value.trim();
  });
  const button = document.getElementById("setup-recovery-submit");
  button.disabled = true;
  window.logicethos.setupPhrase({ answers }).then((snap) => {
    button.disabled = false;
    if (window.applySnapshot) window.applySnapshot(snap);
  }).catch((err) => {
    button.disabled = false;
    showError("setup-recovery-error", (err && err.message) || String(err));
  });
});

document.getElementById("setup-open").addEventListener("click", () => {
  window.logicethos.setupOpen().then((snap) => {
    if (window.applySnapshot) window.applySnapshot(snap);
  });
});

let protectReady = false;
let protectStep = "choose";
let phrasePayload = null;
let passwordOptional = false;

const PROTECT_COPY = {
  choose: ["Encryption", "This is separate from the ERPNext login. Pick one."],
  password: ["Password", "This passphrase unlocks the books. It is not the ERPNext login, and it is not your computer's password."],
  key: ["Security key", "Insert the security key and touch it when it blinks."],
  words: ["Recovery seed phrase", "Write these 24 words on paper. This step is required. MySecureERP cannot reset the phrase. It can be replaced later, and it cannot be removed."],
  quiz: ["Check the phrase", "Type the three words that are asked for. They must match the phrase you wrote down."],
};

function showProtectStep(step) {
  protectStep = step;
  document.getElementById("protect-choose").hidden = step !== "choose";
  document.getElementById("protect-password-page").hidden = step !== "password";
  document.getElementById("protect-key-page").hidden = step !== "key";
  document.getElementById("protect-words-page").hidden = step !== "words";
  document.getElementById("protect-quiz-page").hidden = step !== "quiz";
  const optional = step === "password" && passwordOptional;
  const copy = PROTECT_COPY[step] || PROTECT_COPY.choose;
  document.getElementById("protect-title").textContent = optional ? "Add a password (optional)" : copy[0];
  document.getElementById("protect-lead").textContent = optional
    ? "The security key is enrolled. You can add a password as well. If you do, both the key and the password are required. Either one alone does nothing."
    : copy[1];
  document.getElementById("protect-next").textContent = step === "words" ? "I've written them down" : "Next";
  document.getElementById("protect-back").hidden = step === "choose";
  document.getElementById("protect-skip").hidden = !optional;
  const hint = document.getElementById("protect-strength");
  if (step === "password") hint.textContent = optional
    ? "Leave this blank to continue with the key alone, or use at least 8 characters. This is not your computer's password."
    : "Use at least 8 characters. This is not your computer's password.";
  document.getElementById("setup-protect-error").hidden = true;
}

function fillWords(words) {
  const list = document.getElementById("protect-words");
  list.replaceChildren();
  (words || []).forEach((word) => {
    const item = document.createElement("li");
    item.textContent = word;
    list.append(item);
  });
}

function fillQuiz(questions, hostId) {
  const quiz = document.getElementById(hostId);
  quiz.replaceChildren();
  (questions || []).forEach((item) => {
    const label = document.createElement("label");
    label.append(document.createTextNode(`Word ${item.position}`));
    const input = document.createElement("input");
    input.dataset.index = String(item.index);
    input.autocomplete = "off";
    input.spellcheck = false;
    label.append(input);
    quiz.append(label);
  });
}

function showWords(payload) {
  phrasePayload = payload;
  fillWords(payload.words);
  showProtectStep("words");
}

function prepareProtect() {
  if (protectReady) return;
  protectReady = true;
  document.getElementById("protect-pass").addEventListener("input", (event) => {
    document.getElementById("protect-strength").textContent = strengthHint(event.target.value);
  });
  window.logicethos.securityPhrasePending().then((pending) => {
    if (pending && pending.pending && pending.words && protectStep === "choose") {
      showWords(pending);
      return null;
    }
    return window.logicethos.securityFidoPending();
  }).then((held) => {
    if (held && held.pending && protectStep === "choose") {
      passwordOptional = true;
      showProtectStep("password");
    }
  }).catch((err) => {
    const error = document.getElementById("setup-protect-error");
    error.hidden = false;
    error.textContent = err.message || String(err);
  });
  window.logicethos.securityProbe().then((probe) => {
    const note = document.getElementById("protect-key-note");
    if (!note || !probe || !probe.accessDenied) return;
    note.textContent = probe.message;
  }).catch(() => {});
}

function readPair(firstId, secondId) {
  const password = document.getElementById(firstId).value;
  const again = document.getElementById(secondId).value;
  if (password.length < 8) return { error: "Use at least 8 characters. This is not your computer's password." };
  if (password !== again) return { error: "Those passwords do not match." };
  return { password };
}

async function protectContinue() {
  const error = document.getElementById("setup-protect-error");
  error.hidden = true;
  if (protectStep === "choose") {
    if (document.getElementById("encrypt-none").checked) {
      const snap = await window.logicethos.setupUnprotected();
      if (window.applySnapshot) window.applySnapshot(snap);
      return;
    }
    if (document.getElementById("encrypt-key").checked) {
      passwordOptional = false;
      showProtectStep("key");
      return;
    }
    passwordOptional = false;
    showProtectStep("password");
    return;
  }
  if (protectStep === "password") {
    await finishPassword(false);
    return;
  }
  if (protectStep === "key") {
    const enrolled = await holdSecurityKey();
    if (!enrolled) return;
    passwordOptional = true;
    document.getElementById("protect-pass").value = "";
    document.getElementById("protect-pass2").value = "";
    showProtectStep("password");
    return;
  }
  if (protectStep === "words") {
    fillQuiz(phrasePayload && phrasePayload.questions, "protect-quiz");
    showProtectStep("quiz");
    return;
  }
  const answers = {};
  document.querySelectorAll("#protect-quiz input").forEach((input) => { answers[input.dataset.index] = input.value.trim(); });
  await window.logicethos.securityPhraseConfirm(answers);
  phrasePayload = null;
  const snap = await window.logicethos.setupProtected();
  if (window.applySnapshot) window.applySnapshot(snap);
}

async function finishPassword(skip) {
  const error = document.getElementById("setup-protect-error");
  error.hidden = true;
  if (passwordOptional) {
    const password = document.getElementById("protect-pass").value;
    const again = document.getElementById("protect-pass2").value;
    if (!skip && (password || again)) {
      const pair = readPair("protect-pass", "protect-pass2");
      if (pair.error) {
        error.hidden = false;
        error.textContent = pair.error;
        return;
      }
      await window.logicethos.securityFidoCommit(pair.password);
    } else {
      await window.logicethos.securityFidoCommit("");
    }
  } else {
    const pair = readPair("protect-pass", "protect-pass2");
    if (pair.error) {
      error.hidden = false;
      error.textContent = pair.error;
      return;
    }
    await window.logicethos.securityPassphrase(pair.password);
  }
  passwordOptional = false;
  showWords(await window.logicethos.securityPhraseStart());
}

async function holdSecurityKey() {
  const probe = await window.logicethos.securityProbe();
  if (probe.accessDenied) throw new Error(probe.message);
  const pinBox = document.getElementById("protect-pin");
  const pin = pinBox.hidden ? "" : document.getElementById("protect-pin-value").value;
  if (probe.hardware > 0 || pin) {
    try {
      await window.logicethos.securityFidoHold(pin);
      return true;
    } catch (err) {
      const message = err.message || String(err);
      if (message.includes("pin-required") || message.includes("pin-invalid")) {
        pinBox.hidden = false;
        throw new Error(message.replace(/^pin-(required|invalid):\s*/, ""));
      }
      if (message.includes("access-denied")) throw new Error(message.replace(/^access-denied:\s*/, ""));
      if (!(probe.simulated || probe.softAvailable)) throw err;
    }
  }
  if (probe.simulated || probe.softAvailable) {
    await window.logicethos.securitySoftHold();
    return true;
  }
  throw new Error(probe.message || "Insert the security key and touch it when it blinks.");
}

document.getElementById("protect-next").addEventListener("click", () => {
  protectContinue().catch((err) => {
    const error = document.getElementById("setup-protect-error");
    error.hidden = false;
    error.textContent = err.message || String(err);
  });
});
document.getElementById("protect-back").addEventListener("click", () => {
  const error = document.getElementById("setup-protect-error");
  error.hidden = true;
  if (protectStep === "quiz") {
    showProtectStep("words");
    return;
  }
  if (protectStep === "words") {
    showProtectStep("password");
    return;
  }
  if (protectStep === "password" && passwordOptional) {
    showProtectStep("key");
    return;
  }
  passwordOptional = false;
  showProtectStep("choose");
});
document.getElementById("protect-skip").addEventListener("click", () => {
  finishPassword(true).catch((err) => {
    const error = document.getElementById("setup-protect-error");
    error.hidden = false;
    error.textContent = err.message || String(err);
  });
});

async function refreshSlots() {
  const list = document.getElementById("security-slot-list");
  const slots = await window.logicethos.securitySlots();
  list.replaceChildren();
  (slots || []).forEach((slot) => {
    const item = document.createElement("li");
    const when = slot.created ? new Date(Number(slot.created) * 1000).toLocaleString() : "";
    const extra = slot.needsPassword ? " and password" : "";
    item.textContent = `${slot.name}${slot.soft ? " (software stand-in)" : ""}${extra} — ${slot.type} — ${when}`;
    if (slot.type === "phrase") {
      const replace = document.createElement("button");
      replace.type = "button";
      replace.className = "ghost";
      replace.textContent = "Replace";
      replace.addEventListener("click", () => startPhraseReplace());
      item.append(replace);
    } else {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "ghost";
      remove.textContent = "Remove";
      remove.addEventListener("click", async () => {
        const rotate = window.confirm("If this method might be compromised, rotate the encryption key as well? Other methods that cannot be re-wrapped will need to be created again.");
        try {
          await window.logicethos.securityRemove({ id: slot.id, rotate });
          await window.logicethos.securitySeal("");
          refreshSlots();
        } catch (err) {
          const box = document.getElementById("security-error");
          box.hidden = false;
          box.textContent = err.message || String(err);
        }
      });
      item.append(remove);
    }
    list.append(item);
  });
}

function openSecurity() {
  document.getElementById("security-dialog").hidden = false;
  refreshSlots().catch((err) => {
    document.getElementById("security-error").hidden = false;
    document.getElementById("security-error").textContent = err.message || String(err);
  });
}

document.getElementById("security-close").addEventListener("click", () => {
  document.getElementById("security-dialog").hidden = true;
});
document.getElementById("security-add-pass").addEventListener("click", () => {
  document.getElementById("security-extra").hidden = false;
});
document.getElementById("security-pass-save").addEventListener("click", async () => {
  try {
    await window.logicethos.securityPassphrase(document.getElementById("security-pass").value);
    await window.logicethos.securitySeal("");
    document.getElementById("security-extra").hidden = true;
    refreshSlots();
  } catch (err) {
    document.getElementById("security-error").hidden = false;
    document.getElementById("security-error").textContent = err.message || String(err);
  }
});
document.getElementById("security-add-key").addEventListener("click", () => {
  document.getElementById("security-key-ask").hidden = false;
  document.getElementById("security-key-also-no").checked = true;
  document.getElementById("security-key-pass").hidden = true;
});
document.getElementById("security-key-also-yes").addEventListener("change", () => {
  document.getElementById("security-key-pass").hidden = !document.getElementById("security-key-also-yes").checked;
});
document.getElementById("security-key-also-no").addEventListener("change", () => {
  document.getElementById("security-key-pass").hidden = !document.getElementById("security-key-also-yes").checked;
});
document.getElementById("security-key-enrol").addEventListener("click", async () => {
  const box = document.getElementById("security-error");
  box.hidden = true;
  try {
    let keyPassword = "";
    if (document.getElementById("security-key-also-yes").checked) {
      const pair = readPair("security-key-pass-value", "security-key-pass2");
      if (pair.error) throw new Error(pair.error);
      keyPassword = pair.password;
    }
    const enrolled = await enrollHardwareKey("Security key", "security-key-ask", "security-pin-value", keyPassword);
    if (enrolled) {
      document.getElementById("security-key-ask").hidden = true;
      refreshSlots();
    }
  } catch (err) {
    box.hidden = false;
    box.textContent = err.message || String(err);
  }
});

function fillPhrase(payload, listId, quizId) {
  const list = document.getElementById(listId);
  list.replaceChildren();
  (payload.words || []).forEach((word) => {
    const item = document.createElement("li");
    item.textContent = word;
    list.append(item);
  });
  fillQuiz(payload.questions, quizId);
}

async function startPhraseReplace() {
  const payload = await window.logicethos.securityPhraseStart();
  document.getElementById("security-phrase").hidden = false;
  fillPhrase(payload, "security-words", "security-quiz");
}

document.getElementById("security-phrase-save").addEventListener("click", async () => {
  const box = document.getElementById("security-error");
  box.hidden = true;
  try {
    const answers = {};
    document.querySelectorAll("#security-quiz input").forEach((input) => { answers[input.dataset.index] = input.value.trim(); });
    await window.logicethos.securityPhraseConfirm(answers);
    document.getElementById("security-phrase").hidden = true;
    refreshSlots();
  } catch (err) {
    box.hidden = false;
    box.textContent = err.message || String(err);
  }
});

async function enrollHardwareKey(label, boxId, inputId, keyPassword) {
  const probe = await window.logicethos.securityProbe();
  if (probe.accessDenied) {
    throw new Error(probe.message);
  }
  const box = document.getElementById(boxId);
  const pin = box.hidden ? "" : document.getElementById(inputId).value;
  if (probe.hardware > 0 || pin) {
    try {
      await window.logicethos.securityFido(label, pin, keyPassword || "");
      return true;
    } catch (err) {
      const message = err.message || String(err);
      if (message.includes("pin-required") || message.includes("pin-invalid")) {
        box.hidden = false;
        throw new Error(message.replace(/^pin-(required|invalid):\s*/, ""));
      }
      if (message.includes("access-denied")) {
        throw new Error(message.replace(/^access-denied:\s*/, ""));
      }
      if (!(probe.simulated || probe.softAvailable)) throw err;
    }
  }
  if (probe.simulated || probe.softAvailable) {
    await window.logicethos.securitySoftKey(label, keyPassword || "");
    const note = document.getElementById("protect-key-note");
    if (note) note.textContent = "No hardware key is plugged in. A software authenticator on this machine is standing in because this run asked for one. A real YubiKey, SoloKey or Nitrokey replaces it from Security settings.";
    return true;
  }
  throw new Error(probe.message || "Plug in a security key and touch it, or choose a password instead.");
}
document.getElementById("security-add-phrase").addEventListener("click", () => {
  startPhraseReplace().catch((err) => {
    document.getElementById("security-error").hidden = false;
    document.getElementById("security-error").textContent = err.message || String(err);
  });
});

const logExpandKey = "mysecureerp-log-expanded";
function applyLogExpanded(expanded) {
  document.body.classList.toggle("log-expanded", expanded);
  const button = document.getElementById("setup-log-expand");
  if (button) button.textContent = expanded ? "Collapse" : "Expand";
  try { localStorage.setItem(logExpandKey, expanded ? "1" : "0"); } catch (err) { /* the choice stays for this window */ }
  if (followLog) requestAnimationFrame(stickLogToBottom);
}
document.getElementById("setup-log-expand").addEventListener("click", () => {
  applyLogExpanded(!document.body.classList.contains("log-expanded"));
});
try { applyLogExpanded(localStorage.getItem(logExpandKey) === "1"); } catch (err) { applyLogExpanded(false); }
document.getElementById("setup-log").addEventListener("scroll", () => {
  const pre = document.getElementById("setup-log");
  if (!pre || stickingLog || pre.clientHeight === 0) return;
  followLog = logNearBottom(pre);
});
document.getElementById("dialog-security").addEventListener("click", () => {
  if (document.body.classList.contains("setup-open")) return;
  const backup = document.getElementById("backup-dialog");
  if (backup) backup.hidden = true;
  openSecurity();
});
function showUninstallError(message) {
  const box = document.getElementById("uninstall-error");
  const text = String(message || "").replace(/^Error invoking remote method '[^']+': Error: /, "");
  box.hidden = !text;
  box.textContent = text;
}

function syncUninstallMode() {
  const wipe = document.getElementById("uninstall-all").checked;
  const dialog = document.getElementById("uninstall-dialog");
  document.getElementById("uninstall-type").hidden = !wipe;
  document.getElementById("uninstall-keep").hidden = wipe;
  const encrypted = dialog.dataset.encrypted === "1";
  document.getElementById("uninstall-proof").hidden = !(wipe && encrypted);
  const go = document.getElementById("uninstall-go");
  go.textContent = wipe ? "Delete everything" : "Remove the app";
  go.classList.toggle("danger", wipe);
  const deb = document.getElementById("uninstall-deb");
  if (dialog.dataset.packaged === "1") {
    deb.hidden = false;
    deb.textContent = wipe
      ? "This also leaves the installed package in place. Remove that separately with: sudo apt remove mysecureerp"
      : "This copy was installed as a package. Removing the app runs: sudo apt remove mysecureerp. The books stay on this computer.";
  }
}

function syncUninstallMethod() {
  const method = document.getElementById("uninstall-method").value;
  document.getElementById("uninstall-password-label").hidden = method === "phrase";
  document.getElementById("uninstall-phrase-label").hidden = method !== "phrase";
  document.getElementById("uninstall-pin-label").hidden = method !== "fido";
}

async function openUninstall() {
  showUninstallError("");
  const info = await window.logicethos.uninstallInfo();
  const dialog = document.getElementById("uninstall-dialog");
  dialog.dataset.encrypted = info.encrypted ? "1" : "0";
  dialog.dataset.packaged = info.packaged ? "1" : "0";
  document.getElementById("uninstall-app").checked = true;
  document.getElementById("uninstall-confirm").value = "";
  document.getElementById("uninstall-keep-check").checked = false;
  const deb = document.getElementById("uninstall-deb");
  deb.hidden = !info.packaged;
  deb.textContent = info.packaged
    ? "This copy was installed as a package. Removing the app runs: sudo apt remove mysecureerp. Your other software is not removed."
    : "";
  const method = document.getElementById("uninstall-method");
  const slots = info.slots || [];
  const hasPassword = slots.some((slot) => slot.type === "passphrase");
  const hasKey = slots.some((slot) => slot.type === "fido");
  const hasPhrase = slots.some((slot) => slot.type === "phrase");
  method.querySelector('[value="passphrase"]').hidden = !hasPassword;
  method.querySelector('[value="fido"]').hidden = !hasKey;
  method.querySelector('[value="phrase"]').hidden = !hasPhrase;
  method.value = hasPassword ? "passphrase" : (hasKey ? "fido" : "phrase");
  syncUninstallMethod();
  syncUninstallMode();
  dialog.hidden = false;
}

document.getElementById("uninstall-close").addEventListener("click", () => {
  document.getElementById("uninstall-dialog").hidden = true;
});
document.getElementById("uninstall-cancel").addEventListener("click", () => {
  document.getElementById("uninstall-dialog").hidden = true;
});
document.getElementById("uninstall-app").addEventListener("change", syncUninstallMode);
document.getElementById("uninstall-all").addEventListener("change", syncUninstallMode);
document.getElementById("uninstall-method").addEventListener("change", syncUninstallMethod);
document.getElementById("uninstall-go").addEventListener("click", async () => {
  showUninstallError("");
  const wipe = document.getElementById("uninstall-all").checked;
  try {
    await window.logicethos.uninstallRun({
      mode: wipe ? "all" : "app",
      confirm: document.getElementById("uninstall-confirm").value,
      confirmed: document.getElementById("uninstall-keep-check").checked,
      method: document.getElementById("uninstall-method").value,
      password: document.getElementById("uninstall-password").value,
      phrase: document.getElementById("uninstall-phrase").value,
      pin: document.getElementById("uninstall-pin").value,
    });
  } catch (err) {
    showUninstallError(err.message || String(err));
  }
});
if (window.logicethos && window.logicethos.onOpenUninstall) {
  window.logicethos.onOpenUninstall(() => {
    openUninstall().catch((err) => showUninstallError(err.message || String(err)));
  });
}

if (window.logicethos && window.logicethos.onOpenSecurity) {
  window.logicethos.onOpenSecurity(() => {
    if (document.body.classList.contains("setup-open")) return;
    openSecurity();
  });
}

window.mysecureerpSetup = { render: renderSetup, openSecurity };
