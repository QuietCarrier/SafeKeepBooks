#!/bin/bash
# Starts the Electron binary. On Ubuntu 24.04 and later, unprivileged user
# namespaces are refused unless the program has an AppArmor profile that
# allows them. The .deb installs that profile. An AppImage cannot, so this
# wrapper reruns Electron with --no-sandbox only in that case.
set -euo pipefail

HERE="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
BIN="$HERE/safekeepbooks.bin"

userns_works() {
  unshare --user --map-root-user true >/dev/null 2>&1
}

if [[ "${LOGICETHOS_SANDBOX_REEXEC:-}" != "1" ]] && ! userns_works; then
  export LOGICETHOS_SANDBOX_REEXEC=1
  export LOGICETHOS_USERNS_RESTRICTED=1
  exec "$0" "$@"
fi

if [[ "${LOGICETHOS_USERNS_RESTRICTED:-}" == "1" ]]; then
  case " $* " in
    *" --no-sandbox "*) exec "$BIN" "$@" ;;
    *) exec "$BIN" --no-sandbox "$@" ;;
  esac
fi

exec "$BIN" "$@"
