#!/bin/bash
# Run a binary from an unpacked upstream image without copying it into the
# ERPNext root. The dynamic linker and libraries come from that image.
set -euo pipefail

ROOT="${1:?image root}"
BIN="${2:?binary path}"
shift 2

if [[ ! -e "$ROOT$BIN" ]]; then
  echo "Upstream binary is missing: $ROOT$BIN" >&2
  exit 1
fi

INTERP="$(python3 - "$ROOT$BIN" <<'PY'
import struct, sys
path = sys.argv[1]
with open(path, "rb") as handle:
    data = handle.read(65536)
if data[:4] != b"\x7fELF":
    sys.exit(0)
elf_class = data[4]
if elf_class == 2:
    phoff, phentsize, phnum = struct.unpack_from("<QHH", data, 32)
    def fields(off):
        p_type = struct.unpack_from("<I", data, off)[0]
        p_offset = struct.unpack_from("<Q", data, off + 8)[0]
        p_filesz = struct.unpack_from("<Q", data, off + 32)[0]
        return p_type, p_offset, p_filesz
elif elf_class == 1:
    phoff, phentsize, phnum = struct.unpack_from("<IHH", data, 28)
    def fields(off):
        p_type = struct.unpack_from("<I", data, off)[0]
        p_offset = struct.unpack_from("<I", data, off + 4)[0]
        p_filesz = struct.unpack_from("<I", data, off + 16)[0]
        return p_type, p_offset, p_filesz
else:
    sys.exit("unrecognised ELF")
for index in range(phnum):
    p_type, p_offset, p_filesz = fields(phoff + index * phentsize)
    if p_type == 3:
        sys.stdout.write(data[p_offset:p_offset + p_filesz].split(b"\x00", 1)[0].decode())
        break
PY
)"

if [[ -z "$INTERP" ]]; then
  exec "$ROOT$BIN" "$@"
fi

LIBPATH="$ROOT/lib/x86_64-linux-gnu:$ROOT/usr/lib/x86_64-linux-gnu:$ROOT/lib/aarch64-linux-gnu:$ROOT/usr/lib/aarch64-linux-gnu:$ROOT/lib64:$ROOT/usr/lib64:$ROOT/lib:$ROOT/usr/lib"
exec "$ROOT$INTERP" --library-path "$LIBPATH" "$ROOT$BIN" "$@"
