#!/usr/bin/env bash
# A setup/backup command must not start a second MariaDB on the data directory.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/image/mariadb" "$TMP/image/valkey" "$TMP/root/opt/logicethos" "$TMP/data/secrets"
printf '%s\n' '[client]' > "$TMP/data/secrets/client.cnf"
printf '%s\n' '{}' > "$TMP/root/opt/logicethos/framework.json"
printf '%s\n' '#!/bin/sh' 'printf "%s\n" "$*" >> "$RECORD"' 'exit 0' > "$TMP/bwrap"
chmod +x "$TMP/bwrap"

RECORD="$TMP/record"
export RECORD
DATA="$TMP/data" ROOTFS="$TMP/root" IMAGE_DIR="$TMP/image" CMD=exec BWRAP="$TMP/bwrap" \
  "$ROOT/runtime/framework-supervise.sh" setup

if grep -q mariadbd "$RECORD"; then
  echo "exec started mariadbd" >&2
  cat "$RECORD" >&2
  exit 1
fi
if ! grep -q 'entrypoint.sh setup' "$RECORD"; then
  echo "exec did not run the setup command" >&2
  cat "$RECORD" >&2
  exit 1
fi
prepare_line="$(grep -n 'entrypoint.sh prepare-sites' "$RECORD" | head -n 1 | cut -d: -f1)"
setup_line="$(grep -n 'entrypoint.sh setup' "$RECORD" | head -n 1 | cut -d: -f1)"
if [[ -z "$prepare_line" || -z "$setup_line" || "$prepare_line" -ge "$setup_line" ]]; then
  echo "setup did not prepare sites before bench" >&2
  cat "$RECORD" >&2
  exit 1
fi

echo "exec does not start MariaDB"
