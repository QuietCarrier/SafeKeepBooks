#!/bin/bash
# Copy the host resolver files into the data folder.
# Ubuntu's /etc/resolv.conf is a symlink to systemd-resolved's stub.
# A plain cp of that symlink races: two starts (the database daemon and the
# site-setup command) both create the destination, and one fails with
# "File exists", which aborts the runtime. Write a temp file and rename it.

refresh_host_files() {
  local data="$1"
  local src="${LOGICETHOS_RESOLV_SRC:-/etc/resolv.conf}"
  mkdir -p "$data"
  local tmp
  tmp="$(mktemp "$data/resolv.conf.tmp.XXXXXX")"
  if [[ -r "$src" ]]; then
    # cat follows the symlink and copies the stub's text.
    cat "$src" > "$tmp" || { rm -f "$tmp"; return 1; }
  else
    printf 'nameserver 1.1.1.1\n' > "$tmp"
  fi
  chmod 644 "$tmp"
  mv -f "$tmp" "$data/resolv.conf"
  tmp="$(mktemp "$data/hosts.tmp.XXXXXX")"
  printf '127.0.0.1 localhost mysecureerp\n::1 localhost\n' > "$tmp"
  chmod 644 "$tmp"
  mv -f "$tmp" "$data/hosts"
}

# bwrap follows a symlink when asked to mount over it. The image ships
# /etc/resolv.conf as a symlink, so replace that directory entry with a
# regular file before the mount. Rename, so two starts do not fail.
ensure_regular_file() {
  local path="$1"
  if [[ -e "$path" && ! -L "$path" ]]; then
    return 0
  fi
  local dir tmp
  dir="$(dirname "$path")"
  mkdir -p "$dir"
  tmp="$(mktemp "$dir/.$(basename "$path").XXXXXX")"
  : > "$tmp"
  mv -f "$tmp" "$path"
}
