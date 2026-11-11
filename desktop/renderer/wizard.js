"use strict";

function formatBytes(size) {
  const n = Number(size) || 0;
  if (n <= 0) return "included above";
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  const mb = n / (1024 * 1024);
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

function formatRate(bytesPerSec) {
  if (!bytesPerSec || bytesPerSec <= 0) return "—";
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
}

function formatEta(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  return minutes ? `${minutes}m ${whole % 60}s` : `${whole}s`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function renderWizard(root, model, handlers) {
  root.replaceChildren();
  const screen = model.stage || "welcome";
  const product = model.productName || "MySecureERP";
  root.appendChild(el("p", "eyebrow", product));
  if (screen === "welcome") renderWelcome(root, model, handlers);
  else if (screen === "components") renderComponents(root, model, handlers);
  else if (screen === "location") renderLocation(root, model, handlers);
  else if (screen === "download") renderDownload(root, model, handlers);
  else if (screen === "verify") renderVerify(root, model, handlers);
  else if (screen === "install") renderInstall(root, model, handlers);
  else if (screen === "admin") renderAdmin(root, model, handlers);
  else if (screen === "recovery") renderRecovery(root, model, handlers);
  else renderDone(root, model, handlers);
  if (model.error) root.appendChild(el("p", "form-error", model.error));
  renderActivity(root, model, handlers);
}

function renderActivity(root, model, handlers) {
  const busy = ["download", "verify", "install"].includes(model.stage);
  const open = model.logOpen != null ? model.logOpen : busy;
  const panel = el("section", "activity");
  const toggle = el("button", "ghost", open ? "Hide activity log" : "Show activity log");
  toggle.type = "button";
  toggle.addEventListener("click", () => handlers.toggleLog && handlers.toggleLog(!open));
  panel.appendChild(toggle);
  if (open) {
    const pre = el("pre", "activity-log", (model.log && model.log.length) ? model.log.join("\n") : "No activity yet. Buttons write a line here and to the log file.");
    pre.tabIndex = 0;
    panel.appendChild(pre);
    const row = el("div", "row");
    const copy = el("button", "ghost", "Copy log");
    copy.type = "button";
    copy.addEventListener("click", () => handlers.copyLog && handlers.copyLog());
    const folder = el("button", "ghost", "Open log folder");
    folder.type = "button";
    folder.addEventListener("click", () => handlers.openLogFolder && handlers.openLogFolder());
    row.append(copy, folder);
    panel.appendChild(row);
    if (model.logPath) panel.appendChild(el("p", "fine", model.logPath));
    queueMicrotask(() => { pre.scrollTop = pre.scrollHeight; });
  }
  root.appendChild(panel);
}

function rowButtons(handlers, back, nextLabel, onNext) {
  const row = el("div", "row");
  if (back) {
    const button = el("button", "ghost", "Back");
    button.type = "button";
    button.addEventListener("click", () => handlers.stage(back));
    row.appendChild(button);
  }
  const next = el("button", "", nextLabel);
  next.type = "button";
  next.addEventListener("click", onNext);
  row.appendChild(next);
  return row;
}

function renderWelcome(root, model, handlers) {
  root.appendChild(el("h1", "", "Install the books on this computer"));
  const product = model.productName || "MySecureERP";
  root.appendChild(el("p", "lede", `${product}, built on ERPNext, is the window. It does not contain ERPNext. The next step downloads ERPNext from Frappe's official sources, plus the official MariaDB and Valkey images, and checks every file before it is unpacked.`));
  root.appendChild(el("p", "fine", `ERPNext and Frappe are trademarks of Frappe Technologies Pvt. Ltd. ${product} is an independent product and is not affiliated with or endorsed by Frappe.`));
  root.appendChild(rowButtons(handlers, "", "Continue", () => handlers.stage("components")));
}

function renderComponents(root, model, handlers) {
  root.appendChild(el("h1", "", "What will be installed"));
  root.appendChild(el("p", "lede", "These are the official images. Frappe is the framework inside the ERPNext image, so it is not a second download."));
  const list = el("ul", "wizard-list");
  (model.rows || []).forEach((item) => {
    const line = el("li", "");
    line.appendChild(el("strong", "", `${item.name} ${item.version}`));
    line.appendChild(el("span", "", item.licence));
    line.appendChild(el("a", "", item.source));
    line.lastChild.href = item.source;
    line.lastChild.rel = "noreferrer";
    line.appendChild(el("span", "fine", `Download ${item.sizeLabel || formatBytes(item.size)} from ${item.registry}/${item.repository}`));
    list.appendChild(line);
  });
  root.appendChild(list);
  const advanced = el("label", "check");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = model.mode === "latest";
  box.addEventListener("change", () => handlers.mode(box.checked ? "latest" : "pinned"));
  advanced.appendChild(box);
  advanced.appendChild(document.createTextNode(" Advanced: install the latest upstream stable instead of the tested pin."));
  root.appendChild(advanced);
  if (model.warning) root.appendChild(el("p", "form-error", model.warning));
  root.appendChild(rowButtons(handlers, "welcome", "Continue", () => handlers.stage("location")));
}

function renderLocation(root, model, handlers) {
  root.appendChild(el("h1", "", "Choose where the books are stored"));
  const product = model.productName || "MySecureERP";
  root.appendChild(el("p", "lede", `The images and the company data stay in this folder. Reinstalling ${product} does not delete it. Leave several gigabytes free.`));
  const label = el("label", "", "Data folder");
  const input = document.createElement("input");
  input.id = "wizard-location";
  input.value = model.dataDir || "";
  label.appendChild(input);
  root.appendChild(label);
  root.appendChild(rowButtons(handlers, "components", "Download", () => handlers.stage("download", input.value)));
}

function renderDownload(root, model, handlers) {
  root.appendChild(el("h1", "", "Downloading from the official registries"));
  root.appendChild(el("p", "lede", "Each layer is saved as it arrives, so a dropped connection continues from the last byte. The log below has the registry URL, the digest, and the speed."));
  if (model.overall && model.overall.total) {
    const overall = el("div", "overall");
    const pct = Math.min(100, Math.round((Number(model.overall.received) || 0) / model.overall.total * 100));
    overall.appendChild(el("span", "", `Overall ${formatBytes(model.overall.received)} of ${formatBytes(model.overall.total)}`));
    const track = el("div", "meter");
    const bar = el("div", "meter-bar");
    bar.style.width = `${pct}%`;
    track.appendChild(bar);
    overall.appendChild(track);
    root.appendChild(overall);
  }
  const list = el("ul", "wizard-list");
  const rows = model.progress && model.progress.length ? model.progress : (model.rows || []).filter((item) => item.pull);
  rows.forEach((item) => {
    const line = el("li", "");
    line.appendChild(el("strong", "", item.name));
    const source = item.registry ? `${item.registry.replace(/^https:\/\//, "")}/${item.repository || ""}` : "";
    line.appendChild(el("span", "fine", source));
    const total = Number(item.total) || Number(item.size) || 0;
    const received = Number(item.received) || 0;
    const pct = total ? Math.min(100, Math.round((received / total) * 100)) : 0;
    const track = el("div", "meter");
    const bar = el("div", "meter-bar");
    bar.style.width = `${pct}%`;
    track.appendChild(bar);
    line.appendChild(track);
    const layer = item.layer ? `Layer ${item.layer} of ${item.layers}. ` : "";
    line.appendChild(el("span", "fine", `${layer}${formatBytes(received)} of ${formatBytes(total)} · ${formatRate(item.speed)} · ETA ${formatEta(item.eta)}`));
    if (item.url) line.appendChild(el("span", "fine", item.url));
    list.appendChild(line);
  });
  root.appendChild(list);
}

function renderVerify(root, model, handlers) {
  root.appendChild(el("h1", "", "Every download was checked"));
  root.appendChild(el("p", "lede", "The sha256 of each image matches the signed channel manifest, or the registry manifest if you chose latest upstream."));
  const list = el("ul", "wizard-list");
  (model.verified || []).forEach((item) => {
    const line = el("li", "");
    line.appendChild(el("strong", "", item.name));
    line.appendChild(el("code", "digest", item.digest));
    line.appendChild(el("span", "verified", "verified"));
    list.appendChild(line);
  });
  root.appendChild(list);
  root.appendChild(rowButtons(handlers, "", "Install", () => handlers.stage("install")));
}

function renderInstall(root, model, handlers) {
  root.appendChild(el("h1", "", "Install on top of the upstream images"));
  const product = model.productName || "MySecureERP";
  root.appendChild(el("p", "lede", `The ERPNext, MariaDB and Valkey trees stay as they were downloaded. ${product} adds only its own glue: the supervisor, the MariaDB crash-safety settings, and the backup and sync agent.`));
  if (model.frappeVersion) {
    root.appendChild(el("p", "fine", `Frappe ${model.frappeVersion} was read from the verified ERPNext image.`));
  }
  root.appendChild(rowButtons(handlers, "verify", "Create the ERPNext login", () => handlers.stage("admin")));
}

function renderAdmin(root, model, handlers) {
  root.appendChild(el("h1", "", "Create your ERPNext login"));
  root.appendChild(el("p", "lede", "This is the administrator account you'll use to sign in to ERPNext. It's separate from your encryption password. Creating the site takes a few minutes."));
  const form = document.createElement("form");
  form.id = "wizard-admin";
  [["Your name", "wizard-name", "text"], ["Email address", "wizard-email", "email"], ["Password", "wizard-password", "password"]].forEach(([labelText, id, type]) => {
    const label = el("label", "", labelText);
    const input = document.createElement("input");
    input.id = id;
    input.type = type;
    input.required = true;
    label.appendChild(input);
    form.appendChild(label);
  });
  form.appendChild(el("p", "fine", "ERPNext will then ask for the company and chart of accounts. Choose United Kingdom."));
  const row = el("div", "row");
  const back = el("button", "ghost", "Back");
  back.type = "button";
  back.addEventListener("click", () => handlers.stage("install"));
  const submit = el("button", "", "Create ERPNext login");
  submit.type = "submit";
  row.append(back, submit);
  form.appendChild(row);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    handlers.admin({
      fullName: document.getElementById("wizard-name").value,
      email: document.getElementById("wizard-email").value,
      password: document.getElementById("wizard-password").value,
    });
  });
  root.appendChild(form);
}

