"""Provisioning CLI for the sync hub.

    python3 -m logicethos_hub init
    python3 -m logicethos_hub add-customer harbour --out harbour.pair.json
    python3 -m logicethos_hub list
    python3 -m logicethos_hub suspend-customer harbour
    python3 -m logicethos_hub remove-customer harbour --shred
"""

from __future__ import annotations

import argparse
import json
import time

from . import service


def main() -> None:
    parser = argparse.ArgumentParser(description="Logic Ethos sync hub")
    parser.add_argument("--hub", default=None, help="Hub state directory (or LOGICETHOS_HUB_ROOT)")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("init")
    add = sub.add_parser("add-customer")
    add.add_argument("customer_id")
    add.add_argument("--out", required=True)
    add.add_argument("--hub-host", default="127.0.0.1")
    for name in ("suspend-customer", "resume-customer", "status"):
        item = sub.add_parser(name)
        item.add_argument("customer_id")
    remove = sub.add_parser("remove-customer")
    remove.add_argument("customer_id")
    remove.add_argument("--shred", action="store_true")
    sub.add_parser("list")
    once = sub.add_parser("reconcile")
    once.add_argument("customer_id", nargs="?")
    serve = sub.add_parser("serve")
    serve.add_argument("--interval", type=float, default=5)
    args = parser.parse_args()
    if args.hub:
        import os
        os.environ["LOGICETHOS_HUB_ROOT"] = args.hub
    hub = service.hub_from_env()

    if args.cmd == "init":
        service.init_hub(hub)
        print(f"Hub ready in {hub}")
        return
    if args.cmd == "add-customer":
        from pathlib import Path
        record = service.add_customer(hub, args.customer_id, hub_host=args.hub_host, out=Path(args.out))
        print(json.dumps({"id": record["id"], "tunnelPort": record["tunnelPort"], "pairing": args.out}, indent=2))
        return
    if args.cmd == "suspend-customer":
        service.suspend_customer(hub, args.customer_id)
        print(f"Suspended {args.customer_id}")
        return
    if args.cmd == "resume-customer":
        service.resume_customer(hub, args.customer_id)
        print(f"Resumed {args.customer_id}")
        return
    if args.cmd == "remove-customer":
        service.remove_customer(hub, args.customer_id, shred=args.shred)
        print(f"Removed {args.customer_id}")
        return
    if args.cmd == "list":
        print(json.dumps(service.list_customers(hub), indent=2))
        return
    if args.cmd == "status":
        print(json.dumps(service.reconcile_customer(hub, args.customer_id), indent=2))
        return
    if args.cmd == "reconcile":
        if args.customer_id:
            print(json.dumps(service.reconcile_customer(hub, args.customer_id), indent=2))
        else:
            print(json.dumps(service.reconcile_all(hub), indent=2))
        return
    if args.cmd == "serve":
        service.init_hub(hub)
        while True:
            service.reconcile_all(hub)
            time.sleep(args.interval)


if __name__ == "__main__":
    main()
