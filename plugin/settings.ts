import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

import type { LitterboxExpiry, ShareProviderId } from "./types";

export const PROVIDER_META: Record<ShareProviderId, {
    label: string;
    name: string;
    limitText: string;
    maxBytes?: number;
}> = {
    cloudflare: {
        label: "🛡️ Túnel Cloudflare",
        name: "Túnel Cloudflare",
        limitText: "Sin límite de tamaño (oculta tu IP; tu PC debe seguir encendido)"
    },
    litterbox: {
        label: "📦 Litterbox (Temporal)",
        name: "Litterbox",
        limitText: "Máximo 1 GB por archivo (caduca en 1h–72h; funciona con PC apagado)",
        maxBytes: 1024 * 1024 * 1024
    },
    gofile: {
        label: "📁 Gofile",
        name: "Gofile",
        limitText: "Sin límite estricto por archivo (anónimo; funciona con PC apagado)"
    },
    webrtc: {
        label: "🔗 WebRTC P2P Directo (Colchón)",
        name: "WebRTC P2P Directo",
        limitText: "Sin límite de tamaño (⚠️ expone tu IP; tu PC debe seguir encendido)"
    }
};

export const settings = definePluginSettings({
    defaultMethod: {
        type: OptionType.SELECT,
        description: "Último método seleccionado (se usa automáticamente al enviar)",
        options: [
            { label: "Túnel Cloudflare (0 €, oculta IP, descarga directa)", value: "cloudflare" as ShareProviderId, default: true },
            { label: "Litterbox (temporal hasta 1 GB)", value: "litterbox" as ShareProviderId },
            { label: "Gofile (hosting gratuito)", value: "gofile" as ShareProviderId },
            { label: "WebRTC P2P Directo (colchón — expone IP)", value: "webrtc" as ShareProviderId }
        ]
    },
    autoStartTunnel: {
        type: OptionType.BOOLEAN,
        description: "Iniciar Túnel Cloudflare en segundo plano al abrir Discord para envíos instantáneos",
        default: true
    },
    autoInterceptOversized: {
        type: OptionType.BOOLEAN,
        description: "Dejar en cola en el chat archivos que superen el límite de Discord al arrastrar, pegar o elegir archivo",
        default: true
    },
    overrideLimitMB: {
        type: OptionType.NUMBER,
        description: "Límite personalizado en MB para interceptar (0 = detectar automáticamente según Nitro / Boosts)",
        default: 0,
        min: 0,
        max: 1000
    },
    messageTemplate: {
        type: OptionType.STRING,
        description: "Plantilla del enlace enviado ({filename}, {size}, {provider}, {url})",
        default: "[{filename}]({url}) ({size})"
    },
    hidePreviewNames: {
        type: OptionType.BOOLEAN,
        description: "Ocultar el nombre del archivo en la vista previa OpenGraph que ve Discordbot",
        default: true
    },
    tunnelMode: {
        type: OptionType.SELECT,
        description: "Modo de Túnel Cloudflare",
        options: [
            { label: "Quick Tunnel (*.trycloudflare.com — sin cuenta ni dominio)", value: "quick", default: true },
            { label: "Named Tunnel (tu dominio en Cloudflare Free)", value: "named" }
        ]
    },
    namedTunnelToken: {
        type: OptionType.STRING,
        description: "Token del Named Tunnel (solo si usas modo Named)",
        default: ""
    },
    namedTunnelHostname: {
        type: OptionType.STRING,
        description: "Subdominio del Named Tunnel (ej. files.tudominio.com)",
        default: ""
    },
    litterboxExpiry: {
        type: OptionType.SELECT,
        description: "Caducidad por defecto en Litterbox",
        options: [
            { label: "1 hora", value: "1h" as LitterboxExpiry },
            { label: "12 horas", value: "12h" as LitterboxExpiry },
            { label: "24 horas", value: "24h" as LitterboxExpiry, default: true },
            { label: "72 horas", value: "72h" as LitterboxExpiry }
        ]
    },
    webrtcReceiverUrl: {
        type: OptionType.STRING,
        description: "URL opcional donde alojas receiver/index.html (vacío = apertura automática UPnP o entre usuarios DiscordP2P)",
        default: ""
    },
    webrtcSignalingUrl: {
        type: OptionType.STRING,
        description: "Servidor WebSocket de señalización WebRTC",
        default: "wss://0.peerjs.com/peerjs"
    },
    enableRichPresence: {
        type: OptionType.BOOLEAN,
        description: "Mostrar en tu perfil de Discord (Rich Presence) lo que estás viendo en el reproductor web",
        default: true
    },
    rpcClientId: {
        type: OptionType.STRING,
        description: "Discord Application ID para Rich Presence",
        default: "1512598323725602878"
    },
    tmdbApiKey: {
        type: OptionType.STRING,
        description: "API Key de TMDb (The Movie Database) para buscar carátula y ficha de películas/series",
        default: "cd8015c4e4de965057e0282c9d19610f"
    },
    rpcShowTmdbButton: {
        type: OptionType.BOOLEAN,
        description: "Mostrar botón 'Ver información' (TMDb) en el Rich Presence",
        default: true
    },
    rpcShowRepoButton: {
        type: OptionType.BOOLEAN,
        description: "Mostrar botón hacia el repositorio público de DiscordP2P en el Rich Presence",
        default: true
    },
    rpcRepoUrl: {
        type: OptionType.STRING,
        description: "URL del repositorio público del proyecto para el botón del Rich Presence",
        default: "https://github.com/mvp-savyn/DiscordP2P"
    }
});
