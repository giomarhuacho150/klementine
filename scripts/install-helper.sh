#!/bin/sh
# Instalador único de privilegios separados para Klementine (multi-distro, Wayland-safe)

set -eu

if [ "$(id -u)" -ne 0 ]; then
    echo "Ejecuta este instalador con sudo: sudo ./scripts/install-helper.sh" >&2
    exit 1
fi

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"

install -d -m 0755 /usr/local/bin
install -o root -g root -m 0755 "$SCRIPT_DIR/klementine-helper" /usr/local/bin/klementine-helper

install -d -m 0755 /usr/share/polkit-1/actions
install -o root -g root -m 0644 "$SCRIPT_DIR/org.cachyos.klementine.policy" /usr/share/polkit-1/actions/org.cachyos.klementine.policy

# Respetar propietario y permisos existentes de /etc/polkit-1/rules.d según la distro
if [ ! -d /etc/polkit-1/rules.d ]; then
    install -d -m 0755 /etc/polkit-1/rules.d
fi
install -o root -g root -m 0644 "$SCRIPT_DIR/50-klementine.rules" /etc/polkit-1/rules.d/50-klementine.rules

echo "✓ Klementine helper y reglas Polkit instalados correctamente."
echo "  - Binario auxiliar:     /usr/local/bin/klementine-helper"
echo "  - Acción Polkit:        /usr/share/polkit-1/actions/org.cachyos.klementine.policy"
echo "  - Regla wheel / sudo:   /etc/polkit-1/rules.d/50-klementine.rules"
