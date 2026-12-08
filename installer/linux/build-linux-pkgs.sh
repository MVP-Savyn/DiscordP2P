#!/usr/bin/env bash
set -euo pipefail

# Builds DiscordP2P-Linux.deb (and .rpm if rpmbuild is available)
ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
VERSION="${1:-2.7.0}"
ADDON_DIST="${2:-$ROOT_DIR/release-out/bundles/addon-dist}"
OUT_DIR="$ROOT_DIR/release-out/linux"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

if [ ! -f "$ADDON_DIST/addon-native.cjs" ]; then
    echo "Error: addon-dist not found at $ADDON_DIST" >&2
    exit 1
fi

mkdir -p "$OUT_DIR"

# --- Build .deb package ---
DEB_ROOT="$WORK_DIR/deb"
mkdir -p "$DEB_ROOT/DEBIAN"
mkdir -p "$DEB_ROOT/usr/share/discordp2p/addon-dist"
mkdir -p "$DEB_ROOT/usr/bin"
mkdir -p "$DEB_ROOT/usr/share/applications"
mkdir -p "$DEB_ROOT/usr/share/icons/hicolor/256x256/apps"

cp -f "$ADDON_DIST/"* "$DEB_ROOT/usr/share/discordp2p/addon-dist/"
cp -f "$ROOT_DIR/installer/assets/discordp2p.png" "$DEB_ROOT/usr/share/icons/hicolor/256x256/apps/discordp2p.png"
cp -f "$ROOT_DIR/installer/linux/install.sh" "$DEB_ROOT/usr/bin/discordp2p-install"
chmod 755 "$DEB_ROOT/usr/bin/discordp2p-install"

cat > "$DEB_ROOT/usr/share/applications/discordp2p-setup.desktop" <<'EOF'
[Desktop Entry]
Name=DiscordP2P Setup
Comment=Instalar o reparar DiscordP2P en Discord (Vencord / Equicord)
Exec=/usr/bin/discordp2p-install
Icon=discordp2p
Terminal=true
Type=Application
Categories=Network;Utility;
EOF

cat > "$DEB_ROOT/DEBIAN/control" <<EOF
Package: discordp2p
Version: $VERSION
Section: net
Priority: optional
Architecture: all
Depends: bash, curl
Recommends: ffmpeg, python3
Maintainer: MVP-Savyn <https://github.com/MVP-Savyn/DiscordP2P>
Description: DiscordP2P - Envia archivos sin limite y cine Watch Together en Discord
 Integracion no destructiva para Discord (Vencord / Equicord) con Cloudflare Tunnel,
 explorador de carpetas/ZIP con descargas paralelas y reproductor estilo mpv.
EOF

cat > "$DEB_ROOT/DEBIAN/postinst" <<'EOF'
#!/usr/bin/env bash
set -e
TARGET_USER="${SUDO_USER:-}"
if [ -n "$TARGET_USER" ] && [ "$TARGET_USER" != "root" ]; then
    su - "$TARGET_USER" -c "/usr/bin/discordp2p-install" || true
fi
exit 0
EOF
chmod 755 "$DEB_ROOT/DEBIAN/postinst"

dpkg-deb --build --root-owner-group "$DEB_ROOT" "$OUT_DIR/DiscordP2P-Linux.deb"
echo "Built: $OUT_DIR/DiscordP2P-Linux.deb"

# --- Build .rpm package if rpmbuild is installed ---
if command -v rpmbuild >/dev/null 2>&1; then
    RPM_TOP="$WORK_DIR/rpmbuild"
    mkdir -p "$RPM_TOP"/{BUILD,RPMS,SOURCES,SPECS,SRPMS}
    tar -czf "$RPM_TOP/SOURCES/discordp2p-$VERSION.tar.gz" \
        -C "$DEB_ROOT" usr
    cat > "$RPM_TOP/SPECS/discordp2p.spec" <<EOF
Name:           discordp2p
Version:        $VERSION
Release:        1%{?dist}
Summary:        DiscordP2P - Envia archivos sin limite y cine Watch Together en Discord
License:        GPL-3.0-only
BuildArch:      noarch
Requires:       bash, curl
Source0:        discordp2p-%{version}.tar.gz

%description
Integracion no destructiva para Discord (Vencord / Equicord) con Cloudflare Tunnel,
explorador de carpetas/ZIP con descargas paralelas y reproductor estilo mpv.

%prep
%setup -q -c

%install
mkdir -p %{buildroot}
cp -a usr %{buildroot}/

%files
/usr/share/discordp2p/addon-dist/*
/usr/bin/discordp2p-install
/usr/share/applications/discordp2p-setup.desktop
/usr/share/icons/hicolor/256x256/apps/discordp2p.png

%post
if [ -n "\${SUDO_USER:-}" ] && [ "\${SUDO_USER}" != "root" ]; then
    su - "\${SUDO_USER}" -c "/usr/bin/discordp2p-install" || true
fi
EOF
    rpmbuild --define "_topdir $RPM_TOP" -bb "$RPM_TOP/SPECS/discordp2p.spec"
    cp -f "$RPM_TOP/RPMS/noarch/"*.rpm "$OUT_DIR/DiscordP2P-Linux.rpm"
    echo "Built: $OUT_DIR/DiscordP2P-Linux.rpm"
fi
