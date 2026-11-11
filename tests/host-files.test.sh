#!/usr/bin/env bash
# resolv.conf writes stay atomic when Ubuntu's resolver file is a symlink
# and several starts copy it at once.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=../runtime/host-files.sh
source "$ROOT/runtime/host-files.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/run/systemd/resolve" "$TMP/etc" "$TMP/data"
printf 'nameserver 127.0.0.53\noptions edns0 trust-ad\n' > "$TMP/run/systemd/resolve/stub-resolv.conf"
# Same shape as Ubuntu: /etc/resolv.conf -> ../run/systemd/resolve/stub-resolv.conf
ln -s ../run/systemd/resolve/stub-resolv.conf "$TMP/etc/resolv.conf"
# The shape that made cp fail: the data file is already a symlink.
ln -s "$TMP/run/systemd/resolve/stub-resolv.conf" "$TMP/data/resolv.conf"
export LOGICETHOS_RESOLV_SRC="$TMP/etc/resolv.conf"

pids=()
for _ in $(seq 1 24); do
  refresh_host_files "$TMP/data" &
  pids+=("$!")
done
for pid in "${pids[@]}"; do
  wait "$pid"
done

if [[ -L "$TMP/data/resolv.conf" || -L "$TMP/data/hosts" ]]; then
  echo "host files are still symlinks" >&2
  ls -l "$TMP/data/resolv.conf" "$TMP/data/hosts" >&2
  exit 1
fi
grep -q 'nameserver 127.0.0.53' "$TMP/data/resolv.conf"
grep -q 'mysecureerp' "$TMP/data/hosts"

# A second wave, with the regular files already in place.
pids=()
for _ in $(seq 1 24); do
  refresh_host_files "$TMP/data" &
  pids+=("$!")
done
for pid in "${pids[@]}"; do
  wait "$pid"
done
grep -q 'nameserver 127.0.0.53' "$TMP/data/resolv.conf"

# A second daemon must refuse while the first holds the data lock.
mkdir -p "$TMP/data/run" "$TMP/root/opt/logicethos" "$TMP/image/mariadb" "$TMP/image/valkey"
printf '%s\n' '{}' > "$TMP/root/opt/logicethos/framework.json"
exec 9>"$TMP/data/run/mariadb.lock"
flock 9
DATA="$TMP/data" ROOTFS="$TMP/root" IMAGE_DIR="$TMP/image" CMD=daemon BWRAP=/bin/true \
  "$ROOT/runtime/framework-supervise.sh" >"$TMP/out" 2>"$TMP/err" || code=$?
code="${code:-0}"
if [[ "$code" -eq 0 ]]; then
  echo "second daemon started" >&2
  cat "$TMP/err" >&2
  exit 1
fi
if ! grep -q 'already running' "$TMP/err"; then
  echo "second daemon did not report the lock" >&2
  cat "$TMP/err" >&2
  exit 1
fi

echo "host files stay regular under parallel writes"
