"use strict";

const fs = require("fs");
const path = require("path");

const BINARIES = {
  mariadbd: ["mariadbd", "mysqld"],
  "mariadb-install-db": ["mariadb-install-db", "mysql_install_db"],
  mariadb: ["mariadb", "mysql"],
  "mariadb-admin": ["mariadb-admin", "mysqladmin"],
  "valkey-server": ["valkey-server", "redis-server"],
  "valkey-cli": ["valkey-cli", "redis-cli"],
};

const SEARCH_DIRS = ["usr/sbin", "usr/bin", "usr/local/sbin", "usr/local/bin", "bin", "sbin"];

function findBinary(root, names) {
  for (const name of names) {
    for (const dir of SEARCH_DIRS) {
      const candidate = path.join(root, dir, name);
      if (fs.existsSync(candidate)) return `/${dir}/${name}`;
    }
  }
  return null;
}

function writeExecutable(file, text) {
  fs.writeFileSync(file, text);
  fs.chmodSync(file, 0o755);
}

/**
 * Copy SafeKeepBooks glue onto an unpacked ERPNext root. The upstream trees
 * stay addressable at /opt/upstream and are not rewritten.
 */
function applyGlue({ erpnextRoot, mariadbRoot, valkeyRoot, glueDir, editionFile, versionText }) {
  const dest = path.join(erpnextRoot, "opt", "logicethos");
  fs.mkdirSync(dest, { recursive: true });
  for (const name of ["entrypoint.sh", "appliance.py", "render_config.py", "upstream-exec.sh"]) {
    const from = path.join(glueDir, name);
    const to = path.join(dest, name);
    fs.copyFileSync(from, to);
    if (name.endsWith(".sh")) fs.chmodSync(to, 0o755);
  }
  fs.copyFileSync(editionFile, path.join(dest, "edition.json"));
  fs.writeFileSync(path.join(dest, "VERSION"), versionText.endsWith("\n") ? versionText : `${versionText}\n`);

  const binDir = path.join(dest, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const roots = { mariadb: mariadbRoot, valkey: valkeyRoot };
  const found = {};
  for (const [wrapper, names] of Object.entries(BINARIES)) {
    const image = wrapper.startsWith("valkey") ? "valkey" : "mariadb";
    const binary = findBinary(roots[image], names);
    if (!binary) continue;
    found[wrapper] = { image, binary };
    writeExecutable(path.join(binDir, wrapper), `#!/bin/bash
exec /opt/logicethos/upstream-exec.sh /opt/upstream/${image} ${binary} "$@"
`);
  }
  fs.writeFileSync(path.join(dest, "framework.json"), JSON.stringify({
    glue: "SafeKeepBooks",
    upstream: {
      erpnext: "this root, unpacked from the official image and not otherwise modified",
      mariadb: "/opt/upstream/mariadb",
      valkey: "/opt/upstream/valkey",
    },
    binaries: found,
  }, null, 2) + "\n");
  return { binDir, binaries: found };
}

module.exports = { applyGlue, findBinary };
