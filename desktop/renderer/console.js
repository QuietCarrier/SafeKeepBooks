"use strict";

let rendered = 0;
let quizKey = "";

function appendLines(lines) {
  const pre = document.getElementById("setup-log");
  if (!pre || !lines) return;
  if (lines.length < rendered) {
    pre.textContent = "";
    rendered = 0;
  }
  const fresh = lines.slice(rendered);
  if (!fresh.length) return;
  const nearBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 32;
  pre.append(document.createTextNode((rendered ? "\n" : "") + fresh.join("\n")));
  rendered = lines.length;
  if (nearBottom) pre.scrollTop = pre.scrollHeight;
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

const CARDS = [
  { id: "password", title: "Password", text: "You unlock the books by typing a passphrase. It is not the login inside the books, and it is not your computer's password." },
  { id: "key", title: "Security Key & Optional Password", text: "A FIDO2 key such as a YubiKey, SoloKey or Nitrokey. You plug it in and touch it. You can also require a password with that key, so the key alone is not enough." },
];

let protectReady = false;
let phrasePayload = null;

function fillPhrase(payload, listId, quizId) {
  const list = document.getElementById(listId);
  list.replaceChildren();
  (payload.words || []).forEach((word) => {
    const item = document.createElement("li");
    item.textContent = word;
    list.append(item);
  });
  const quiz = document.getElementById(quizId);
  quiz.replaceChildren();
  (payload.questions || []).forEach((item) => {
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

function showProtectPhrase(payload) {
  phrasePayload = payload;
  document.getElementById("protect-title").textContent = "Recovery seed phrase";
  document.getElementById("protect-lead").textContent = "Write these 24 words on paper. This step is required. MySecureERP cannot reset the phrase. It can be replaced later, and it cannot be removed.";
  document.getElementById("security-cards").hidden = true;
  document.getElementById("protect-key-ask").hidden = true;
  document.getElementById("protect-password").hidden = true;
  document.getElementById("protect-pin").hidden = true;
  document.getElementById("protect-phrase").hidden = false;
  document.getElementById("protect-next").textContent = "I wrote it down";
  fillPhrase(payload, "protect-words", "protect-quiz");
}

function prepareProtect() {
  const host = document.getElementById("security-cards");
  if (!protectReady) {
    protectReady = true;
    host.replaceChildren();
    CARDS.forEach((card) => {
      const label = document.createElement("label");
      label.className = "choice";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.id = `opt-${card.id}`;
      const title = document.createElement("strong");
      title.textContent = card.title;
      const body = document.createElement("span");
      body.textContent = card.text;
      label.append(input, title, body);
      host.append(label);
      input.addEventListener("change", () => {
        if (card.id === "password") document.getElementById("protect-password").hidden = !input.checked;
        if (card.id === "key") document.getElementById("protect-key-ask").hidden = !input.checked;
      });
    });
    document.getElementById("protect-pass").addEventListener("input", (event) => {
      document.getElementById("protect-strength").textContent = strengthHint(event.target.value);
    });
    document.getElementById("key-also-yes").addEventListener("change", () => {
      document.getElementById("protect-key-password").hidden = !document.getElementById("key-also-yes").checked;
    });
    document.getElementById("key-also-no").addEventListener("change", () => {
      document.getElementById("protect-key-password").hidden = !document.getElementById("key-also-yes").checked;
    });
  }
  if (phrasePayload || host.dataset.ready === "1" || host.dataset.ready === "loading") return;
  host.dataset.ready = "loading";
  window.logicethos.securityPhrasePending().then((pending) => {
    if (pending && pending.pending && pending.words) {
      showProtectPhrase(pending);
      host.dataset.ready = "1";
      return null;
    }
    return window.logicethos.securityProbe();
  }).then((probe) => {
    if (!probe) return;
    const note = document.getElementById("protect-note");
    const hasKey = probe && probe.hardware > 0;
    document.getElementById("opt-password").checked = !hasKey;
    document.getElementById("opt-key").checked = hasKey;
    document.getElementById("protect-password").hidden = hasKey;
    document.getElementById("protect-key-ask").hidden = !hasKey;
    document.getElementById("key-also-no").checked = true;
    host.dataset.ready = "1";
    note.textContent = hasKey
      ? "A security key was detected. The recovery phrase still comes next, and it is required."
      : `${(probe && probe.message) || "No security key is plugged in."} The recovery phrase comes next, and it is required.`;
    if (probe && probe.accessDenied) note.textContent = probe.message;
    if (probe && probe.simulated) note.textContent += " A software authenticator can stand in for a key on this machine.";
  }).catch((err) => {
    document.getElementById("protect-note").textContent = err.message || String(err);
  });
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
  if (phrasePayload) {
    const answers = {};
    document.querySelectorAll("#protect-quiz input").forEach((input) => { answers[input.dataset.index] = input.value.trim(); });
    await window.logicethos.securityPhraseConfirm(answers);
    phrasePayload = null;
    const snap = await window.logicethos.setupProtected();
    if (window.applySnapshot) window.applySnapshot(snap);
    return;
  }
  const wantPassword = document.getElementById("opt-password").checked;
  const wantKey = document.getElementById("opt-key").checked;
  if (!wantPassword && !wantKey) {
    error.hidden = false;
    error.textContent = "Choose a password, a security key, or both. The recovery phrase comes next.";
    return;
  }
  if (wantPassword) {
    document.getElementById("protect-password").hidden = false;
    const pair = readPair("protect-pass", "protect-pass2");
    if (pair.error) {
      error.hidden = false;
      error.textContent = pair.error;
      return;
    }
    await window.logicethos.securityPassphrase(pair.password);
  }
  let keyPassword = "";
  if (wantKey) {
    if (document.getElementById("key-also-yes").checked) {
      document.getElementById("protect-key-password").hidden = false;
      const pair = readPair("protect-key-pass", "protect-key-pass2");
      if (pair.error) {
        error.hidden = false;
        error.textContent = pair.error;
        return;
      }
      keyPassword = pair.password;
    }
    const enrolled = await enrollHardwareKey("Security key", "protect-pin", "protect-pin-value", keyPassword);
    if (!enrolled) return;
  }
  showProtectPhrase(await window.logicethos.securityPhraseStart());
}

document.getElementById("protect-next").addEventListener("click", () => {
  protectContinue().catch((err) => {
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

document.getElementById("protect-settings").addEventListener("click", openSecurity);
document.getElementById("login-security").addEventListener("click", openSecurity);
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
    const note = document.getElementById("protect-note");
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
}
document.getElementById("setup-log-expand").addEventListener("click", () => {
  applyLogExpanded(!document.body.classList.contains("log-expanded"));
});
try { applyLogExpanded(localStorage.getItem(logExpandKey) === "1"); } catch (err) { applyLogExpanded(false); }
if (window.logicethos && window.logicethos.onOpenSecurity) window.logicethos.onOpenSecurity(openSecurity);

window.mysecureerpSetup = { render: renderSetup, openSecurity };
