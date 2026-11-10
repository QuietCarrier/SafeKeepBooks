#!/usr/bin/env bash
# Install Logic Ethos ERP for the current user. No root, no Docker.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="${LOGICETHOS_PREFIX:-${XDG_DATA_HOME:-$HOME/.local}/lib/logicethos-erp}"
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

NAME="Logic Ethos ERP"
if [[ -f "$EDITION" ]]; then
  NAME="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["productName"])' "$EDITION")"
fi

cat > "$BIN_DIR/logicethos-erp" <<EOF
#!/bin/sh
export LOGICETHOS_ROOTFS="$DEST/rootfs"
export LOGICETHOS_EDITION="$DEST/edition.json"
exec "$DEST/app/logicethos-erp" "\$@"
EOF
chmod +x "$BIN_DIR/logicethos-erp"
if [[ -f "$EDITION" ]]; then
  cp "$EDITION" "$DEST/edition.json"
fi

cat > "$APP_DIR/logicethos-erp.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=$NAME
Comment=Accounts, stock and operations
Exec=$BIN_DIR/logicethos-erp
Terminal=false
Categories=Office;
StartupWMClass=logicethos-erp
EOF

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
fi

echo "Installed $NAME"
echo "Start it from your app menu, or run: $BIN_DIR/logicethos-erp"
echo "Company data is kept in \${XDG_DATA_HOME:-\$HOME/.local/share}/logicethos-erp and is not replaced by this installer."
