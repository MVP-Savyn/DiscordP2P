# DiscordP2P — App Independiente (sin Vencord) y Plugin de Vencord

Comparte archivos sin límite de tamaño en **Discord** 100% gratis (`0 €`, sin cuentas ni servidores de pago) con **reproductor web minimalista estilo mpv** sin pérdida de calidad, **Watch Together!** con pistas independientes por persona, **estadísticas de red en vivo** y **Rich Presence con carátulas TMDb**.

Funciona de **dos formas** (tú eliges):
1. **Sin Vencord (App Independiente de Windows):** cero modificaciones a Discord. Panel web local + clic derecho en cualquier archivo (`Compartir con DiscordP2P`) + copia automática del enlace al portapapeles + Rich Presence oficial mediante Discord IPC.
2. **Como Plugin de Vencord:** integrado directamente en la caja de chat de Discord (arrastrar archivos grandes y botón en la barra de mensajes).

🌐 **Web interactiva:** https://mvp-savyn.github.io/DiscordP2P/  
⬇️ **Releases / Descargas:** https://github.com/MVP-Savyn/DiscordP2P/releases/latest

---

## Descarga rápida (Windows — Sin Node ni Git)

- **[DiscordP2P-Installer.exe](https://github.com/MVP-Savyn/DiscordP2P/releases/latest/download/DiscordP2P-Installer.exe)** *(Recomendado)*  
  Instalador gráfico 1-clic que permite instalar la **App Independiente (sin Vencord)** con menú de clic derecho en Windows y/o inyectar el **Plugin de Vencord precompilado** en ~3 segundos (incluye botón de desinstalación limpia).
- **[DiscordP2P-Standalone.exe](https://github.com/MVP-Savyn/DiscordP2P/releases/latest/download/DiscordP2P-Standalone.exe)**  
  Versión portátil de un solo archivo: ejecútalo sin instalar nada y sin tocar Discord.

---

## Características principales

- **4 métodos gratuitos integrados en la caja de chat:**
  1. **🛡️ Túnel Cloudflare (`cloudflared`) — Recomendado:** sin límite de tamaño, oculta tu IP pública, soporta streaming HTTP `Range` y verifica por DoH (`1.1.1.1`) que el enlace ya carga en el navegador antes de enviarlo al chat.
  2. **📦 Litterbox:** subida temporal anónima hasta 1 GB (1h / 12h / 24h / 72h, funciona con el PC apagado).
  3. **📁 Gofile:** hosting gratuito anónimo para archivos grandes con el PC apagado.
  4. **🔗 WebRTC P2P Directo:** colchón PC-a-PC con soporte UPnP automático.
- **🎬 Reproductor Web estilo mpv Modern OSC:**
  - Remux directo sin pérdida (`-c:v copy` para H.264, HEVC `hvc1`, VP9 y AV1) con aceleración GPU.
  - Selección limpia de pistas de audio y subtítulos solo por idioma (`Español`, `Inglés`, `Francés`...).
  - Control visual de **Tamaño**, **Posición vertical** y modo **Sync** minimalista arriba con aceleración al mantener pulsado `−` / `+`.
  - **Salto automático de Intro / Outro** por capítulos, botón de **Modo de pantalla** (`Original`, `Recortar`, `Estirar`, `Zoom 125%`, `Cine 21:9`), **Estadísticas de red** en vivo y botón **Reproductor nativo (`.m3u` para VLC / mpv / PotPlayer)**.
- **👥 Watch Together!:** sincronización bidireccional solo del tiempo, play/pausa y velocidad. Cada persona mantiene su propia pista de audio, subtítulos, sincronía, volumen y modo de pantalla.
- **🖼️ Rich Presence automático con TMDb:** limpia el nombre del archivo, busca la carátula oficial en TMDb y muestra en Discord lo que estás viendo junto al número de espectadores.

---

## Estructura del repositorio

- `plugin/` — Código fuente del userplugin de Vencord (`discordP2P`).
- `standalone/` — App independiente de Windows (sin Vencord) con panel web local y cliente oficial Discord IPC.
- `installer/` — Instalador gráfico nativo de Windows (`DiscordP2PInstaller.cs`).
- `docs/` — Página web interactiva (GitHub Pages).
- `receiver/` — Receptor estático opcional para el modo WebRTC P2P directo.

---

## Instalación en Vencord (Windows / Linux / macOS)

1. Clona [Vencord](https://github.com/Vendicated/Vencord) si todavía no tienes un entorno local:
   ```bash
   git clone https://github.com/Vendicated/Vencord.git
   cd Vencord
   pnpm install
   ```
2. Clona **DiscordP2P** dentro de `src/userplugins/discordP2P` (o copia la carpeta `plugin/`):
   ```powershell
   git clone https://github.com/MVP-Savyn/DiscordP2P.git
   Copy-Item -Recurse DiscordP2P\plugin Vencord\src\userplugins\discordP2P
   ```
3. Cierra Discord por completo (incluido el icono de la bandeja del sistema), compila e inyecta Vencord:
   ```bash
   cd Vencord
   pnpm build
   pnpm inject
   ```
4. Abre Discord → **Ajustes → Vencord → Plugins**, busca **DiscordP2P** y actívalo.
5. En los ajustes del plugin (o en tu primer envío) pulsa **Instalar cloudflared** para descargarlo automáticamente en 1 clic.
