"use strict";

let rendered = 0;

function appendLines(lines) {
  const pre = document.getElementById("console-log");
  if (!pre || !lines) return;
  if (lines.length < rendered) {
    pre.textContent = "";
    rendered = 0;
  }
  const fresh = lines.slice(rendered);
  if (!fresh.length) return;
  const nearBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 48;
  const text = (rendered ? "\n" : "") + fresh.join("\n");
  pre.append(document.createTextNode(rendered ? text : lines.join("\n")));
  rendered = lines.length;
  if (nearBottom) pre.scrollTop = pre.scrollHeight;
}

function showPrompt(prompt) {
  const form = document.getElementById("console-form");
  const label = document.getElementById("console-label");
  const input = document.getElementById("console-input");
  if (!form || !input) return;
  if (!prompt) {
    form.hidden = true;
    form.dataset.id = "";
    return;
  }
  form.hidden = false;
  label.textContent = prompt.label || "Press Enter";
  const token = `${prompt.id}:${prompt.serial || 0}`;
  const same = form.dataset.token === token && document.activeElement === input;
  form.dataset.id = prompt.id;
  form.dataset.token = token;
  input.type = prompt.secret ? "password" : "text";
  input.dataset.default = prompt.value || "";
  if (!same && input.dataset.bound !== token) {
    input.value = prompt.value || "";
    input.dataset.bound = token;
    input.disabled = false;
    input.focus();
    if (!prompt.secret) input.select();
  }
}

function renderConsole(model) {
  const screen = document.getElementById("console-screen");
  if (!screen) return;
  const active = Boolean(model && model.active);
  screen.hidden = !active;
  document.body.classList.toggle("console-open", active);
  const stage = document.getElementById("stage");
  const wizard = document.getElementById("wizard");
  if (stage) stage.hidden = active;
  if (wizard) wizard.hidden = true;
  if (!active) return;
  if (model.lines && model.lines.length && rendered === 0) {
    document.getElementById("console-log").textContent = "";
  }
  appendLines(model.lines || []);
  showPrompt(model.prompt);
}

document.getElementById("console-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const input = document.getElementById("console-input");
  const id = form.dataset.id;
  if (!id || !window.logicethos) return;
  let value = input.value;
  if (!value.trim() && input.dataset.default) value = input.dataset.default;
  input.disabled = true;
  window.logicethos.consoleSubmit({ id, value }).then((snap) => {
    input.disabled = false;
    if (window.applySnapshot) window.applySnapshot(snap);
  }).catch((err) => {
    input.disabled = false;
    appendLines([`Failed: ${(err && err.message) || err}`]);
    input.focus();
  });
});

document.getElementById("console-copy").addEventListener("click", () => {
  if (!window.logicethos) return;
  window.logicethos.copyInstallerLog().then((snap) => {
    if (window.applySnapshot) window.applySnapshot(snap);
  }).catch((err) => {
    appendLines([`Could not copy: ${(err && err.message) || err}`]);
  });
});

window.mysecureerpConsole = { render: renderConsole };
