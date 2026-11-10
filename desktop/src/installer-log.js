"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

function logDir() {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(base, "SafeKeepBooks", "logs");
}

function logFile() {
  const now = new Date();
  const day = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("");
  return path.join(logDir(), `installer-${day}.log`);
}

function write(line) {
  const text = `${new Date().toISOString()} ${line}`;
  console.log(text);
  try {
    fs.mkdirSync(logDir(), { recursive: true });
    fs.appendFileSync(logFile(), `${text}\n`);
  } catch (err) {
    console.error(`Could not write ${logFile()}: ${err.message}`);
  }
  return text;
}

module.exports = { write, logDir, logFile };
