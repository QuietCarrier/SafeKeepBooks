"""Per-customer gocryptfs volume.

gocryptfs is a directory, not a pre-sized block device, so one customer's
files can grow without carving the NVMe into 100 LUKS partitions. The
passphrase is the per-customer key. Deleting it makes the ciphertext
permanently unreadable without touching any other customer.
"""

from __future__ import annotations

import subprocess
from pathlib import Path


class VolumeError(RuntimeError):
    pass


def _run(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(args, check=False, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)


def init_volume(cipher: Path, passphrase_file: Path) -> None:
    cipher.mkdir(parents=True, exist_ok=True)
    if (cipher / "gocryptfs.conf").exists():
        return
    result = _run(["sudo", "gocryptfs", "-init", "-passfile", str(passphrase_file), "-q", str(cipher)])
    if result.returncode != 0:
        raise VolumeError(result.stdout.strip() or "gocryptfs -init failed")


def mount_volume(cipher: Path, plain: Path, passphrase_file: Path) -> None:
    plain.mkdir(parents=True, exist_ok=True)
    if is_mounted(plain):
        return
    result = _run(
        [
            "sudo",
            "gocryptfs",
            "-passfile",
            str(passphrase_file),
            "-allow_other",
            "-q",
            str(cipher),
            str(plain),
        ]
    )
    if result.returncode != 0:
        raise VolumeError(result.stdout.strip() or "gocryptfs mount failed")


def unmount_volume(plain: Path) -> None:
    if not is_mounted(plain):
        return
    result = _run(["sudo", "umount", str(plain)])
    if result.returncode != 0:
        fuse = _run(["sudo", "fusermount3", "-u", str(plain)])
        if fuse.returncode != 0:
            raise VolumeError((result.stdout or fuse.stdout or "umount failed").strip())


def is_mounted(plain: Path) -> bool:
    result = _run(["findmnt", "-n", "-T", str(plain)])
    if result.returncode != 0:
        return False
    target = str(plain.resolve())
    return target in result.stdout or str(plain) in result.stdout


def ciphertext_contains(cipher: Path, needle: str) -> bool:
    result = _run(["sudo", "grep", "-R", "-a", "-l", needle, str(cipher)])
    return result.returncode == 0
