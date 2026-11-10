"""Local key ceremony. Nothing here is sent to the hub.

    python3 -m logicethos_zk status --dir ~/.local/share/logicethos-erp/keys
    python3 -m logicethos_zk start --dir ...
    python3 -m logicethos_zk quiz --dir ...
    python3 -m logicethos_zk confirm --dir ...   # answers JSON on stdin
    python3 -m logicethos_zk enroll-yubikey --dir ... --label "Desk key"
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from logicethos_zk.keystore import confirm_ceremony, enroll_hardware_yubikey, probe_yubikey, public_status, quiz, start_ceremony
from logicethos_zk.newlaptop import restore_account


def main() -> None:
    parser = argparse.ArgumentParser(description="Logic Ethos recovery ceremony")
    sub = parser.add_subparsers(dest="cmd", required=True)
    for name in ("status", "start", "quiz", "confirm", "enroll-yubikey", "probe-yubikey", "restore"):
        item = sub.add_parser(name)
        item.add_argument("--dir", required=True)
        if name == "enroll-yubikey":
            item.add_argument("--label", default="YubiKey")
    args = parser.parse_args()
    directory = Path(args.dir)
    if args.cmd == "status":
        print(json.dumps(public_status(directory)))
        return
    if args.cmd == "start":
        current = public_status(directory)
        if current.get("confirmed"):
            sys.exit("A recovery phrase is already confirmed. It is not shown again.")
        started = start_ceremony(directory)
        print(json.dumps({"words": started["words"], "warning": started["warning"], "resumed": started["resumed"]}))
        return
    if args.cmd == "quiz":
        print(json.dumps({"questions": quiz(directory)}))
        return
    if args.cmd == "confirm":
        payload = json.loads(sys.stdin.read() or "{}")
        confirm_ceremony(directory, payload.get("answers") or {})
        print(json.dumps(public_status(directory)))
        return
    if args.cmd == "probe-yubikey":
        try:
            probe_yubikey()
        except RuntimeError as exc:
            sys.exit(str(exc))
        return
    if args.cmd == "restore":
        request = json.loads(sys.stdin.read() or "{}")
        directory = Path(args.dir)
        directory.mkdir(parents=True, exist_ok=True)
        try:
            restore_account(
                hub_host=request["hubHost"],
                hub_port=int(request.get("hubPort") or 2222),
                customer_id=request["customerId"],
                account_password=request.get("accountPassword") or "",
                device_label=request.get("deviceLabel") or "This computer",
                phrase=request.get("phrase") or "",
                data_dir=directory,
                revoke_device_ids=request.get("revokeDeviceIds") or [],
                revoke_others=bool(request.get("revokeOthers")),
                container=request.get("container"),
                root_password=request.get("rootPassword"),
            )
        except RuntimeError as exc:
            print(str(exc), file=sys.stderr)
            sys.exit(1)
        return
    if args.cmd == "enroll-yubikey":
        try:
            record = enroll_hardware_yubikey(directory, args.label)
        except RuntimeError as exc:
            sys.exit(str(exc))
        print(json.dumps(record))


if __name__ == "__main__":
    main()
