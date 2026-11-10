#!/usr/bin/env node
"use strict";

// Sign channel/stable.json with the Ed25519 key that matches channel/public.pem.
// The private key stays with the publisher. It is not part of this repository.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const keyPath = process.argv[2];
if (!keyPath) {
  console.error("Usage: node scripts/sign-channel.js /path/to/channel-private.pem");
  process.exit(2);
}
const body = fs.readFileSync(path.join(root, "channel", "stable.json"));
const signature = crypto.sign(null, body, fs.readFileSync(keyPath));
fs.writeFileSync(path.join(root, "channel", "stable.sig"), signature.toString("base64") + "\n");
const pub = fs.readFileSync(path.join(root, "channel", "public.pem"));
if (!crypto.verify(null, body, pub, signature)) {
  console.error("The new signature does not match channel/public.pem");
  process.exit(1);
}
console.log("Signed channel/stable.json");
