import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const outDir = path.join(rootDir, "release-out", "bundles", "addon-dist");
const require = createRequire(path.join(rootDir, "Vencord", "package.json"));
const esbuild = require("esbuild");

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

// 1. Build addon-native.cjs from plugin/native.ts (Main process Node/Electron)
const cspShimPlugin = {
    name: "dp2p-csp-shim",
    setup(build) {
        build.onResolve({ filter: /^@main\/csp$/ }, () => ({
            path: "@main/csp",
            namespace: "dp2p-csp"
        }));
        build.onLoad({ filter: /.*/, namespace: "dp2p-csp" }, () => ({
            contents: `
export const ConnectSrc = ["connect-src"];
export const ImageAndMediaSrc = ["img-src", "media-src", "connect-src"];
export const CspPolicies = globalThis.__DP2P_CSP_POLICIES__ || (globalThis.__DP2P_CSP_POLICIES__ = {});
`,
            loader: "js"
        }));
    }
};

await esbuild.build({
    entryPoints: [path.join(rootDir, "plugin", "native.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    outfile: path.join(outDir, "addon-native.cjs"),
    external: ["electron", "original-fs"],
    plugins: [cspShimPlugin],
    minify: true,
    logLevel: "info"
});

// 2. Build addon-renderer.js + addon-renderer.css from plugin/index.tsx
//    Uses real ESM named exports + lazy runtime proxies into window.Vencord.*
//    so late-bound Webpack modules (React hooks, Stores, Components) ALWAYS resolve cleanly!
const lazyHelperCode = `
function __lazy(getter) {
    return new Proxy(function () {}, {
        get(_, prop) {
            const target = getter();
            if (target == null) return undefined;
            const val = target[prop];
            if (typeof val === "function") {
                if (typeof prop === "string" && /^[A-Z]/.test(prop)) return val;
                if (val.$$typeof || val.prototype?.isReactComponent) return val;
                return val.bind(target);
            }
            return val;
        },
        set(_, prop, val) {
            const target = getter();
            if (target != null) target[prop] = val;
            return true;
        },
        apply(_, thisArg, args) {
            return getter().apply(thisArg, args);
        },
        construct(_, args) {
            const Target = getter();
            return new Target(...args);
        },
        has(_, prop) {
            const target = getter();
            return target != null && prop in target;
        },
        ownKeys() {
            const target = getter();
            return target != null ? Reflect.ownKeys(target) : [];
        },
        getOwnPropertyDescriptor(_, prop) {
            const target = getter();
            return target != null ? Reflect.getOwnPropertyDescriptor(target, prop) : undefined;
        }
    });
}
function __fn(getter) {
    return function (...args) {
        return getter().apply(this, args);
    };
}
`;

const vencordGlobalsPlugin = {
    name: "dp2p-vencord-globals",
    setup(build) {
        const virtualModules = {
            "@webpack/common": `${lazyHelperCode}
export const ApplicationAssetUtils = __lazy(() => window.Vencord.Webpack.Common.ApplicationAssetUtils);
export const ChannelStore = __lazy(() => window.Vencord.Webpack.Common.ChannelStore);
export const ComponentDispatch = __lazy(() => window.Vencord.Webpack.Common.ComponentDispatch);
export const Constants = __lazy(() => window.Vencord.Webpack.Common.Constants);
export const ContextMenuApi = __lazy(() => window.Vencord.Webpack.Common.ContextMenuApi);
export const DraftStore = __lazy(() => window.Vencord.Webpack.Common.DraftStore);
export const FluxDispatcher = __lazy(() => window.Vencord.Webpack.Common.FluxDispatcher);
export const GuildStore = __lazy(() => window.Vencord.Webpack.Common.GuildStore);
export const Menu = __lazy(() => window.Vencord.Webpack.Common.Menu);
export const MessageStore = __lazy(() => window.Vencord.Webpack.Common.MessageStore);
export const Modal = __lazy(() => window.Vencord.Webpack.Common.Modal);
export const NavigationRouter = __lazy(() => window.Vencord.Webpack.Common.NavigationRouter);
export const PermissionsBits = __lazy(() => window.Vencord.Webpack.Common.PermissionsBits);
export const PermissionStore = __lazy(() => window.Vencord.Webpack.Common.PermissionStore);
export const React = __lazy(() => window.Vencord.Webpack.Common.React);
export const ReactDOM = __lazy(() => window.Vencord.Webpack.Common.ReactDOM);
export const RestAPI = __lazy(() => window.Vencord.Webpack.Common.RestAPI);
export const createRoot = __fn(() => window.Vencord.Webpack.Common.createRoot);
export const UploadAttachmentStore = __lazy(() => window.Vencord.Webpack.Common.UploadAttachmentStore);
export const UploadHandler = __lazy(() => window.Vencord.Webpack.Common.UploadHandler);
export const UserStore = __lazy(() => window.Vencord.Webpack.Common.UserStore);
export const openModal = __fn(() => window.Vencord.Webpack.Common.openModal);
export const showToast = __fn(() => window.Vencord.Webpack.Common.showToast);
export const useCallback = __fn(() => window.Vencord.Webpack.Common.useCallback);
export const useEffect = __fn(() => window.Vencord.Webpack.Common.useEffect);
export const useLayoutEffect = __fn(() => window.Vencord.Webpack.Common.useLayoutEffect);
export const useMemo = __fn(() => window.Vencord.Webpack.Common.useMemo);
export const useRef = __fn(() => window.Vencord.Webpack.Common.useRef);
export const useState = __fn(() => window.Vencord.Webpack.Common.useState);
`,
            "@api/ChatButtons": `${lazyHelperCode}
export const ChatBarButton = (props) => window.Vencord.Webpack.Common.React.createElement(window.Vencord.Api.ChatButtons.ChatBarButton, props);
`,
            "@api/ContextMenu": `export {};`,
            "@api/Notices": `${lazyHelperCode}
export const showNotice = __fn(() => window.Vencord.Api.Notices.showNotice);
`,
            "@api/Settings": `${lazyHelperCode}
export const definePluginSettings = __fn(() => window.Vencord.Api.Settings.definePluginSettings);
export const PlainSettings = __lazy(() => window.Vencord.PlainSettings || window.Vencord.Api.Settings.PlainSettings);
export const Settings = __lazy(() => window.Vencord.Settings || window.Vencord.Api.Settings.Settings);
`,
            "@api/UserSettings": `${lazyHelperCode}
export const getUserSettingLazy = __fn(() => window.Vencord.Api.UserSettings.getUserSettingLazy);
`,
            "@utils/discord": `${lazyHelperCode}
export const copyWithToast = __fn(() => window.Vencord.Util.copyWithToast);
export const getCurrentChannel = __fn(() => window.Vencord.Util.getCurrentChannel);
export const sendMessage = __fn(() => window.Vencord.Util.sendMessage);
`,
            "@utils/margins": `${lazyHelperCode}
export const Margins = __lazy(() => window.Vencord.Util.Margins);
`,
            "@utils/types": `
export default function definePlugin(p) { return p; }
export const OptionType = { STRING: 0, NUMBER: 1, BIGINT: 2, BOOLEAN: 3, SELECT: 4, SLIDER: 5, COMPONENT: 6, CUSTOM: 7 };
`,
            "@components/Button": `export const Button = (props) => window.Vencord.Webpack.Common.React.createElement(window.Vencord.Components.Button, props);`,
            "@components/Card": `export const Card = (props) => window.Vencord.Webpack.Common.React.createElement(window.Vencord.Components.Card, props);`,
            "@components/Heading": `export const Heading = (props) => window.Vencord.Webpack.Common.React.createElement(window.Vencord.Components.Heading, props);`,
            "@components/Paragraph": `export const Paragraph = (props) => window.Vencord.Webpack.Common.React.createElement(window.Vencord.Components.Paragraph, props);`,
            "@vencord/discord-types": `export {};`,
            "@vencord/discord-types/enums": `
export const DraftType = { ChannelMessage: 0, Poll: 1, SlashCommand: 2, ThreadSettings: 3, FirstThreadMessage: 4, ApplicationLauncherCommand: 5 };
export const ActivityType = { PLAYING: 0, STREAMING: 1, LISTENING: 2, WATCHING: 3, CUSTOM: 4, COMPETING: 5 };
export const ActivityFlags = { INSTANCE: 1, JOIN: 2, SPECTATE: 4, JOIN_REQUEST: 8, SYNC: 16, PLAY: 32, PARTY_PRIVACY_FRIENDS: 64, PARTY_PRIVACY_VOICE_CHANNEL: 128, EMBEDDED: 256 };
export const ActivityStatusDisplayType = { NAME: 0, STATE: 1, DETAILS: 2 };
`
        };

        build.onResolve({ filter: /^@(webpack|api|utils|components|vencord)\// }, args => {
            if (args.path in virtualModules) {
                return { path: args.path, namespace: "dp2p-vc-global" };
            }
            return null;
        });

        build.onLoad({ filter: /.*/, namespace: "dp2p-vc-global" }, args => ({
            contents: virtualModules[args.path],
            loader: "js"
        }));
    }
};

// Virtual entry that imports plugin/index.tsx and registers it safely into window.Vencord
const entryCode = `
import pluginDef from "../plugin/index.tsx";

(function () {
    try {
        const VC = window.Vencord;
        if (!VC || !VC.Plugins || !VC.Plugins.plugins) {
            console.error("[DiscordP2P Add-on] window.Vencord no está disponible.");
            return;
        }
        const Plugins = VC.Plugins.plugins;
        if (Plugins.DiscordP2P) {
            return;
        }

        const p = pluginDef;
        Plugins[p.name] = p;

        const SettingsApi = VC.Api?.Settings;
        const Settings = VC.Settings || SettingsApi?.Settings;
        const SettingsStore = SettingsApi?.SettingsStore;

        if (Settings && Settings.plugins && !Settings.plugins[p.name]) {
            Settings.plugins[p.name] = { enabled: true };
        }

        if (p.settings) {
            p.settings.pluginName = p.name;
            if (SettingsStore && typeof SettingsStore.addChangeListener === "function") {
                for (const [key, def] of Object.entries(p.settings.def || {})) {
                    if (def && typeof def.onChange === "function") {
                        SettingsStore.addChangeListener(\`plugins.\${p.name}.\${key}\`, def.onChange);
                    }
                }
            }
        }

        for (const k of ["onBeforeMessageEdit", "onBeforeMessageSend", "onMessageClick", "renderMemberListDecorator", "renderMessageAccessory", "renderMessageDecoration"]) {
            if (typeof p[k] === "function") p[k] = p[k].bind(p);
        }

        const enabled = Boolean(VC.Plugins.isPluginEnabled?.(p.name) ?? Settings?.plugins?.[p.name]?.enabled);
        if (enabled) {
            if (Array.isArray(p.patches) && typeof VC.Plugins.addPatch === "function") {
                for (const patch of p.patches) {
                    VC.Plugins.addPatch(patch, p.name);
                }
            }
            const neededApis = ["MessageEventsAPI", "ChatInputButtonAPI", "MessageAccessoriesAPI"];
            for (const apiName of neededApis) {
                const apiPlugin = Plugins[apiName];
                if (!apiPlugin) continue;
                const wasAlreadyEnabled = Boolean(apiPlugin.required || apiPlugin.isDependency || Settings?.plugins?.[apiName]?.enabled);
                apiPlugin.isDependency = true;
                if (Settings?.plugins) {
                    Settings.plugins[apiName] = { ...(Settings.plugins[apiName] || {}), enabled: true };
                }
                if (!wasAlreadyEnabled && Array.isArray(apiPlugin.patches) && typeof VC.Plugins.addPatch === "function") {
                    for (const patch of apiPlugin.patches) {
                        VC.Plugins.addPatch(patch, apiName);
                    }
                }
            }
            if (VC.Webpack?.onceReady && typeof VC.Plugins.startPlugin === "function") {
                Promise.resolve(VC.Webpack.onceReady).then(() => {
                    try {
                        if (!p.started && (VC.Plugins.isPluginEnabled?.(p.name) ?? true)) {
                            VC.Plugins.startPlugin(p);
                        }
                    } catch (e) {
                        console.error("[DiscordP2P Add-on] Error iniciando plugin:", e);
                    }
                });
            }
        }

        console.log("[DiscordP2P Add-on] Registrado dinámicamente en Vencord/Equicord sin sustituir el cliente.");
    } catch (err) {
        console.error("[DiscordP2P Add-on] Error registrando el plugin:", err);
    }
})();
`;

const tmpEntry = path.join(rootDir, "addon", ".addon-entry.tmp.ts");
fs.writeFileSync(tmpEntry, entryCode, "utf8");
try {
    await esbuild.build({
        entryPoints: [tmpEntry],
        bundle: true,
        platform: "browser",
        format: "iife",
        target: "es2022",
        jsx: "transform",
        jsxFactory: "window.Vencord.Webpack.Common.React.createElement",
        jsxFragment: "window.Vencord.Webpack.Common.React.Fragment",
        outfile: path.join(outDir, "addon-renderer.js"),
        plugins: [vencordGlobalsPlugin],
        minify: true,
        logLevel: "info"
    });
} finally {
    try { fs.unlinkSync(tmpEntry); } catch {}
}

fs.copyFileSync(path.join(__dirname, "chain-loader.js"), path.join(outDir, "chain-loader.js"));
fs.copyFileSync(path.join(__dirname, "addon-preload.js"), path.join(outDir, "addon-preload.js"));
fs.copyFileSync(path.join(__dirname, "icon.svg"), path.join(outDir, "icon.svg"));

// Note: addon-renderer.css is automatically emitted by esbuild because plugin/index.tsx imports "./styles.css".
const existingEntrypoint = filename => {
    const fullPath = path.join(outDir, filename);
    return fs.existsSync(fullPath) && fs.statSync(fullPath).isFile() ? filename : null;
};

const rawVersion = (process.env.DP2P_VERSION || process.env.GITHUB_REF_NAME || "2.9.0")
    .trim()
    .replace(/^v/i, "");
if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(rawVersion)) {
    throw new Error(`Invalid semver version for manifest.json: "${rawVersion}"`);
}

const entrypoints = {
    native: existingEntrypoint("addon-native.cjs"),
    renderer: existingEntrypoint("addon-renderer.js"),
    css: existingEntrypoint("addon-renderer.css"),
    preload: existingEntrypoint("addon-preload.js")
};

if (!entrypoints.native && !entrypoints.renderer) {
    throw new Error("Build failed: neither addon-native.cjs nor addon-renderer.js exists in addon-dist.");
}

const i18n = {
    es: {
        short: "Envía archivos y carpetas grandes sin el límite de Discord, con vídeo integrado, PIN y autodestrucción.",
        summary: "Te permite compartir archivos pesados y carpetas enteras (convertidas en ZIP al momento) directamente desde el chat de Discord. Puedes elegir entre subirlos gratis a servicios en la nube (GoFile, Pomf2, VikingFile o Litterbox) o enviarlos al instante de ordenador a ordenador (P2P con Iroh y WebRTC). Además, los vídeos se pueden ver dentro del propio chat con subtítulos de OpenSubtitles y puedes proteger cada enlace con PIN, límite de descargas y tiempo de caducidad.",
        advantages: [
            "Supera el límite de tamaño de Discord (10 MB sin Nitro) sin pagar suscripción.",
            "Permite enviar carpetas enteras y varios archivos juntos en un solo paquete ZIP.",
            "Reproduce vídeos directamente en el chat o en el navegador, incluso MKV, con subtítulos automáticos de OpenSubtitles y varias pistas de audio.",
            "Incluye PIN, límite de descargas y borrado automático por tiempo en los enlaces.",
            "Ofrece envío directo instantáneo entre amigos (P2P) o subida gratuita a la nube si quieres apagar el PC.",
            "Descargas rápidas en varios hilos y barra de progreso integrada en el mensaje.",
            "Muestra opcionalmente en tu perfil de Discord lo que estás viendo en el reproductor."
        ],
        disclaimer: "En el envío directo entre ordenadores (P2P), tu amigo puede ver tu IP pública y el enlace deja de funcionar si cierras Discord; úsalo solo con personas de confianza. Si usas GoFile, Pomf2, VikingFile o Litterbox, los archivos se guardan en sus servidores con sus propias normas, plazos de borrado y posibles anuncios (como en VikingFile). Eres responsable de los archivos que compartes."
    },
    en: {
        short: "Send large files and folders beyond Discord's limit, with built-in video playback, PIN lock and auto-expiry.",
        summary: "Lets you share large files and full folders (bundled as a ZIP on the fly) right from Discord chat. Choose between free cloud hosts (GoFile, Pomf2, VikingFile or Litterbox) or instant computer-to-computer transfers (P2P using Iroh and WebRTC). Videos play directly in chat with OpenSubtitles support, and every link can be protected with a PIN, a download limit and an expiration timer.",
        advantages: [
            "Bypasses Discord's file size limit (10 MB without Nitro) at no cost.",
            "Sends full folders and multiple files together as a single ZIP package.",
            "Plays videos right inside chat or in your browser, including MKV files, with automatic OpenSubtitles and multiple audio tracks.",
            "Adds optional PIN protection, download limits and timed auto-expiration to links.",
            "Supports instant peer-to-peer sharing with friends or free cloud uploads so your PC can stay off.",
            "Fast multi-threaded downloads and an integrated upload progress bar inside the message.",
            "Optionally displays what you are watching in the web player as your Discord status."
        ],
        disclaimer: "Direct computer-to-computer (P2P) sharing exposes your public IP address to recipients and stops working when Discord closes; use it only with people you trust. When using GoFile, Pomf2, VikingFile or Litterbox, files are stored on third-party servers under their own rules, retention limits and possible ads (such as VikingFile). You are responsible for the files you share."
    },
    pt: {
        short: "Envie arquivos e pastas grandes sem o limite do Discord, com vídeo integrado, PIN e autodestruição.",
        summary: "Permite compartilhar arquivos pesados e pastas inteiras (compactadas em ZIP na hora) diretamente pelo chat do Discord. Você pode escolher entre serviços gratuitos na nuvem (GoFile, Pomf2, VikingFile ou Litterbox) ou envio instantâneo de computador para computador (P2P com Iroh e WebRTC). Vídeos podem ser assistidos direto no chat com legendas do OpenSubtitles e cada link pode ter PIN, limite de downloads e prazo de validade.",
        advantages: [
            "Ultrapassa o limite de tamanho do Discord (10 MB sem Nitro) sem pagar assinatura.",
            "Permite enviar pastas inteiras e vários arquivos juntos em um único pacote ZIP.",
            "Reproduz vídeos direto no chat ou no navegador, até mesmo MKV, com legendas automáticas do OpenSubtitles e várias faixas de áudio.",
            "Inclui proteção por PIN, limite de downloads e expiração automática por tempo nos links.",
            "Oferece envio direto instantâneo entre amigos (P2P) ou nuvem gratuita para deixar o PC desligado.",
            "Downloads rápidos em várias conexões e barra de progresso integrada na mensagem.",
            "Mostra opcionalmente no seu perfil do Discord o que você está assistindo no player."
        ],
        disclaimer: "No envio direto entre computadores (P2P), quem recebe pode ver seu IP público e o link deixa de funcionar ao fechar o Discord; use apenas com pessoas de confiança. Ao usar GoFile, Pomf2, VikingFile ou Litterbox, os arquivos ficam nos servidores desses serviços com suas próprias regras, prazos de remoção e possíveis anúncios (como no VikingFile). Você é responsável pelos arquivos que compartilha."
    },
    fr: {
        short: "Envoyez de gros fichiers et dossiers sans la limite de Discord, avec vidéo intégrée, code PIN et expiration auto.",
        summary: "Permet de partager de gros fichiers et des dossiers entiers (regroupés en ZIP à la volée) directement depuis le chat Discord. Choisissez entre des hébergeurs gratuits dans le cloud (GoFile, Pomf2, VikingFile ou Litterbox) ou un envoi instantané d'ordinateur à ordinateur (P2P avec Iroh et WebRTC). Les vidéos se lisent dans le chat avec les sous-titres OpenSubtitles et chaque lien peut être protégé par un code PIN, une limite de téléchargements et une durée d'expiration.",
        advantages: [
            "Dépasse la limite de taille de Discord (10 Mo sans Nitro) sans abonnement.",
            "Permet d'envoyer des dossiers entiers et plusieurs fichiers ensemble dans un seul ZIP.",
            "Lit les vidéos directement dans le chat ou le navigateur, y compris MKV, avec sous-titres automatiques OpenSubtitles et plusieurs pistes audio.",
            "Ajoute un code PIN, une limite de téléchargements et une expiration automatique aux liens.",
            "Propose un envoi direct instantané entre amis (P2P) ou un envoi gratuit dans le cloud si vous éteignez votre PC.",
            "Téléchargements rapides en plusieurs flux et barre de progression intégrée au message.",
            "Affiche en option sur votre profil Discord ce que vous regardez dans le lecteur web."
        ],
        disclaimer: "En envoi direct entre ordinateurs (P2P), vos destinataires peuvent voir votre adresse IP publique et le lien cesse de fonctionner lorsque Discord se ferme ; utilisez-le uniquement avec des personnes de confiance. Avec GoFile, Pomf2, VikingFile ou Litterbox, les fichiers sont hébergés sur des serveurs tiers soumis à leurs propres règles, délais de conservation et éventuelles publicités (comme VikingFile). Vous êtes responsable des fichiers que vous partagez."
    }
};

const emojiRe = /[\p{Extended_Pictographic}\u{FE0F}]/u;
for (const lang of ["es", "en", "pt", "fr"]) {
    const entry = i18n[lang];
    if (!entry || typeof entry.short !== "string" || !entry.short.trim()) {
        throw new Error(`manifest.i18n.${lang}.short must be a non-empty string`);
    }
    if (typeof entry.summary !== "string" || !entry.summary.trim()) {
        throw new Error(`manifest.i18n.${lang}.summary must be a non-empty string`);
    }
    if (!Array.isArray(entry.advantages) || entry.advantages.length === 0 || entry.advantages.some(a => typeof a !== "string" || !a.trim())) {
        throw new Error(`manifest.i18n.${lang}.advantages must be a non-empty array of non-empty strings`);
    }
    if (entry.disclaimer !== undefined && (typeof entry.disclaimer !== "string" || !entry.disclaimer.trim())) {
        throw new Error(`manifest.i18n.${lang}.disclaimer must be a non-empty string when provided`);
    }
    const texts = [entry.short, entry.summary, ...entry.advantages, ...(entry.disclaimer ? [entry.disclaimer] : [])];
    if (texts.some(t => emojiRe.test(t))) {
        throw new Error(`manifest.i18n.${lang} must not contain emojis`);
    }
}

const manifest = {
    id: "DiscordP2P",
    name: "DiscordP2P",
    description: "Deja archivos o carpetas (.zip) en cola en el chat con PIN, autodestruccion, OpenSubtitles, GoFile, Pomf2, VikingFile y P2P hibrido (Iroh + WebRTC).",
    repo: "MVP-Savyn/DiscordP2P",
    version: rawVersion,
    ipcPrefix: "DiscordP2P",
    folderName: "src/userplugins/discordP2P",
    entrypoints,
    bin: "bin",
    sidecarBinary: null,
    icon: "icon.svg",
    csp: {},
    allowFrameEmbedding: [],
    i18n
};
fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");

if (typeof manifest.icon !== "string" || !manifest.icon || path.isAbsolute(manifest.icon) || manifest.icon.split(/[\\/]/).includes("..")) {
    throw new Error(`Invalid manifest.icon path: "${manifest.icon}"`);
}
const iconFullPath = path.resolve(outDir, manifest.icon);
if (!iconFullPath.startsWith(outDir + path.sep) || !fs.existsSync(iconFullPath) || !fs.statSync(iconFullPath).isFile()) {
    throw new Error(`Missing manifest.icon file: "${manifest.icon}"`);
}
const iconBytes = fs.statSync(iconFullPath).size;
if (iconBytes <= 0 || iconBytes > 64 * 1024) {
    throw new Error(`manifest.icon must be between 1 byte and 64 KB (got ${iconBytes} bytes)`);
}
if (manifest.icon.toLowerCase().endsWith(".svg")) {
    const iconText = fs.readFileSync(iconFullPath, "utf8");
    if (!iconText.includes("<svg") || emojiRe.test(iconText)) {
        throw new Error("manifest.icon SVG is invalid or contains emojis");
    }
}

for (const [key, relPath] of Object.entries(manifest.entrypoints)) {
    if (relPath !== null) {
        const fullPath = path.join(outDir, relPath);
        if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
            throw new Error(`manifest.json declares missing entrypoint "${key}": "${relPath}"`);
        }
    }
}

const files = fs.readdirSync(outDir);
for (const f of files) {
    const sz = fs.statSync(path.join(outDir, f)).size;
    console.log(`ADDON FILE: ${f} (${(sz / 1024).toFixed(1)} KB)`);
}
