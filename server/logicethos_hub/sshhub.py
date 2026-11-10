"""One sshd for every customer. Each key may upload ciphertext for that customer only."""

from __future__ import annotations

import subprocess
from pathlib import Path

SHELL_PATH = Path(__file__).resolve().parents[1] / "customer_shell.py"


def ssh_dir(hub: Path) -> Path:
    return hub / "ssh"


def host_key_path(hub: Path) -> Path:
    return ssh_dir(hub) / "ssh_host_ed25519_key"


def ensure_host_key(hub: Path) -> Path:
    key = host_key_path(hub)
    if key.is_file():
        return key
    ssh_dir(hub).mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["ssh-keygen", "-t", "ed25519", "-f", str(key), "-N", "", "-q"],
        check=True,
    )
    key.chmod(0o600)
    return key


def known_hosts_line(hub: Path, host: str, port: int) -> str:
    pub = Path(str(host_key_path(hub)) + ".pub").read_text().strip().split()
    key_type, key_data = pub[0], pub[1]
    return f"[{host}]:{port} {key_type} {key_data}"


def write_sshd_config(hub: Path, port: int) -> Path:
    directory = ssh_dir(hub)
    directory.mkdir(parents=True, exist_ok=True)
    config = directory / "sshd_config"
    pid = directory / "sshd.pid"
    config.write_text(
        "\n".join(
            [
                f"Port {port}",
                "ListenAddress 127.0.0.1",
                f"HostKey {host_key_path(hub)}",
                f"PidFile {pid}",
                f"AuthorizedKeysFile {hub}/homes/%u/authorized_keys",
                "UsePAM no",
                "PasswordAuthentication yes",
                "KbdInteractiveAuthentication no",
                "PubkeyAuthentication yes",
                "PermitRootLogin no",
                "AllowTcpForwarding no",
                "GatewayPorts no",
                "X11Forwarding no",
                "AllowAgentForwarding no",
                "ClientAliveInterval 10",
                "ClientAliveCountMax 3",
                "UseDNS no",
                "StrictModes yes",
                "PidFile " + str(pid),
                f"LogLevel INFO",
                "",
            ]
        )
    )
    return config


def ensure_system_user(username: str, home: Path) -> None:
    subprocess.run(["sudo", "mkdir", "-p", str(home)], check=True)
    exists = subprocess.run(["id", username], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    if not exists:
        subprocess.run(
            [
                "sudo",
                "useradd",
                "--system",
                "--no-create-home",
                "--home-dir",
                str(home),
                "--shell",
                str(SHELL_PATH),
                username,
            ],
            check=True,
        )
    subprocess.run(["sudo", "chown", "-R", f"{username}:{username}", str(home)], check=True)
    subprocess.run(["sudo", "chmod", "755", str(home)], check=True)
    # Point the account at this hub's home. A previous hub left the old path,
    # and sshd rejects a key whose directory is not inside the account's home.
    subprocess.run(
        ["sudo", "usermod", "-d", str(home), "-p", "*", "-s", str(SHELL_PATH), username],
        check=True,
    )


def authorized_keys_line(public_key: str, tunnel_port: int) -> str:
    key = " ".join(public_key.split())
    return (
        "restrict,port-forwarding,"
        f'permitlisten="127.0.0.1:{tunnel_port}" '
        f"{key}\n"
    )


def write_authorized_keys(hub: Path, username: str, public_key: str, tunnel_port: int) -> None:
    path = hub / "homes" / username / "authorized_keys"
    path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["sudo", "tee", str(path)],
        input=authorized_keys_line(public_key, tunnel_port),
        text=True,
        stdout=subprocess.DEVNULL,
        check=True,
    )
    subprocess.run(["sudo", "chown", f"{username}:{username}", str(path.parent), str(path)], check=True)
    subprocess.run(["sudo", "chmod", "700", str(path.parent)], check=True)
    subprocess.run(["sudo", "chmod", "600", str(path)], check=True)


def clear_authorized_keys(hub: Path, username: str) -> None:
    path = hub / "homes" / username / "authorized_keys"
    subprocess.run(["sudo", "tee", str(path)], input="", text=True, stdout=subprocess.DEVNULL, check=True)
    subprocess.run(["sudo", "chown", f"{username}:{username}", str(path)], check=True)
    subprocess.run(["sudo", "chmod", "600", str(path)], check=True)


def sshd_pid(hub: Path) -> int | None:
    pid_file = ssh_dir(hub) / "sshd.pid"
    if not pid_file.is_file():
        return None
    try:
        return int(pid_file.read_text().strip())
    except ValueError:
        return None


def ensure_sshd(hub: Path, port: int) -> None:
    ensure_host_key(hub)
    config = write_sshd_config(hub, port)
    subprocess.run(["sudo", "mkdir", "-p", "/run/sshd"], check=True)
    pid = sshd_pid(hub)
    if pid and Path(f"/proc/{pid}").exists():
        subprocess.run(["sudo", "kill", "-HUP", str(pid)], check=False)
        return
    result = subprocess.run(
        ["sudo", "/usr/sbin/sshd", "-f", str(config), "-E", str(ssh_dir(hub) / "sshd.log")],
        check=False,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stdout.strip() or "sshd failed to start")


def generate_keypair(directory: Path, name: str) -> tuple[str, str]:
    directory.mkdir(parents=True, exist_ok=True)
    private = directory / name
    if not private.is_file():
        subprocess.run(["ssh-keygen", "-t", "ed25519", "-f", str(private), "-N", "", "-q"], check=True)
        private.chmod(0o600)
    public = Path(str(private) + ".pub").read_text().strip()
    return private.read_text(), public
