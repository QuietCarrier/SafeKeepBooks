"""A small hub CA. Each laptop gets a server certificate; each replica a client one."""

from __future__ import annotations

import subprocess
from pathlib import Path


def _openssl(args: list[str]) -> None:
    result = subprocess.run(["openssl", *args], check=False, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if result.returncode != 0:
        raise RuntimeError(result.stdout.strip() or "openssl failed")


def ensure_ca(hub: Path) -> tuple[Path, Path]:
    ca_key = hub / "ca.key"
    ca_pem = hub / "ca.pem"
    if ca_key.is_file() and ca_pem.is_file():
        return ca_key, ca_pem
    hub.mkdir(parents=True, exist_ok=True)
    _openssl(
        [
            "req",
            "-new",
            "-x509",
            "-nodes",
            "-days",
            "3650",
            "-subj",
            "/CN=Logic Ethos Hub CA",
            "-keyout",
            str(ca_key),
            "-out",
            str(ca_pem),
        ]
    )
    ca_key.chmod(0o600)
    return ca_key, ca_pem


def issue_cert(ca_key: Path, ca_pem: Path, common_name: str, out_key: Path, out_pem: Path, *, server: bool) -> None:
    out_key.parent.mkdir(parents=True, exist_ok=True)
    csr = out_pem.with_suffix(".csr")
    ext = out_pem.with_suffix(".ext")
    san = "subjectAltName=IP:127.0.0.1,DNS:localhost"
    usage = "extendedKeyUsage=serverAuth" if server else "extendedKeyUsage=clientAuth"
    ext.write_text(f"{san}\n{usage}\nbasicConstraints=CA:FALSE\n")
    _openssl(["req", "-new", "-nodes", "-subj", f"/CN={common_name}", "-keyout", str(out_key), "-out", str(csr)])
    _openssl(
        [
            "x509",
            "-req",
            "-in",
            str(csr),
            "-CA",
            str(ca_pem),
            "-CAkey",
            str(ca_key),
            "-CAcreateserial",
            "-days",
            "825",
            "-extfile",
            str(ext),
            "-out",
            str(out_pem),
        ]
    )
    out_key.chmod(0o600)
    csr.unlink(missing_ok=True)
    ext.unlink(missing_ok=True)
