#!/bin/bash
# Logic Ethos appliance supervisor.
# Runs as the frappe user (uid 1000). The desktop launcher maps the signed-in
# OS user onto that account with bubblewrap, WSL, or a Lima VM. Do not run as root:
# bench refuses, and a root MariaDB datadir would not match the desktop user.
set -euo pipefail

DATA="${LOGICETHOS_DATA:-/data}"
BENCH="/home/frappe/frappe-bench"
SITES="$DATA/sites"
EDITION="/opt/logicethos/edition.json"
export LOGICETHOS_DATA="$DATA"
export HOME=/home/frappe
export USER=frappe
export LOGNAME=frappe
export LANG=C.UTF-8
export LC_ALL=C.UTF-8
export PATH="/home/frappe/.nvm/current/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export FRAPPE_BENCH_ROOT="$BENCH"
cd "$BENCH"

mkdir -p "$DATA/logs" "$DATA/secrets" "$DATA/run" "$DATA/mariadb" "$DATA/redis" \
  "$DATA/generated" "$SITES" /run/mysqld /tmp/nginx-body /tmp/nginx-proxy
# Frappe opens ../logs relative to the bench directory, which is $HOME/logs.
if [[ ! -e /home/frappe/logs ]]; then
  ln -s /data/logs /home/frappe/logs
fi

log() {
  printf '%s %s\n' "$(date -Is)" "$*" | tee -a "$DATA/logs/entrypoint.log"
}

if [[ "$(id -u)" -eq 0 ]]; then
  log "refusing to run as root; start this as the frappe user"
  exit 1
fi

pick_bin() {
  local candidate
  for candidate in "$@"; do
    if command -v "$candidate" >/dev/null 2>&1; then
      command -v "$candidate"
      return 0
    fi
  done
  return 1
}

rotate_log() {
  local file="$1"
  if [[ -f "$file" ]] && [[ "$(stat -c %s "$file")" -gt 20000000 ]]; then
    mv "$file" "$file.1"
  fi
}

