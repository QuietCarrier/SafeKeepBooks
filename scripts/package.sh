#!/usr/bin/env bash
# Package the desktop shell. On Linux this also builds a .deb, an AppImage,
# and a tarball installer that carries the runtime rootfs.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
EDITION="${1:-$ROOT/editions/logic-ethos-uk.json}"
if [[ "$EDITION" != /* ]]; then
  EDITION="$ROOT/$EDITION"
fi
cd "$ROOT/desktop"
mkdir -p resources
cp "$EDITION" resources/edition.json

if [[ ! -d node_modules/electron ]]; then
  npm install --save-dev electron electron-builder
fi

case "$(uname -s)" in
  Linux)
    npx electron-builder --linux dir deb AppImage --config electron-builder.yml
    STAGE="$ROOT/dist/safekeepbooks-linux-installer"
    rm -rf "$STAGE"
    mkdir -p "$STAGE"
    cp -a "$ROOT/dist/linux-unpacked" "$STAGE/app"
    cp "$ROOT/scripts/install-linux.sh" "$STAGE/install-linux.sh"
    cp "$EDITION" "$STAGE/edition.json"
    if [[ -f "$ROOT/desktop/assets/icon.png" ]]; then
      cp "$ROOT/desktop/assets/icon.png" "$STAGE/safekeepbooks.png"
    fi
    chmod +x "$STAGE/install-linux.sh"
    # The customer tarball carries the compressed runtime. A checkout of the
    # extracted rootfs is enough locally; CI has only the archive.
    if [[ -d "$ROOT/build/rootfs" || -f "$ROOT/build/logicethos-runtime.tar.zst" || -f "$ROOT/build/logicethos-runtime.tar" ]]; then
      mkdir -p "$STAGE/runtime"
      # The installer keeps the rootfs as a tar so unpacking the installer is one stream.
      if [[ -f "$ROOT/build/logicethos-runtime.tar.zst" ]]; then
        cp "$ROOT/build/logicethos-runtime.tar.zst" "$STAGE/runtime/logicethos-runtime.tar.zst"
      elif [[ -f "$ROOT/build/logicethos-runtime.tar" ]]; then
        cp "$ROOT/build/logicethos-runtime.tar" "$STAGE/runtime/logicethos-runtime.tar"
      fi
    fi
    tar -C "$ROOT/dist" -cf - safekeepbooks-linux-installer | zstd -T0 -3 -f -o "$ROOT/dist/SafeKeepBooks-linux-x64-installer.tar.zst"
    echo "Linux installer: $ROOT/dist/SafeKeepBooks-linux-x64-installer.tar.zst"
    ;;
  Darwin)
    npx electron-builder --mac dmg --config electron-builder.yml
    ;;
  MINGW*|MSYS*|CYGWIN*)
    npx electron-builder --win nsis msi --config electron-builder.yml
    ;;
  *)
    echo "Unsupported OS $(uname -s)" >&2
    exit 1
    ;;
esac
