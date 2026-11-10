# Logic Ethos desktop runtime.
# One Linux rootfs: official ERPNext image + MariaDB + Valkey + our supervisor.
# Customers do not run Docker. The image is exported and started with bubblewrap,
# WSL2, or Lima. Docker is a build tool only.
ARG ERPNEXT_VERSION=v16.54.0
FROM frappe/erpnext:${ERPNEXT_VERSION}

USER root

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    PATH="/home/frappe/.nvm/current/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

RUN printf '#!/bin/sh\nexit 101\n' > /usr/sbin/policy-rc.d \
    && chmod 755 /usr/sbin/policy-rc.d \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
        mariadb-server \
        valkey-server \
        tini \
        procps \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/* /var/lib/mysql /var/lib/valkey /var/lib/redis \
    && mkdir -p /opt/logicethos/baked-sites /data \
    && cp /home/frappe/frappe-bench/sites/apps.json /opt/logicethos/baked-sites/apps.json \
    && cp /home/frappe/frappe-bench/sites/apps.txt /opt/logicethos/baked-sites/apps.txt \
    && chown -R frappe:0 /opt/logicethos /data

COPY entrypoint.sh appliance.py render_config.py edition.json /opt/logicethos/
COPY extra-apps.json /tmp/extra-apps.json
COPY install_extra_apps.py /tmp/install_extra_apps.py

RUN chmod 755 /opt/logicethos/entrypoint.sh /tmp/install_extra_apps.py \
    && python3 /tmp/install_extra_apps.py \
    && rm -f /tmp/install_extra_apps.py \
    && chown -R frappe:0 /opt/logicethos

ARG EDITION_ID=unknown
ARG BUILT_AT=unknown
ARG ERPNEXT_VERSION
RUN frappe_ver="$(awk -F'"' '/^__version__/ {print $2; exit}' /home/frappe/frappe-bench/apps/frappe/frappe/__init__.py)" \
    && printf 'erpnext=%s\nfrappe=%s\nedition=%s\nbuilt=%s\n' \
        "${ERPNEXT_VERSION}" "${frappe_ver}" "${EDITION_ID}" "${BUILT_AT}" \
        > /opt/logicethos/VERSION \
    && cat /opt/logicethos/VERSION \
    && chown frappe:0 /opt/logicethos/VERSION

USER frappe
WORKDIR /home/frappe/frappe-bench
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/logicethos/entrypoint.sh"]
CMD ["daemon"]
