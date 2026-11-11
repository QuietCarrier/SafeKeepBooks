#!/bin/bash
# Start official MariaDB and Valkey images beside the ERPNext root, then the
# MySecureERP glue inside that root. The three trees stay unmodified.
set -euo pipefail

DATA="${DATA:?}"
ROOTFS="${ROOTFS:?}"
BWRAP="${BWRAP:-bwrap}"
IMAGE_DIR="${IMAGE_DIR:-$(dirname "$ROOTFS")}"
MARIA_ROOT="$IMAGE_DIR/mariadb"
VALKEY_ROOT="$IMAGE_DIR/valkey"
CMD="${CMD:-daemon}"

PIDS=()
mkdir -p "$DATA/run"
echo $$ > "$DATA/run/supervisor.pid"
cleanup() {
  local status=$?
  trap - EXIT TERM INT HUP
  local pid
  for pid in "${PIDS[@]:-}"; do
    kill -TERM "$pid" 2>/dev/null || true
  done
  # MariaDB needs more than a moment to finish a clean shutdown. Killing
  # it early is what makes the next start replay a crash recovery.
  local waited=0
  while [[ "$waited" -lt 10 ]]; do
    local alive=0
    for pid in "${PIDS[@]:-}"; do
      if kill -0 "$pid" 2>/dev/null; then
        alive=1
      fi
    done
    [[ "$alive" -eq 0 ]] && break
    sleep 1
    waited=$((waited + 1))
  done
  for pid in "${PIDS[@]:-}"; do
    kill -KILL "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
  rm -f "$DATA/run/supervisor.pid"
  exit "$status"
}
trap cleanup EXIT TERM INT HUP

enter() {
  local root="$1"
  shift
  "$BWRAP" \
    --unshare-user --uid 1000 --gid 0 \
    --unshare-uts --hostname localhost \
    --unshare-pid --unshare-ipc \
    --die-with-parent \
    --bind "$root" / \
    --bind "$DATA" /data \
    --ro-bind "$DATA/resolv.conf" /etc/resolv.conf \
    --proc /proc \
    --dev /dev \
    --tmpfs /tmp \
    --tmpfs /run \
    --tmpfs /dev/shm \
    --setenv LANG C.UTF-8 \
    --setenv LC_ALL C.UTF-8 \
    --chdir / \
    "$@"
}

enter_erp() {
  "$BWRAP" \
    --unshare-user --uid 1000 --gid 0 \
    --unshare-uts --hostname mysecureerp \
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
    --setenv PATH "/opt/logicethos/bin:/home/frappe/.nvm/current/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
    --setenv HOME /home/frappe \
    --setenv USER frappe \
    --setenv LOGNAME frappe \
    --setenv LANG C.UTF-8 \
    --setenv LC_ALL C.UTF-8 \
    --setenv TMPDIR /tmp \
    --setenv LOGICETHOS_DATA /data \
    --setenv LOGICETHOS_EXTERNAL_DATASTORES 1 \
    --chdir /home/frappe/frappe-bench \
    -- "$@"
}

mkdir -p "$DATA" "$DATA/logs" "$DATA/mariadb" "$DATA/redis" "$DATA/generated" "$DATA/secrets"
if [[ -r /etc/resolv.conf ]]; then
  cp /etc/resolv.conf "$DATA/resolv.conf"
else
  printf 'nameserver 1.1.1.1\n' > "$DATA/resolv.conf"
fi
printf '127.0.0.1 localhost mysecureerp\n::1 localhost\n' > "$DATA/hosts"

# A one-off command (site setup, backup) must use the MariaDB and Valkey
# already started by the daemon. Starting them again locks the same data
# directory, and this script's exit then kills whichever server won the lock.
if [[ "$CMD" == "exec" ]]; then
  # bench new-site looks for ./apps.txt inside the sites directory. The daemon
  # writes that file only after MariaDB is up, and setup used to start first.
  if [[ "${1:-}" == "setup" ]]; then
    enter_erp /opt/logicethos/entrypoint.sh prepare-sites
    for _ in $(seq 1 120); do
      if [[ -f "$DATA/secrets/client.cnf" ]] && enter "$MARIA_ROOT" mariadb-admin --defaults-extra-file=/data/secrets/client.cnf ping >/dev/null 2>&1; then
        break
      fi
      sleep 1
    done
  fi
  enter_erp /opt/logicethos/entrypoint.sh "$@"
  exit $?
fi

# One daemon owns the data directory. A second daemon refuses to start.
mkdir -p "$DATA/run"
exec 9>"$DATA/run/mariadb.lock"
if ! flock -n 9; then
  echo "MariaDB is already running for this data folder. Not starting another one." >&2
  exit 1
fi

# Render passwords and MariaDB/Valkey config with the glue inside ERPNext.
enter_erp /opt/logicethos/entrypoint.sh render >/dev/null

# The official MariaDB image has no frappe user. Drop that directive and run
# as the mapped uid instead of asking the server to setuid.
grep -v '^user = ' "$DATA/generated/mariadb.cnf" > "$DATA/generated/mariadb-framework.cnf"

if [[ ! -d "$DATA/mariadb/mysql" ]]; then
  enter "$MARIA_ROOT" /bin/sh -c 'mkdir -p /run/mysqld /data/mariadb && mariadb-install-db --basedir=/usr --defaults-file=/data/generated/mariadb-framework.cnf --auth-root-authentication-method=normal --skip-test-db --force'
fi

INIT_ARGS=()
if [[ ! -f "$DATA/secrets/mariadb-password-set" ]]; then
  INIT_ARGS+=(--init-file=/data/secrets/init.sql)
fi

# /run is a fresh tmpfs in each sandbox, so the socket directory has to be
# created in the same sandbox as mariadbd.
enter "$MARIA_ROOT" /bin/sh -c 'mkdir -p /run/mysqld && exec mariadbd --defaults-file=/data/generated/mariadb-framework.cnf "$@"' sh "${INIT_ARGS[@]}" \
  >>"$DATA/logs/mariadb.log" 2>&1 &
PIDS+=($!)

enter "$VALKEY_ROOT" valkey-server /data/generated/redis.conf \
  >>"$DATA/logs/valkey.log" 2>&1 &
PIDS+=($!)

for _ in $(seq 1 90); do
  if enter "$MARIA_ROOT" mariadb-admin --defaults-extra-file=/data/secrets/client.cnf ping >/dev/null 2>&1; then
    touch "$DATA/secrets/mariadb-password-set"
    break
  fi
  sleep 1
done

if [[ "$CMD" == "exec" ]]; then
  enter_erp /opt/logicethos/entrypoint.sh "$@"
  exit $?
fi

enter_erp /opt/logicethos/entrypoint.sh daemon &
ERP_PID=$!
PIDS+=($ERP_PID)
wait "$ERP_PID"