for existing in "$DATA"/logs/*.log; do
  [[ -e "$existing" ]] || continue
  rotate_log "$existing"
done

CMD="${1:-daemon}"
shift || true

py() {
  python3 /opt/logicethos/appliance.py --data "$DATA" --edition "$EDITION" "$@"
}

load_env() {
  # shellcheck disable=SC1090
  eval "$(py render)"
}

shutdown_requested() {
  [[ -f "$DATA/shutdown.requested" ]]
}

stop_children() {
  local kind
  for kind in nginx gunicorn socketio worker schedule; do
    if [[ -f "$DATA/run/${kind}.child" ]]; then
      kill "$(cat "$DATA/run/${kind}.child")" 2>/dev/null || true
    fi
  done
}

graceful_datastores() {
  if [[ -f "$DATA/secrets/client.cnf" ]]; then
    mariadb-admin --defaults-extra-file="$DATA/secrets/client.cnf" shutdown || true
  fi
  if [[ -n "${REDIS_CLI:-}" && -n "${REDIS_PORT:-}" ]]; then
    REDISCLI_AUTH="${REDIS_PASSWORD:-}" "$REDIS_CLI" -h 127.0.0.1 -p "$REDIS_PORT" shutdown || true
  fi
}

STOPPING=0
shutdown_now() {
  if [[ "$STOPPING" -eq 1 ]]; then
    return
  fi
  STOPPING=1
  touch "$DATA/shutdown.requested"
  log "shutting down"
  py write-state --phase stopping --message "Closing MariaDB" || true
  stop_children
  sleep 1
  graceful_datastores
  sleep 2
  local kind
  for kind in mariadb redis nginx gunicorn socketio worker schedule; do
    if [[ -f "$DATA/run/${kind}.child" ]]; then
      kill "$(cat "$DATA/run/${kind}.child")" 2>/dev/null || true
    fi
    if [[ -f "$DATA/run/${kind}.pid" ]]; then
      kill "$(cat "$DATA/run/${kind}.pid")" 2>/dev/null || true
    fi
  done
  wait || true
  py write-state --phase stopped --message "Stopped" || true
  exit 0
}

trap shutdown_now TERM INT

start_service() {
  local name="$1"
  shift
  (
    cd "$BENCH"
    while [[ ! -f "$DATA/shutdown.requested" ]]; do
      log "starting $name"
      "$@" >>"$DATA/logs/${name}.log" 2>&1 &
      echo $! >"$DATA/run/${name}.child"
      wait "$(cat "$DATA/run/${name}.child")" || true
      [[ -f "$DATA/shutdown.requested" ]] && exit 0
      sleep 2
    done
  ) &
  echo $! >"$DATA/run/${name}.pid"
}

wait_for_mariadb() {
  local attempt
  for attempt in $(seq 1 90); do
    if mariadb-admin --defaults-extra-file="$DATA/secrets/client.cnf" ping >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  return 1
}

init_and_start_datastores() {
  if [[ "${LOGICETHOS_EXTERNAL_DATASTORES:-}" == "1" ]]; then
    log "using the official MariaDB and Valkey images started beside this root"
    if ! wait_for_mariadb; then
      log "MariaDB did not accept connections"
      py write-state --phase error --message "MariaDB did not start. See logs/mariadb.log in the data folder."
      return 1
    fi
    python3 - "$REDIS_PORT" <<'PY'
import socket, sys, time
port = int(sys.argv[1])
for _ in range(60):
    try:
        sock = socket.create_connection(("127.0.0.1", port), 1)
    except OSError:
        time.sleep(0.5)
        continue
    sock.close()
    raise SystemExit(0)
raise SystemExit("Valkey did not open its port")
PY
    log "MariaDB and Valkey are up"
    return 0
  fi
  MARIADBD="$(pick_bin mariadbd mysqld)"
  MARIADB_INSTALL="$(pick_bin mariadb-install-db mysql_install_db)"
  REDIS_BIN="$(pick_bin valkey-server redis-server)"
  REDIS_CLI="$(pick_bin valkey-cli redis-cli)"
  export REDIS_CLI
  log "mariadb=$MARIADBD redis=$REDIS_BIN"

  if [[ ! -d "$DATA/mariadb/mysql" ]]; then
    log "initialising a new MariaDB data directory"
    rm -rf "$DATA/mariadb"
    mkdir -p "$DATA/mariadb"
    "$MARIADB_INSTALL" --defaults-file="$DATA/generated/mariadb.cnf" --auth-root-authentication-method=normal --skip-test-db
    rm -f "$DATA/secrets/mariadb-password-set"
  fi

  local -a init_args=()
  if [[ ! -f "$DATA/secrets/mariadb-password-set" ]]; then
    init_args+=(--init-file="$DATA/secrets/init.sql")
    log "setting the MariaDB root password on first start"
  fi
  start_service mariadb "$MARIADBD" --defaults-file="$DATA/generated/mariadb.cnf" "${init_args[@]}"
  start_service redis "$REDIS_BIN" "$DATA/generated/redis.conf"

  if ! wait_for_mariadb; then
    log "MariaDB did not accept connections"
    if [[ -f "$DATA/logs/mariadb.log" ]]; then
      tail -n 40 "$DATA/logs/mariadb.log" | tee -a "$DATA/logs/entrypoint.log" || true
    fi
    py write-state --phase error --message "MariaDB did not start. See logs/mariadb.log in the data folder."
    return 1
  fi
  touch "$DATA/secrets/mariadb-password-set"
  rm -f "$DATA/secrets/init.sql"
  log "MariaDB and Valkey are up"
}

wait_for_site() {
  local site="$1"
  while ! shutdown_requested; do
    if [[ -f "$SITES/$site/site_config.json" && ! -d "$DATA/setup.lock" ]]; then
      return 0
    fi
    if [[ -d "$DATA/setup.lock" ]]; then
      py write-state --phase creating-site --message "Create ERPNext administrator. This takes a few minutes and only happens once." || true
    elif [[ -f "$DATA/setup-failed" ]]; then
      py write-state --phase error --message "$(cat "$DATA/setup-failed")" || true
    else
      py write-state --phase needs-setup --message "Create ERPNext administrator." || true
    fi
    sleep 1
  done
  return 1
}

run_daemon() {
  py write-state --phase starting --message "Starting the database"
  load_env
  py prepare-sites
  if ! init_and_start_datastores; then
    # Stay up so the window can show the error and the user can quit cleanly.
    while ! shutdown_requested; do sleep 1; done
    shutdown_now
  fi
  local site="${SITE_NAME:-frontend}"
  if ! wait_for_site "$site"; then
    shutdown_now
  fi
  if shutdown_requested; then
    shutdown_now
  fi
  if ! py migrate-if-needed; then
    log "migration failed; database is still running so the error can be read"
    while ! shutdown_requested; do sleep 2; done
    shutdown_now
  fi
  py seed-backup || true
  rm -f /run/socketio.sock
  local node_bin
  node_bin="$(pick_bin node)"
  start_service gunicorn "$BENCH/env/bin/gunicorn" \
    --chdir "$SITES" \
    --bind "127.0.0.1:${GUNICORN_PORT}" \
    --workers "${GUNICORN_WORKERS}" \
    --threads "${GUNICORN_THREADS}" \
    --worker-class gthread \
    --worker-tmp-dir /dev/shm \
    --timeout 120 \
    --graceful-timeout 20 \
    frappe.app:application
  start_service socketio "$node_bin" "$BENCH/apps/frappe/socketio.js"
  start_service worker bench worker
  start_service schedule bench schedule
  start_service nginx nginx -c "$DATA/generated/nginx.conf"

  local attempt
  local up=0
  for attempt in $(seq 1 60); do
    if curl -sf -o /dev/null "http://127.0.0.1:${WEB_PORT}/api/method/ping"; then
      up=1
      break
    fi
    sleep 1
  done
  if [[ "$up" -ne 1 ]]; then
    log "web server did not answer ping"
    tail -n 30 "$DATA/logs/nginx-error.log" "$DATA/logs/gunicorn.log" 2>/dev/null | tee -a "$DATA/logs/entrypoint.log" || true
    py write-state --phase error --message "ERPNext did not open its web port. See logs/gunicorn.log in the data folder."
  else
    log "ERPNext is answering on ${WEB_URL}"
    py write-state --phase running --message "Running"
  fi
  while ! shutdown_requested; do
    py touch-state || true
    sleep 2
  done
  shutdown_now
}

case "$CMD" in
  daemon)
    run_daemon
    ;;
  setup)
    load_env
    py prepare-sites
    if ! wait_for_mariadb; then
      log "MariaDB did not accept connections before site setup"
      exit 1
    fi
    py setup
    ;;
  backup|migrate-if-needed|render|prepare-sites|seed-backup)
    load_env
    py "$CMD"
    ;;
  *)
    log "unknown command $CMD"
    exit 2
    ;;
esac
