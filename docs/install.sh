#!/usr/bin/env bash
set -euo pipefail

# =====================================================================
# DiscordP2P — Instalador Universal Linux (todas las distros)
# Uso: curl -fsSL https://mvp-savyn.github.io/DiscordP2P/install.sh | bash
# Desinstalar: curl -fsSL https://mvp-savyn.github.io/DiscordP2P/install.sh | bash -s -- --uninstall
# =====================================================================

REPO="MVP-Savyn/DiscordP2P"
BUNDLE_URL="https://github.com/$REPO/releases/latest/download/DiscordP2P-Addon-Bundle.zip"
XDG_DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
XDG_CFG="${XDG_CONFIG_HOME:-$HOME/.config}"
DATA_DIR="$XDG_DATA/DiscordP2P"
BUNDLE_DIR="$DATA_DIR/bundles/addon-dist"
TARGET_JSON="$DATA_DIR/addon-target.json"
CHAIN_LOADER="$BUNDLE_DIR/chain-loader.js"
SYSTEM_BUNDLE="/usr/share/discordp2p/addon-dist"

log()  { printf "\033[1;36m[DiscordP2P]\033[0m %s\n" "$*"; }
warn() { printf "\033[1;33m[Aviso]\033[0m %s\n" "$*"; }
err()  { printf "\033[1;31m[Error]\033[0m %s\n" "$*" >&2; }

run_as_needed() {
    local target_dir="$1"
    shift
    if [ -w "$target_dir" ] || { [ ! -e "$target_dir" ] && [ -w "$(dirname "$target_dir")" ]; }; then
        "$@"
    elif command -v sudo >/dev/null 2>&1; then
        sudo "$@"
    elif command -v pkexec >/dev/null 2>&1; then
        pkexec "$@"
    else
        err "Se necesitan permisos de escritura en $target_dir (instala sudo o ejecuta como root)."
        return 1
    fi
}

# Detect all Discord installations across distros (deb, rpm, Arch/AUR, tarball, Flatpak)
find_discord_resources() {
    local found=()
    local candidates=(
        "/usr/share/discord/resources"
        "/usr/share/discord-ptb/resources"
        "/usr/share/discord-canary/resources"
        "/opt/discord/resources"
        "/opt/Discord/resources"
        "/opt/discord-ptb/resources"
        "/opt/discord-canary/resources"
        "/usr/lib64/discord/resources"
        "/usr/lib/discord/resources"
        "$HOME/.local/share/discord/resources"
        "$HOME/Discord/resources"
        "$HOME/.local/share/flatpak/app/com.discordapp.Discord/current/active/files/discord/resources"
        "/var/lib/flatpak/app/com.discordapp.Discord/current/active/files/discord/resources"
        "$HOME/.local/share/flatpak/app/com.discordapp.DiscordCanary/current/active/files/discord-canary/resources"
        "/var/lib/flatpak/app/com.discordapp.DiscordCanary/current/active/files/discord-canary/resources"
    )
    for d in "${candidates[@]}"; do
        if [ -d "$d" ] && { [ -f "$d/app.asar" ] || [ -f "$d/_app.asar" ] || [ -d "$d/app" ]; }; then
            found+=("$d")
        fi
    done
    printf '%s\n' "${found[@]:-}"
}

detect_patcher() {
    local res_dir="$1"
    local app_index="$res_dir/app/index.js"
    if [ -f "$app_index" ]; then
        local existing
        existing="$(grep -oE 'require\("[^"]+"\)' "$app_index" 2>/dev/null | head -n1 | sed -E 's/^require\("([^"]+)"\)$/\1/' || true)"
        if [ -n "$existing" ] && [[ "$existing" != *"DiscordP2P"* ]] && [ -f "$existing" ]; then
            echo "$existing"
            return 0
        fi
    fi

    local candidates=(
        "$XDG_CFG/Equicord/dist/desktop/patcher.js"
        "$XDG_CFG/Equicord/dist/patcher.js"
        "$XDG_CFG/Vencord/dist/patcher.js"
        "$XDG_CFG/Vencord/dist/desktop/patcher.js"
        "$HOME/.var/app/com.discordapp.Discord/config/Equicord/dist/desktop/patcher.js"
        "$HOME/.var/app/com.discordapp.Discord/config/Equicord/dist/patcher.js"
        "$HOME/.var/app/com.discordapp.Discord/config/Vencord/dist/patcher.js"
        "$HOME/snap/discord/current/.config/Equicord/dist/desktop/patcher.js"
        "$HOME/snap/discord/current/.config/Vencord/dist/patcher.js"
        "/usr/share/vencord/patcher.js"
        "/usr/lib/vencord/patcher.js"
    )
    for p in "${candidates[@]}"; do
        if [ -f "$p" ]; then
            echo "$p"
            return 0
        fi
    done
    return 1
}

