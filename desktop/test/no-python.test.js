"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

function files(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) files(full, out);
    else if (name.endsWith(".js")) out.push(full);
  }
}

test("the desktop app never spawns python on the host", () => {
  const sources = [];
  files(path.join(__dirname, "..", "src"), sources);
  files(path.join(__dirname, "..", "renderer"), sources);
  const offenders = [];
  for (const file of sources) {
    const text = fs.readFileSync(file, "utf8");
    if (/spawn\(\s*["']python/.test(text) || /["']python3["']/.test(text) || /logicethos_zk/.test(text)) {
      offenders.push(path.relative(path.join(__dirname, ".."), file));
    }
  }
  assert.deepEqual(offenders, []);
});
