import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

import type { ShareProviderId } from "./types";

export const FIXED_RPC_CLIENT_ID = "1512598323725602878";
export const FIXED_TMDB_API_KEY = "cd8015c4e4de965057e0282c9d19610f";
export const FIXED_WEB_URL = "https://mvp-savyn.github.io/DiscordP2P/";

export const PROVIDER_META: Record<ShareProviderId, {
    label: string;
    name: string;
    limitText: string;
    maxBytes?: number;
}> = {
    cloudflare: {
        label: "Túnel Cloudflare",
        name: "Túnel Cloudflare",
        limitText: "Sin límite de tamaño (oculta tu IP; tu PC debe seguir encendido)"
    },
    litterbox: {
        label: "Litterbox (Temporal)",
        name: "Litterbox",
        limitText: "Máximo 1 GB por archivo (caduca en 1h–72h; funciona con PC apagado)",
        maxBytes: 1024 * 1024 * 1024
    },
    gofile: {
        label: "Gofile",
        name: "Gofile",
        limitText: "Sin límite estricto por archivo (anónimo; funciona con PC apagado)"
    },
    vikingfile: {
        label: "VikingFile",
        name: "VikingFile",
        limitText: "Sin límite estricto por archivo (15 días tras última descarga; descarga multi-hilo)"
    },
    pomf2: {
        label: "Pomf2 (Enlace directo)",
        name: "Pomf2",
        limitText: "Máximo 1 GB por archivo (vídeo directo en el chat; sin anuncios)",
        maxBytes: 1024 * 1024 * 1024
    },
    webrtc: {
        label: "WebRTC P2P Directo (Colchón)",
        name: "WebRTC P2P Directo",
        limitText: "Sin límite de tamaño (Aviso: expone tu IP; tu PC debe seguir encendido)"
    }
};

export const settings = definePluginSettings({
    defaultMethod: {
        type: OptionType.SELECT,
        description: "Último método seleccionado (se usa automáticamente al enviar)",
        options: [
            { label: "Túnel Cloudflare (0 €, oculta IP, descarga directa)", value: "cloudflare" as ShareProviderId, default: true },
            { label: "Pomf2 (enlace directo hasta 1 GB)", value: "pomf2" as ShareProviderId },
            { label: "Gofile (hosting gratuito)", value: "gofile" as ShareProviderId },
            { label: "VikingFile (hosting gratuito, sin límite)", value: "vikingfile" as ShareProviderId },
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
        default: true,
        onChange(val: boolean) {
            try {
                void (VencordNative?.pluginHelpers as any)?.DiscordP2P?.setPrivacyPreview?.(Boolean(val));
            } catch {
                // ignore if native helper not ready
            }
        }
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
    rpcShowTmdbButton: {
        type: OptionType.BOOLEAN,
        description: "Mostrar botón 'Ver información' (TMDb) en el Rich Presence",
        default: true
    },
    rpcShowRepoButton: {
        type: OptionType.BOOLEAN,
        description: "Mostrar botón hacia la web de DiscordP2P en el Rich Presence",
        default: true
    }
});
