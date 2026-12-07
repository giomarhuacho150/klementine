#!/bin/sh
# Desinstalador del helper privilegiado y reglas Polkit de Klementine

set -eu

if [ "$(id -u)" -ne 0 ]; then
    echo "Ejecuta este desinstalador con sudo: sudo ./scripts/uninstall-helper.sh" >&2
    exit 1
fi

rm -f /usr/local/bin/klementine-helper
rm -f /usr/share/polkit-1/actions/org.cachyos.klementine.policy
rm -f /etc/polkit-1/rules.d/50-klementine.rules

echo "✓ Klementine helper y reglas Polkit eliminados."
