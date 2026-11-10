#!/usr/bin/env python3
"""Retired. The hub no longer keeps a readable MariaDB replica.

Run server/prove_zk.py. That proof uploads ciphertext only and restores with
the customer's recovery phrase.
"""

import sys

sys.exit(
    "prove_sync.py is retired. The hub is zero-knowledge and does not run a "
    "MariaDB replica. Run: python3 server/prove_zk.py"
)
