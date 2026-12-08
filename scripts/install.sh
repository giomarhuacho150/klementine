#!/usr/bin/env bash
# Instalador oficial en 1 línea de Klementine (.AppImage)
# Uso: curl -fsSL https://raw.githubusercontent.com/giomarhuacho150/klementine/master/scripts/install.sh | bash

set -euo pipefail

REPO="giomarhuacho150/klementine"
API_URL="https://api.github.com/repos/${REPO}/releases/latest"

BIN_DIR="${HOME}/.local/bin"
APP_DIR="${HOME}/.local/share/applications"
ICON_DIR="${HOME}/.local/share/icons"
APPIMAGE_PATH="${BIN_DIR}/Klementine.AppImage"
ICON_PATH="${ICON_DIR}/klementine.png"
DESKTOP_PATH="${APP_DIR}/klementine.desktop"

if ! command -v curl >/dev/null 2>&1; then
    echo "Error: se requiere 'curl' para descargar Klementine." >&2
    exit 1
fi

ARCH="$(uname -m)"
case "$ARCH" in
    x86_64|amd64) ARCH_REGEX='(amd64|x86_64|x64)' ;;
    aarch64|arm64) ARCH_REGEX='(arm64|aarch64)' ;;
    *) ARCH_REGEX='' ;;
esac

echo "→ Consultando la última versión de Klementine en GitHub Releases..."
RELEASE_JSON="$(curl -fsSL -H "Accept: application/vnd.github+json" -H "User-Agent: Klementine-Installer" "$API_URL")"

ALL_URLS="$(printf '%s\n' "$RELEASE_JSON" | grep -oE 'https://[^"]+\.AppImage' || true)"
if [ -z "$ALL_URLS" ]; then
    echo "Error: no se encontró ningún archivo .AppImage en la última Release de ${REPO}." >&2
    exit 1
fi

DOWNLOAD_URL=""
if [ -n "$ARCH_REGEX" ]; then
    DOWNLOAD_URL="$(printf '%s\n' "$ALL_URLS" | grep -iE "$ARCH_REGEX" | head -n 1 || true)"
fi
if [ -z "$DOWNLOAD_URL" ]; then
    DOWNLOAD_URL="$(printf '%s\n' "$ALL_URLS" | head -n 1)"
fi

mkdir -p "$BIN_DIR" "$APP_DIR" "$ICON_DIR"

TMP_WORK="$(mktemp -d "${TMPDIR:-/tmp}/klementine-install.XXXXXX")"
trap 'rm -rf "$TMP_WORK"' EXIT

TMP_APPIMAGE="${BIN_DIR}/.Klementine.AppImage.tmp.$$"
echo "→ Descargando $(basename "$DOWNLOAD_URL")..."
curl -fL --progress-bar "$DOWNLOAD_URL" -o "$TMP_APPIMAGE"
chmod 0755 "$TMP_APPIMAGE"
mv -f "$TMP_APPIMAGE" "$APPIMAGE_PATH"

echo "→ Extrayendo icono y actualizando el menú de aplicaciones..."
(
    cd "$TMP_WORK"
    "$APPIMAGE_PATH" --appimage-extract "*.png" >/dev/null 2>&1 || true
    if [ -d "${TMP_WORK}/squashfs-root" ]; then
        BEST_ICON="$(find "${TMP_WORK}/squashfs-root" -type f -iname "*.png" -printf '%s %p\n' 2>/dev/null | sort -nr | head -n 1 | cut -d' ' -f2- || true)"
        if [ -n "$BEST_ICON" ] && [ -f "$BEST_ICON" ]; then
            cp "$BEST_ICON" "$ICON_PATH"
        fi
    fi
)

ICON_VALUE="klementine"
if [ -f "$ICON_PATH" ]; then
    ICON_VALUE="$ICON_PATH"
fi

cat > "$DESKTOP_PATH" <<EOF
[Desktop Entry]
Type=Application
Name=Klementine
Comment=Control térmico, de CPU, ventiladores, GPU y grabación de pantalla para Linux
Exec=${APPIMAGE_PATH}
Icon=${ICON_VALUE}
Terminal=false
Categories=System;Utility;
StartupWMClass=klementine
EOF

if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
fi
if command -v kbuildsycoca6 >/dev/null 2>&1; then
    kbuildsycoca6 --noincremental >/dev/null 2>&1 || true
fi

echo ""
echo "✓ Klementine instalado correctamente en: ${APPIMAGE_PATH}"
echo "  Ya puedes abrirlo desde tu menú de aplicaciones o ejecutando: ${APPIMAGE_PATH}"
echo "  Para activar el control de hardware y grabación de pantalla, abre Ajustes → Componentes dentro de la app."
