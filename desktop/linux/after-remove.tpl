#!/bin/bash

if [ -f /etc/apparmor.d/mysecureerp ] && [ -x /usr/sbin/apparmor_parser ]; then
    /usr/sbin/apparmor_parser -R /etc/apparmor.d/mysecureerp || true
fi
rm -f /etc/apparmor.d/mysecureerp
rm -f '/opt/${sanitizedProductName}/bwrap'
