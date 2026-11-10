#!/bin/bash

if [ -f /etc/apparmor.d/safekeepbooks ] && [ -x /usr/sbin/apparmor_parser ]; then
    /usr/sbin/apparmor_parser -R /etc/apparmor.d/safekeepbooks || true
fi
rm -f /etc/apparmor.d/safekeepbooks
rm -f '/opt/${sanitizedProductName}/bwrap'
