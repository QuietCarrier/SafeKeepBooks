"""Zero-knowledge hub CLI.

The server stores ciphertext and a transport key per customer. It does not
receive the data key, the recovery phrase, or a readable database.

    python3 -m logicethos_hub init
    python3 -m logicethos_hub add-customer harbour --out harbour.pair.json
    python3 -m logicethos_hub list
    python3 -m logicethos_hub suspend-customer harbour
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

from logicethos_zk.access import HUB_PORT, add_customer, init_transport
from logicethos_zk.store import load_meta
from logicethos_hub import sshhub


def hub_path(explicit: str | None) -> Path:
    if explicit:
        os.environ["LOGICETHOS_HUB_ROOT"] = explicit
    return Path(os.environ.get("LOGICETHOS_HUB_ROOT", "/var/lib/logicethos-hub"))


def main() -> None:
    parser = argparse.ArgumentParser(description="Logic Ethos zero-knowledge sync hub")
    parser.add_argument("--hub", default=None)
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("init")
    add = sub.add_parser("add-customer")
    add.add_argument("customer_id")
    add.add_argument("--out", required=True)
    add.add_argument("--hub-host", default="127.0.0.1")
    add.add_argument("--quota-bytes", type=int, default=20 * 1024 * 1024 * 1024)
    for name in ("suspend-customer", "status"):
        item = sub.add_parser(name)
        item.add_argument("customer_id")
    sub.add_parser("list")
    args = parser.parse_args()
    hub = hub_path(args.hub)
    if args.cmd == "init":
        init_transport(hub)
        print(f"Hub ready in {hub}. It stores ciphertext only.")
        return
    if args.cmd == "add-customer":
        record = add_customer(
            hub, args.customer_id, hub_host=args.hub_host, out=Path(args.out), quota=args.quota_bytes,
        )
        print(json.dumps(record, indent=2))
        return
    if args.cmd == "suspend-customer":
        from logicethos_hub.models import check_customer_id
        customer_id = check_customer_id(args.customer_id)
        sshhub.clear_authorized_keys(hub, f"le-{customer_id}")
        sshhub.ensure_sshd(hub, HUB_PORT)
        print(f"Suspended {customer_id}. Their ciphertext is untouched and still unreadable.")
        return
    if args.cmd == "list":
        customers = []
        root = hub / "customers"
        if root.is_dir():
            for path in sorted(item for item in root.iterdir() if item.is_dir()):
                meta = load_meta(hub, path.name)
                customers.append({
                    "id": path.name,
                    "bytesUsed": meta.get("bytesUsed", 0),
                    "quota": meta.get("quota"),
                    "lastUpload": meta.get("lastUpload"),
                    "objects": len(meta.get("objects") or []),
                })
        print(json.dumps(customers, indent=2))
        return
    if args.cmd == "status":
        print(json.dumps(load_meta(hub, args.customer_id), indent=2))
        return


if __name__ == "__main__":
    main()
