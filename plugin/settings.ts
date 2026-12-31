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
        label: "GoFile",
        name: "GoFile",
        limitText: "Se borra 10 días tras la última descarga"
    },
    vikingfile: {
        label: "VikingFile",
        name: "VikingFile",
        limitText: "Por si falla gofile, este borra los archivos 15 días tras la última descarga, tiene anuncios."
    },
    pomf2: {
        label: "Pomf2",
        name: "Pomf2",
        limitText: "Vídeos directos en el chat (con plugin también reproduce MKV)",
        maxBytes: 1024 * 1024 * 1024
    },
    webrtc: {
        label: "P2P",
        name: "P2P",
        limitText: "Se envía al instante, pero se pierde al cerrar discord. Úsalo con amigos, utiliza la ip pública."
    }
};

export const settings = definePluginSettings({
    defaultMethod: {
        type: OptionType.SELECT,
        description: "Último método seleccionado (se usa automáticamente al enviar)",
        options: [
            { label: "GoFile (sin límite, 10 días)", value: "gofile" as ShareProviderId, default: true },
            { label: "Pomf2 (hasta 1 GB, vídeo en el chat)", value: "pomf2" as ShareProviderId },
            { label: "P2P (más rápido, instantáneo)", value: "webrtc" as ShareProviderId },
            { label: "VikingFile (sin límite, 15 días)", value: "vikingfile" as ShareProviderId }
        ]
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
    webrtcTurnUrl: {
        type: OptionType.STRING,
        description: "Servidor(es) TURN opcional(es) para redes con CGNAT o firewall estricto (separados por coma, ej: turn:host:3478,turns:host:5349)",
        default: ""
    },
    webrtcTurnUsername: {
        type: OptionType.STRING,
        description: "Usuario TURN opcional (solo si tu servidor TURN lo requiere)",
        default: ""
    },
    webrtcTurnCredential: {
        type: OptionType.STRING,
        description: "Clave/contraseña TURN opcional (solo se guarda en tu equipo, no se envía en el enlace)",
        default: ""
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
