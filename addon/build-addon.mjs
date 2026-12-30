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
    csp: {},
    allowFrameEmbedding: []
};
fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");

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
