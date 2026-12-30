#!/bin/bash
set -euo pipefail

# Builds DiscordP2P-macOS-Installer.pkg (native graphical macOS Installer)
ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
VERSION="${1:-2.9.0}"
ADDON_DIST="${2:-$ROOT_DIR/release-out/bundles/addon-dist}"
OUT_DIR="$ROOT_DIR/release-out/macos"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

if [ ! -f "$ADDON_DIST/addon-native.cjs" ]; then
    echo "Error: addon-dist not found at $ADDON_DIST. Run 'node addon/build-addon.mjs' first." >&2
    exit 1
fi

mkdir -p "$OUT_DIR"
mkdir -p "$WORK_DIR/root/Library/Application Support/DiscordP2P/addon-dist"
mkdir -p "$WORK_DIR/scripts"
mkdir -p "$WORK_DIR/resources"

cp -Rf "$ADDON_DIST/"* "$WORK_DIR/root/Library/Application Support/DiscordP2P/addon-dist/"
cp "$ROOT_DIR/installer/macos/postinstall" "$WORK_DIR/scripts/postinstall"
cp "$ROOT_DIR/installer/assets/discordp2p.png" "$WORK_DIR/resources/logo.png"
chmod 755 "$WORK_DIR/scripts/postinstall"

cat > "$WORK_DIR/resources/welcome.html" <<'EOF'
<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:13px;line-height:1.5;color:#222;}</style></head>
<body>
  <h2>Bienvenido al instalador de DiscordP2P</h2>
  <p>Este asistente instalará <strong>DiscordP2P</strong> de forma automática y no destructiva sobre tu instalación de Discord (con soporte para Vencord y Equicord), sin que tengas que usar la terminal.</p>
  <ul>
    <li>Envía archivos y carpetas sin límite de tamaño con GoFile, Pomf2, VikingFile y P2P directo.</li>
    <li>Explorador de carpetas/ZIP con descargas en paralelo y reproductor estilo mpv.</li>
    <li>Compatible con Apple Silicon (M1–M4) e Intel.</li>
  </ul>
</body>
</html>
EOF

cat > "$WORK_DIR/resources/conclusion.html" <<'EOF'
<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:13px;line-height:1.5;color:#222;}</style></head>
<body>
  <h2>Instalación completada</h2>
  <p><strong>DiscordP2P</strong> ya está instalado y activado.</p>
  <p>Si Discord estaba abierto, se reiniciará automáticamente (o ciérralo con <strong>Cmd + Q</strong> y vuelve a abrirlo).</p>
</body>
</html>
EOF

cat > "$WORK_DIR/distribution.xml" <<EOF
<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
  <title>DiscordP2P $VERSION</title>
  <background file="logo.png" alignment="bottomleft" scaling="none"/>
  <background-darkAqua file="logo.png" alignment="bottomleft" scaling="none"/>
  <welcome file="welcome.html" mime-type="text/html"/>
  <conclusion file="conclusion.html" mime-type="text/html"/>
  <options customize="never" require-scripts="false" hostArchitectures="arm64,x86_64"/>
  <domains enable_localSystem="true"/>
  <choices-outline>
    <line choice="default">
      <line choice="dev.mvpsavyn.discordp2p"/>
    </line>
  </choices-outline>
  <choice id="default"/>
  <choice id="dev.mvpsavyn.discordp2p" visible="false">
    <pkg-ref id="dev.mvpsavyn.discordp2p"/>
  </choice>
  <pkg-ref id="dev.mvpsavyn.discordp2p" version="$VERSION" onConclusion="none">component.pkg</pkg-ref>
</installer-gui-script>
EOF

pkgbuild \
    --root "$WORK_DIR/root" \
    --scripts "$WORK_DIR/scripts" \
    --identifier "dev.mvpsavyn.discordp2p" \
    --version "$VERSION" \
    "$WORK_DIR/component.pkg"

productbuild \
    --distribution "$WORK_DIR/distribution.xml" \
    --resources "$WORK_DIR/resources" \
    --package-path "$WORK_DIR" \
    "$OUT_DIR/DiscordP2P-macOS-Installer.pkg"

echo "Built: $OUT_DIR/DiscordP2P-macOS-Installer.pkg"
