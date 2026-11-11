"use strict";

const fs = require("fs");
const path = require("path");
const paths = require("./paths");

function logDir() {
  const base = process.platform === "linux" ? paths.productConfigDir() : paths.defaultDataDir();
  return path.join(base, "logs");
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
  try {
    fs.mkdirSync(logDir(), { recursive: true });
    fs.appendFileSync(logFile(), `${text}\n`);
  } catch (err) {
    console.error(`Could not write ${logFile()}: ${err.message}`);
  }
  try {
    process.stdout.write(`${text}\n`);
  } catch (err) {
    /* The file above is the record if the terminal is already closed. */
  }
  return text;
}

module.exports = { write, logDir, logFile };
