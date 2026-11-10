#!/usr/bin/env bash
# Install SafeKeepBooks for the current user. No root, no Docker.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="${LOGICETHOS_PREFIX:-$HOME/.local/lib/safekeepbooks}"
BIN_DIR="${HOME}/.local/bin"
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
EDITION="$HERE/edition.json"

mkdir -p "$DEST" "$BIN_DIR" "$APP_DIR"
rm -rf "$DEST/app"
cp -a "$HERE/app" "$DEST/app"
if [[ -f "$HERE/runtime/logicethos-runtime.tar.zst" ]]; then
  rm -rf "$DEST/rootfs"
  mkdir -p "$DEST/rootfs"
  tar -C "$DEST/rootfs" --zstd -xf "$HERE/runtime/logicethos-runtime.tar.zst"
elif [[ -f "$HERE/runtime/logicethos-runtime.tar" ]]; then
  rm -rf "$DEST/rootfs"
  mkdir -p "$DEST/rootfs"
  tar -C "$DEST/rootfs" -xf "$HERE/runtime/logicethos-runtime.tar"
fi

NAME="SafeKeepBooks"
if [[ -f "$EDITION" ]]; then
  NAME="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["productName"])' "$EDITION")"
fi

cat > "$BIN_DIR/safekeepbooks" <<EOF
#!/bin/sh
export LOGICETHOS_ROOTFS="$DEST/rootfs"
export LOGICETHOS_EDITION="$DEST/edition.json"
exec "$DEST/app/safekeepbooks" "\$@"
EOF
chmod +x "$BIN_DIR/safekeepbooks"
if [[ -f "$EDITION" ]]; then
  cp "$EDITION" "$DEST/edition.json"
fi
if [[ -f "$HERE/safekeepbooks.png" ]]; then
  mkdir -p "${XDG_DATA_HOME:-$HOME/.local/share}/icons"
  cp "$HERE/safekeepbooks.png" "$DEST/safekeepbooks.png"
fi

cat > "$APP_DIR/safekeepbooks.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=$NAME
Comment=SafeKeepBooks, built on ERPNext
Exec=$BIN_DIR/safekeepbooks
Icon=$DEST/safekeepbooks.png
Terminal=false
Categories=Office;
StartupWMClass=safekeepbooks
EOF

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
fi

echo "Installed $NAME"
echo "Start it from your app menu, or run: $BIN_DIR/safekeepbooks"
echo "The program is in $DEST"
echo "Company data is kept in \${XDG_DATA_HOME:-\$HOME/.local/share}/safekeepbooks and is not replaced by this installer."
