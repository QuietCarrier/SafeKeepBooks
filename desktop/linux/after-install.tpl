#!/bin/bash

if type update-alternatives 2>/dev/null >&1; then
    if [ -L '/usr/bin/${executable}' -a -e '/usr/bin/${executable}' -a "`readlink '/usr/bin/${executable}'`" != '/etc/alternatives/${executable}' ]; then
        rm -f '/usr/bin/${executable}'
    fi
    update-alternatives --install '/usr/bin/${executable}' '${executable}' '/opt/${sanitizedProductName}/${executable}' 100 || ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'
else
    ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'
fi

# Chrome's setuid helper. User namespaces are not available on every machine,
# and the helper is what Electron uses then. It has to be root and mode 4755.
if [ -f '/opt/${sanitizedProductName}/chrome-sandbox' ]; then
    chown root:root '/opt/${sanitizedProductName}/chrome-sandbox' || true
    chmod 4755 '/opt/${sanitizedProductName}/chrome-sandbox' || true
fi

# A private bubblewrap, so the AppArmor profile below does not open user
# namespaces for the system copy in /usr/bin.
if [ -x /usr/bin/bwrap ]; then
    cp -a /usr/bin/bwrap '/opt/${sanitizedProductName}/bwrap'
    chown root:root '/opt/${sanitizedProductName}/bwrap' || true
    chmod 0755 '/opt/${sanitizedProductName}/bwrap' || true
fi

cat > /etc/apparmor.d/safekeepbooks <<'EOF'
# Allows user namespaces for SafeKeepBooks only. The system-wide restriction
# (kernel.apparmor_restrict_unprivileged_userns) stays in place.
abi <abi/4.0>,
include <tunables/global>

profile safekeepbooks /opt/${sanitizedProductName}/${executable} flags=(unconfined) {
  userns,

  include if exists <local/safekeepbooks>
}

profile safekeepbooks-bin /opt/${sanitizedProductName}/${executable}.bin flags=(unconfined) {
  userns,

  include if exists <local/safekeepbooks-bin>
}

profile safekeepbooks-bwrap /opt/${sanitizedProductName}/bwrap flags=(unconfined) {
  userns,

  include if exists <local/safekeepbooks-bwrap>
}
EOF

if [ -x /usr/sbin/apparmor_parser ]; then
    /usr/sbin/apparmor_parser -r /etc/apparmor.d/safekeepbooks || true
fi

if hash update-mime-database 2>/dev/null; then
    update-mime-database /usr/share/mime || true
fi

if hash update-desktop-database 2>/dev/null; then
    update-desktop-database /usr/share/applications || true
fi