function renderRecovery(root, model, handlers) {
  root.appendChild(el("h1", "", "Set up the encryption key"));
  root.appendChild(el("p", "lede", "Write down the 24-word recovery phrase, or enrol a YubiKey. Cloud backup is optional. The hub stores ciphertext only."));
  if (model.phrase && model.phrase.length) {
    const words = el("ol", "phrase");
    model.phrase.forEach((word) => words.appendChild(el("li", "", word)));
    root.appendChild(words);
  } else {
    root.appendChild(el("p", "fine", "The phrase is shown once. Confirm three of the words before it is removed from this computer."));
  }
  const row = el("div", "row");
  const phrase = el("button", "", "Show the recovery phrase");
  phrase.type = "button";
  phrase.addEventListener("click", () => handlers.recovery("phrase"));
  const key = el("button", "ghost", "Use a YubiKey");
  key.type = "button";
  key.addEventListener("click", () => handlers.recovery("yubikey"));
  const cloud = el("button", "ghost", "Set up cloud backup");
  cloud.type = "button";
  cloud.addEventListener("click", () => handlers.recovery("cloud"));
  const skip = el("button", "ghost", "Do this later");
  skip.type = "button";
  skip.addEventListener("click", () => handlers.stage("done"));
  row.append(phrase, key, cloud, skip);
  root.appendChild(row);
  root.appendChild(el("p", "fine", "If you lose the phrase and every YubiKey, nobody can recover the data. Logic Ethos cannot reset it."));
}

