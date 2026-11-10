"use strict";

const fs = require("fs");
const path = require("path");

// The packaged executable becomes a small wrapper. Electron itself is
// safekeepbooks.bin, which the wrapper runs with --no-sandbox only when
// Ubuntu is refusing unprivileged user namespaces.
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== "linux") return;
  const exe = context.packager.executableName || "safekeepbooks";
  const dir = context.appOutDir;
  const source = path.join(dir, exe);
  const binary = path.join(dir, `${exe}.bin`);
  await fs.promises.rename(source, binary);
  const wrapper = await fs.promises.readFile(path.join(__dirname, "safekeepbooks-launch.sh"), "utf8");
  const script = wrapper.replace('BIN="$HERE/safekeepbooks.bin"', `BIN="$HERE/${exe}.bin"`);
  await fs.promises.writeFile(path.join(dir, exe), script, { mode: 0o755 });
};
