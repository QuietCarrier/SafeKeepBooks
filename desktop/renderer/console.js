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
  ["welcome", "progress", "login", "recovery", "done"].forEach((id) => {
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

window.mysecureerpSetup = { render: renderSetup };