function renderDone(root, model) {
  const product = (model && model.productName) || "MySecureERP";
  root.appendChild(el("h1", "", "The books are on this computer"));
  root.appendChild(el("p", "lede", `${product}, built on ERPNext, installed ERPNext from Frappe's official sources. The status line shows the last backup, cloud sync, and whether the recovery key is confirmed.`));
  root.appendChild(el("p", "fine", `ERPNext and Frappe are trademarks of Frappe Technologies Pvt. Ltd. ${product} is an independent product and is not affiliated with or endorsed by Frappe.`));
}

const SHOTS = {
  welcome: { stage: "welcome" },
  components: {
    stage: "components",
    mode: "pinned",
    rows: [
      { name: "ERPNext", version: "v16.54.0", licence: "GPL-3.0-only", source: "https://github.com/frappe/erpnext", size: 1017900563, registry: "https://registry-1.docker.io", repository: "frappe/erpnext", pull: true },
      { name: "Frappe", version: "16.55.2", licence: "GPL-3.0-only", source: "https://github.com/frappe/frappe", size: 0, registry: "https://registry-1.docker.io", repository: "frappe/erpnext", pull: false },
      { name: "MariaDB", version: "11.4", licence: "GPL-2.0-only", source: "https://github.com/MariaDB/server", size: 103221232, registry: "https://registry-1.docker.io", repository: "library/mariadb", pull: true },
      { name: "Valkey", version: "8.1", licence: "BSD-3-Clause", source: "https://github.com/valkey-io/valkey", size: 44129056, registry: "https://registry-1.docker.io", repository: "valkey/valkey", pull: true },
    ],
  },
  location: { stage: "location", dataDir: "/home/ubuntu/.local/share/mysecureerp" },
  download: {
    stage: "download",
    progress: [
      { name: "ERPNext", registry: "https://registry-1.docker.io", repository: "frappe/erpnext", layer: 4, layers: 12, received: 420000000, total: 1017900563 },
      { name: "MariaDB", registry: "https://registry-1.docker.io", repository: "library/mariadb", layer: 2, layers: 8, received: 50000000, total: 103221232 },
      { name: "Valkey", registry: "https://registry-1.docker.io", repository: "valkey/valkey", layer: 1, layers: 6, received: 44129056, total: 44129056 },
    ],
  },
  verify: {
    stage: "verify",
    verified: [
      { name: "ERPNext", digest: "sha256:8018d730e2e4082cbd7289e19aaf0b413432e7cb7d2373e505b33586211ae8a0" },
      { name: "Frappe", digest: "sha256:8018d730e2e4082cbd7289e19aaf0b413432e7cb7d2373e505b33586211ae8a0" },
      { name: "MariaDB", digest: "sha256:d9fc02976678d4236145299c40dc267051681b33489c994f0ec4a097ce4a9521" },
      { name: "Valkey", digest: "sha256:757b7e559b14512bcc252949b13b717385d9381ed42e6b325982d03f4a5c8e8e" },
    ],
  },
  install: { stage: "install", frappeVersion: "16.55.2" },
  admin: { stage: "admin" },
  recovery: {
    stage: "recovery",
    phrase: ["apple", "bridge", "cactus", "delta", "eagle", "falcon", "garden", "harbor", "island", "jungle", "kettle", "lemon", "maple", "needle", "ocean", "pebble", "quartz", "river", "silver", "timber", "umbrella", "violet", "willow", "yellow"],
  },
  done: { stage: "done" },
};

function mountWizardShot() {
  const match = /^#shot=([a-z]+)/.exec(window.location.hash || "");
  if (!match || !SHOTS[match[1]]) return false;
  document.querySelectorAll("#stage > *").forEach((node) => { node.hidden = true; });
  const root = document.getElementById("wizard");
  root.hidden = false;
  renderWizard(root, SHOTS[match[1]], { stage() {}, mode() {}, admin() {}, recovery() {} });
  document.title = `MySecureERP — ${match[1]}`;
  return true;
}

window.safekeepbooksWizard = { renderWizard, mountWizardShot, SHOTS };
document.addEventListener("DOMContentLoaded", () => {
  try {
    if (mountWizardShot()) document.documentElement.dataset.wizardShot = window.location.hash;
  } catch (err) {
    document.documentElement.dataset.wizardError = String(err && err.message || err);
  }
});
