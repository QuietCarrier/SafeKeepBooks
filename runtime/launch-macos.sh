#!/bin/bash
# macOS launcher. Lima boots the same rootfs with Apple's Virtualization.framework
# (vz), which does not need an administrator password on macOS 13+.
# Docker Desktop is not used. This script is the customer entry point; it has
# not been executed on Apple hardware in CI.
set -euo pipefail

CMD="${1:-}"
shift || true
ROOTFS_TAR=""
DATA=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --rootfs-tar) ROOTFS_TAR="$2"; shift 2 ;;
    --data) DATA="$2"; shift 2 ;;
    --) shift; break ;;
    *) echo "Unknown argument $1" >&2; exit 2 ;;
  esac
done

LIMA="${LOGICETHOS_LIMA:-$(command -v limactl || true)}"
if [[ -z "$LIMA" ]]; then
  echo "limactl is not on PATH. The MySecureERP macOS app bundles it; a source checkout needs Lima installed." >&2
  exit 1
fi

NAME="MySecureERP"
if "$LIMA" list --format '{{.Name}}' | grep -qx "SafeKeepBooks"; then
  NAME="SafeKeepBooks"
fi
TEMPLATE="$(cd "$(dirname "$0")" && pwd)/lima.yaml.template"
WORK="${DATA:-$HOME/Library/Application Support/MySecureERP}"
mkdir -p "$WORK"
INSTANCE_YAML="$WORK/lima.yaml"
sed "s#__ROOTFS_TAR__#${ROOTFS_TAR}#g" "$TEMPLATE" > "$INSTANCE_YAML"

case "$CMD" in
  daemon)
    if ! "$LIMA" list --format '{{.Name}}' | grep -qx "$NAME"; then
      "$LIMA" create --name "$NAME" "$INSTANCE_YAML"
    fi
    "$LIMA" start "$NAME"
    # The instance's provision script is the appliance entrypoint.
    "$LIMA" shell "$NAME" -- sudo -u frappe /usr/bin/tini -- /opt/logicethos/entrypoint.sh daemon
    ;;
  exec)
    "$LIMA" shell "$NAME" -- sudo -u frappe /usr/bin/tini -- /opt/logicethos/entrypoint.sh "$@"
    ;;
  stop)
    "$LIMA" shell "$NAME" -- sudo -u frappe touch /data/shutdown.requested || true
    ;;
  *)
    echo "Usage: launch-macos.sh daemon|exec|stop --rootfs-tar FILE --data DIR" >&2
    exit 2
    ;;
esac
