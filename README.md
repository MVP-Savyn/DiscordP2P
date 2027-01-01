# DiscordP2P — Envía Archivos Sin Límite y Cine Watch Together para Discord

Comparte archivos gigantes en **Discord** 100% gratis (`0 €`, sin cuentas ni servidores de pago) con **Cloudflare Tunnel efímero** (caduca automáticamente al reiniciar), **reproductor web minimalista estilo mpv** sin pérdida de calidad, **Watch Together!** con pistas independientes por persona, **Litterbox (`1h` / `12h` / `24h` / `72h`)**, **Gofile**, **Rich Presence con carátulas TMDb** y **avisos automáticos de actualización**.

Funciona de **dos formas** desde el mismo instalador (registrado oficialmente en **Configuración → Aplicaciones instaladas** de Windows):
1. **App en 2º plano sin Vencord (Rust nativo · 3,4 MB · ~15 MB RAM · 100% ToS Safe):** cero ventanas de consola, icono en la bandeja del sistema (junto al reloj), inicio silencioso con Windows, clic derecho (`Compartir con DiscordP2P`) y Rich Presence oficial por Discord IPC.
2. **Plugin integrado en Discord (Vencord):** arrastra archivos grandes directo al chat, con aviso nativo de nuevas versiones dentro de Discord.

🌐 **Web interactiva:** https://mvp-savyn.github.io/DiscordP2P/  
⬇️ **Releases / Descargas:** https://github.com/MVP-Savyn/DiscordP2P/releases/latest

---

## Descarga rápida (Windows — Sin Node ni Git)

- **[DiscordP2P-Installer.exe](https://github.com/MVP-Savyn/DiscordP2P/releases/latest/download/DiscordP2P-Installer.exe)** *(Recomendado — ~30 KB)*  
  Instalador nativo de Windows (con registro en *Aplicaciones instaladas*): permite instalar la **App Rust en segundo plano (sin Vencord)** y/o el **Plugin de Vencord precompilado**, además de actualizar o desinstalar limpiamente.
- **[DiscordP2P-Standalone.exe](https://github.com/MVP-Savyn/DiscordP2P/releases/latest/download/DiscordP2P-Standalone.exe)** *(Portátil — 3,4 MB)*  
  Ejecutable nativo en Rust de un solo archivo: cero terminales, icono junto al reloj, sin instalación ni modificaciones a Discord.

---

## Características principales

- **Métodos gratuitos (0 €):**
  1. **🛡️ Túnel Cloudflare efímero (`*.trycloudflare.com`) — Recomendado:** sin límite de tamaño, oculta tu IP pública, verifica por DoH (`1.1.1.1`) que el enlace carga antes de enviarlo y **expira al reiniciar** para evitar accesos no deseados.
  2. **📦 Litterbox:** enlace directo (embebe vídeos/imágenes en Discord) hasta 1 GB con caducidad elegible (`1h`, `12h`, `24h`, `72h`).
  3. **📁 Gofile:** hosting gratuito anónimo para archivos grandes con el PC apagado.
  4. **🔗 WebRTC P2P Directo:** colchón opcional PC-a-PC.
- **🎬 Reproductor Web estilo mpv Modern OSC:**
  - Remux directo sin pérdida (`-c:v copy` para H.264, HEVC `hvc1`, VP9 y AV1) con aceleración GPU (`NVENC` / `AMF` / `QSV`).
  - Pistas limpias por idioma (`Español`, `Inglés`, `Francés`...), controles visuales de **Tamaño**, **Posición vertical** y modo **Sync** minimalista arriba.
  - **Salto automático de Intro / Outro**, **Modo de pantalla**, **Estadísticas de red** y botón **Reproductor nativo (`.m3u`)**.
- **👥 Watch Together!:** sincronización bidireccional solo del tiempo, play/pausa y velocidad. Cada persona mantiene su propio audio, subtítulos, sincronía, volumen y modo de pantalla.
- **🖼️ Rich Presence con TMDb + Avisos de actualización:** carátula oficial de TMDb, enlace a la web de DiscordP2P y aviso automático con botón **«Actualizar ahora»** cuando sale una nueva versión en GitHub Releases.

---

## Nota de desarrollo

Este proyecto ha sido desarrollado mediante *vibecoding* asistido por IA ([Google Antigravity](https://antigravity.google/)), aplicando conocimientos informáticos y criterio técnico para cuidar la arquitectura, la seguridad y el buen rendimiento con bajo consumo de recursos.
