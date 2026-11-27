# DiscordP2P — Envía Archivos Sin Límite y Cine Watch Together para Discord

Aplicación de Windows **100% independiente y gratuita (`0 €`)** que **no modifica Discord ni incumple sus Términos de Servicio**. Rompe el límite de 10 MB de Discord con **Cloudflare Tunnel**, integra un **reproductor web minimalista estilo mpv** sin pérdida de calidad, **Watch Together!** con pistas independientes por persona, **estadísticas de red en vivo** y **Rich Presence oficial con carátulas TMDb** mediante Discord IPC.

🌐 **Web interactiva:** https://mvp-savyn.github.io/DiscordP2P/  
⬇️ **Releases / Descargas:** https://github.com/MVP-Savyn/DiscordP2P/releases/latest

---

## Descarga rápida (Windows — Sin Node ni Git)

- **[DiscordP2P-Installer.exe](https://github.com/MVP-Savyn/DiscordP2P/releases/latest/download/DiscordP2P-Installer.exe)** *(Recomendado)*  
  Instalador gráfico 1-clic que instala la app en `%LOCALAPPDATA%\DiscordP2P`, crea accesos directos y añade la opción **«Compartir con DiscordP2P»** al menú clic derecho de Windows (incluye desinstalador limpio).
- **[DiscordP2P-Standalone.exe](https://github.com/MVP-Savyn/DiscordP2P/releases/latest/download/DiscordP2P-Standalone.exe)**  
  Versión portátil de un solo archivo: ejecútalo sin instalar nada.

---

## Cómo funciona (100% compatible con los ToS de Discord)

1. Haz clic derecho sobre cualquier película o archivo en Windows → **Compartir con DiscordP2P** (o ábrelo desde el panel local `http://127.0.0.1:17842`).
2. La app levanta un servidor local y un **Túnel Cloudflare** (ocultando tu IP pública), comprueba por DNS-over-HTTPS (`1.1.1.1`) que el enlace ya carga y lo **copia automáticamente a tu portapapeles**.
3. Pega el enlace (`Ctrl + V`) en Discord. Cuando reproduzcas el vídeo, Discord mostrará la carátula de **TMDb** y la barra de tiempo usando el protocolo oficial local **Discord IPC** (como Spotify, VLC u OBS).

---

## Características principales

- **Métodos gratuitos (0 €):**
  1. **🛡️ Túnel Cloudflare (`cloudflared`) — Recomendado:** sin límite de tamaño, oculta tu IP pública, soporta streaming HTTP `Range` y verifica por DoH (`1.1.1.1`) que el enlace responde antes de entregarlo.
  2. **📦 Litterbox:** subida temporal anónima hasta 1 GB (funciona con el PC apagado).
  3. **📁 Gofile:** hosting gratuito anónimo para archivos grandes con el PC apagado.
- **🎬 Reproductor Web estilo mpv Modern OSC:**
  - Remux directo sin pérdida (`-c:v copy` para H.264, HEVC `hvc1`, VP9 y AV1) con aceleración GPU (`NVENC` / `AMF` / `QSV`).
  - Selección limpia de pistas de audio y subtítulos solo por idioma (`Español`, `Inglés`, `Francés`...).
  - Control visual de **Tamaño**, **Posición vertical** y modo **Sync** minimalista arriba con aceleración al mantener pulsado `−` / `+`.
  - **Salto automático de Intro / Outro** por capítulos, botón de **Modo de pantalla** (`Original`, `Recortar`, `Estirar`, `Zoom 125%`, `Cine 21:9`), **Estadísticas de red** en vivo y botón **Reproductor nativo (`.m3u` para VLC / mpv / PotPlayer)**.
- **👥 Watch Together!:** sincronización bidireccional solo del tiempo, play/pausa y velocidad. Cada persona mantiene su propia pista de audio, subtítulos, sincronía, volumen y modo de pantalla.
- **🖼️ Rich Presence oficial con TMDb:** limpia el nombre del archivo, busca la carátula oficial en TMDb y publica tu actividad directamente por `\\?\pipe\discord-ipc-*`.

---

## Estructura del repositorio

- `standalone/` — App independiente de Windows (panel web local, cliente oficial Discord IPC y script de empaquetado Node SEA).
- `installer/` — Instalador gráfico nativo de Windows (`DiscordP2PInstaller.cs`).
- `plugin/` — Núcleo compartido del servidor de streaming, FFmpeg remux, reproductor mpv Modern OSC, Watch Together! y bridge RPC.
- `docs/` — Página web interactiva (GitHub Pages).
- `receiver/` — Receptor estático opcional para el modo WebRTC P2P directo.