do_uninstall() {
    log "Desinstalando DiscordP2P..."
    local orig_patcher=""
    if [ -f "$TARGET_JSON" ]; then
        orig_patcher="$(grep -oE '"targetPatcher"[[:space:]]*:[[:space:]]*"[^"]+"' "$TARGET_JSON" | sed -E 's/.*"([^"]+)"$/\1/' || true)"
    fi
    while IFS= read -r res_dir; do
        [ -n "$res_dir" ] || continue
        if [ -f "$res_dir/app/index.js" ] && grep -q "DiscordP2P" "$res_dir/app/index.js" 2>/dev/null; then
            if [ -n "$orig_patcher" ] && [ -f "$orig_patcher" ]; then
                log "Restaurando Vencord/Equicord en $res_dir..."
                run_as_needed "$res_dir/app" bash -c "printf 'require(\"%s\");\n' \"\$1\" > \"\$2/app/index.js\"" _ "$orig_patcher" "$res_dir"
            elif [ -f "$res_dir/_app.asar" ]; then
                log "Restaurando app.asar original en $res_dir..."
                run_as_needed "$res_dir" rm -rf "$res_dir/app"
                run_as_needed "$res_dir" mv "$res_dir/_app.asar" "$res_dir/app.asar"
            fi
        fi
    done < <(find_discord_resources)
    rm -rf "$BUNDLE_DIR" "$TARGET_JSON"
    log "DiscordP2P desinstalado. Reinicia Discord para aplicar los cambios."
    exit 0
}

if [ "${1:-}" = "--uninstall" ]; then
    do_uninstall
fi

log "Iniciando instalación de DiscordP2P para Linux..."

# 1. Install addon-dist bundle (from system .deb/.rpm package or GitHub Releases)
mkdir -p "$BUNDLE_DIR"
if [ -f "$SYSTEM_BUNDLE/addon-native.cjs" ]; then
    log "Usando paquete local ($SYSTEM_BUNDLE)..."
    cp -f "$SYSTEM_BUNDLE/"* "$BUNDLE_DIR/"
else
    log "Descargando última versión de DiscordP2P desde GitHub..."
    TMP_ZIP="$(mktemp /tmp/dp2p-bundle-XXXXXX.zip)"
    trap 'rm -f "$TMP_ZIP"' EXIT
    curl -fsSL -o "$TMP_ZIP" "$BUNDLE_URL"
    if command -v unzip >/dev/null 2>&1; then
        unzip -oq "$TMP_ZIP" -d "$BUNDLE_DIR"
    elif command -v python3 >/dev/null 2>&1; then
        python3 -c "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" "$TMP_ZIP" "$BUNDLE_DIR"
    else
        err "Se necesita 'unzip' o 'python3' para extraer el paquete."
        exit 1
    fi
fi

# Flatten if zip contained an addon-dist/ subfolder
if [ -f "$BUNDLE_DIR/addon-dist/addon-native.cjs" ]; then
    mv -f "$BUNDLE_DIR/addon-dist/"* "$BUNDLE_DIR/"
    rmdir "$BUNDLE_DIR/addon-dist" 2>/dev/null || true
fi

# 2. Detect Discord installations
mapfile -t DISCORD_DIRS < <(find_discord_resources)
if [ "${#DISCORD_DIRS[@]}" -eq 0 ] || [ -z "${DISCORD_DIRS[0]}" ]; then
    warn "No se detectó Discord instalado en rutas estándar (deb/rpm/Arch/Flatpak)."
    warn "Asegúrate de tener Discord instalado y vuelve a ejecutar este instalador."
    exit 1
fi

# 3. Detect Vencord / Equicord patcher across distros
PATCHER_PATH=""
for res_dir in "${DISCORD_DIRS[@]}"; do
    if PATCHER_PATH="$(detect_patcher "$res_dir")"; then
        break
    fi
