#!/bin/bash
# Start the appliance rootfs without Docker, systemd, or root.
# The signed-in user is mapped to uid 1000 (frappe) inside the rootfs.
set -euo pipefail

ROOTFS=""
DATA=""
CMD=""

usage() {
  echo "Usage: launch-linux.sh daemon|exec --rootfs DIR --data DIR [-- command...]" >&2
  exit 2
}

if [[ $# -lt 1 ]]; then
  usage
fi
CMD="$1"
shift

while [[ $# -gt 0 ]]; do
  case "$1" in
    --rootfs) ROOTFS="$2"; shift 2 ;;
    --data) DATA="$2"; shift 2 ;;
    --) shift; break ;;
    *) echo "Unknown argument $1" >&2; usage ;;
  esac
done

if [[ -z "$ROOTFS" || -z "$DATA" ]]; then
  usage
fi
if [[ ! -x "$ROOTFS/opt/logicethos/entrypoint.sh" && ! -f "$ROOTFS/opt/logicethos/entrypoint.sh" ]]; then
  echo "Runtime is incomplete: $ROOTFS" >&2
  exit 1
fi

HERE="$(cd "$(dirname "$0")" && pwd)"
BWRAP="${LOGICETHOS_BWRAP:-}"
# The .deb installs a private copy next to the app and an AppArmor profile
# for that path only. Prefer it over the system binary.
if [[ -z "$BWRAP" && -x "$HERE/../bwrap" ]]; then
  BWRAP="$HERE/../bwrap"
elif [[ -z "$BWRAP" && -x "$HERE/bwrap" ]]; then
  BWRAP="$HERE/bwrap"
elif [[ -z "$BWRAP" ]]; then
  BWRAP="$(command -v bwrap || true)"
fi
if [[ -z "$BWRAP" ]]; then
  echo "bubblewrap (bwrap) is required. Install the bubblewrap package, or use the SafeKeepBooks .deb which depends on it." >&2
  exit 1
fi
BWRAP="$(readlink -f "$BWRAP")"

bwrap_works() {
  "$1" --unshare-user --uid 1000 --gid 0 --ro-bind / / -- /bin/true >/dev/null 2>&1
}

if ! bwrap_works "$BWRAP"; then
  mkdir -p "$DATA"
  PRIVATE="$DATA/bwrap"
  if [[ -x "$(command -v bwrap || true)" && ! -x "$PRIVATE" ]]; then
    cp -a "$(command -v bwrap)" "$PRIVATE" 2>/dev/null || true
    chmod 755 "$PRIVATE" 2>/dev/null || true
  fi
  if [[ -x "$PRIVATE" ]] && bwrap_works "$PRIVATE"; then
    BWRAP="$PRIVATE"
  else
    NOTICE="$HERE/userns-restricted.txt"
    if [[ -f "$NOTICE" ]]; then
      cat "$NOTICE" >&2
    fi
    cat >&2 <<EOF

bubblewrap could not create a user namespace ($BWRAP).
Ubuntu 24.04 and later refuse that for programs without an AppArmor profile.

The .deb is the simplest fix. It allows user namespaces only for
/opt/SafeKeepBooks/safekeepbooks and /opt/SafeKeepBooks/bwrap.

To allow this AppImage's private bubblewrap instead, an administrator can write
/etc/apparmor.d/safekeepbooks-bwrap containing:

abi <abi/4.0>,
include <tunables/global>

profile safekeepbooks-bwrap $PRIVATE flags=(unconfined) {
  userns,
}

and then run: sudo apparmor_parser -r /etc/apparmor.d/safekeepbooks-bwrap
EOF
    exit 1
  fi
fi

mkdir -p "$DATA" "$ROOTFS/data" "$ROOTFS/run" "$ROOTFS/tmp" "$ROOTFS/dev" "$ROOTFS/proc"
if [[ -L "$ROOTFS/etc/resolv.conf" || ! -e "$ROOTFS/etc/resolv.conf" ]]; then
  rm -f "$ROOTFS/etc/resolv.conf"
  : > "$ROOTFS/etc/resolv.conf"
fi
if [[ -L "$ROOTFS/etc/hosts" || ! -e "$ROOTFS/etc/hosts" ]]; then
  rm -f "$ROOTFS/etc/hosts"
  : > "$ROOTFS/etc/hosts"
fi
if [[ -r /etc/resolv.conf ]]; then
  cp /etc/resolv.conf "$DATA/resolv.conf"
else
  printf 'nameserver 1.1.1.1\n' > "$DATA/resolv.conf"
fi
printf '127.0.0.1 localhost safekeepbooks\n::1 localhost\n' > "$DATA/hosts"

enter() {
  exec "$BWRAP" \
    --unshare-user --uid 1000 --gid 0 \
    --unshare-uts --hostname safekeepbooks \
    --unshare-pid --unshare-ipc \
    --die-with-parent \
    --bind "$ROOTFS" / \
    --bind "$DATA" /data \
    --proc /proc \
    --dev /dev \
    --tmpfs /tmp \
    --tmpfs /run \
    --tmpfs /dev/shm \
    --ro-bind "$DATA/resolv.conf" /etc/resolv.conf \
    --ro-bind "$DATA/hosts" /etc/hosts \
    --setenv PATH "/home/frappe/.nvm/current/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
    --setenv HOME /home/frappe \
    --setenv USER frappe \
    --setenv LOGNAME frappe \
    --setenv LANG C.UTF-8 \
    --setenv LC_ALL C.UTF-8 \
    --setenv TMPDIR /tmp \
    --setenv LOGICETHOS_DATA /data \
    --chdir /home/frappe/frappe-bench \
    -- /usr/bin/tini -- /opt/logicethos/entrypoint.sh "$@"
}

IMAGE_DIR="$(dirname "$ROOTFS")"
if [[ -d "$IMAGE_DIR/mariadb" && -d "$IMAGE_DIR/valkey" && -f "$ROOTFS/opt/logicethos/framework.json" ]]; then
  export ROOTFS DATA CMD BWRAP IMAGE_DIR
  exec "$HERE/framework-supervise.sh" "$@"
fi

case "$CMD" in
  daemon)
    enter daemon
    ;;
  exec)
    if [[ $# -lt 1 ]]; then
      echo "exec needs a command" >&2
      exit 2
    fi
    enter "$@"
    ;;
  *)
    usage
    ;;
esac