done

if [ -z "$PATCHER_PATH" ]; then
    log "No se encontró Vencord/Equicord. Instalando Vencord automáticamente..."
    VC_CLI="$(mktemp /tmp/VencordInstallerCli-XXXXXX)"
    if curl -fsSL -o "$VC_CLI" "https://github.com/Vencord/Installer/releases/latest/download/VencordInstallerCli-Linux"; then
        chmod +x "$VC_CLI"
        "$VC_CLI" -install -branch stable || sudo "$VC_CLI" -install -branch stable || true
        rm -f "$VC_CLI"
        for res_dir in "${DISCORD_DIRS[@]}"; do
            if PATCHER_PATH="$(detect_patcher "$res_dir")"; then
                break
            fi
        done
    else
        rm -f "$VC_CLI"
    fi
fi

if [ -n "$PATCHER_PATH" ]; then
    log "Patcher detectado: $PATCHER_PATH"
    cat > "$TARGET_JSON" <<EOF
{
  "targetPatcher": "$PATCHER_PATH"
}
EOF
else
    warn "No se detectó patcher de Vencord/Equicord automáticamente; chain-loader usará rutas estándar."
fi

# 4. Patch each detected Discord installation non-destructively
for res_dir in "${DISCORD_DIRS[@]}"; do
    log "Integrando DiscordP2P en $res_dir..."
    if [ -f "$res_dir/app.asar" ] && [ ! -f "$res_dir/_app.asar" ] && [ ! -d "$res_dir/app" ]; then
        run_as_needed "$res_dir" mv "$res_dir/app.asar" "$res_dir/_app.asar"
    fi
    run_as_needed "$res_dir" mkdir -p "$res_dir/app"
    run_as_needed "$res_dir/app" bash -c 'cat > "$1/package.json" <<EOF
{
  "name": "discord",
  "main": "index.js"
}
EOF
printf "require(\"%s\");\n" "$2" > "$1/index.js"' _ "$res_dir/app" "$CHAIN_LOADER"
done

# 5. Enable DiscordP2P in Vencord & Equicord settings (native + Flatpak)
if command -v python3 >/dev/null 2>&1; then
    for cfg in \
        "$XDG_CFG/Vencord/settings/settings.json" \
        "$XDG_CFG/Equicord/settings/settings.json" \
        "$HOME/.var/app/com.discordapp.Discord/config/Vencord/settings/settings.json" \
        "$HOME/.var/app/com.discordapp.Discord/config/Equicord/settings/settings.json"; do
        parent="$(dirname "$cfg")"
        if [ -d "$(dirname "$parent")" ] || [ "$cfg" = "$XDG_CFG/Vencord/settings/settings.json" ]; then
            mkdir -p "$parent"
            python3 - "$cfg" <<'PY' || true
import json, os, sys
p = sys.argv[1]
data = {}
if os.path.exists(p):
    try:
        with open(p, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        data = {}
plugins = data.setdefault("plugins", {})
dp = plugins.setdefault("DiscordP2P", {})
dp["enabled"] = True
with open(p, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=4)
PY
        fi
    done
fi

# 6. Pre-install cloudflared if missing (x86_64 or arm64)
CF_DEST="$DATA_DIR/cloudflared"
if [ ! -x "$CF_DEST" ] && ! command -v cloudflared >/dev/null 2>&1; then
    ARCH="$(uname -m)"
    case "$ARCH" in
        aarch64|arm64) CF_URL="https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64" ;;
        *)             CF_URL="https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64" ;;
    esac
    log "Descargando cloudflared ($ARCH)..."
    if curl -fsSL -o "$CF_DEST" "$CF_URL"; then
        chmod 755 "$CF_DEST"
    else
        warn "No se pudo pre-descargar cloudflared; DiscordP2P lo descargará al primer uso."
    fi
fi

# 7. Helpful ffmpeg check
if ! command -v ffmpeg >/dev/null 2>&1; then
    warn "ffmpeg no está instalado (opcional para remux de .mkv). Instálalo con tu gestor de paquetes (apt/dnf/pacman install ffmpeg)."
fi

log "Instalación completada. Cierra Discord por completo (incluida la bandeja del sistema) y vuelve a abrirlo."
