/*
 * DiscordP2P Non-Destructive Add-on Chain-Loader (GPL-3.0)
 * Loads DiscordP2P dynamically on top of an existing Vencord or Equicord install
 * WITHOUT replacing it, WITHOUT touching its files, and surviving its auto-updates!
 */
"use strict";

const electron = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const { app, ipcMain, session } = electron;

const ADDON_DIR = __dirname;
const LOCAL_APP_DATA = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || "", "AppData", "Local");
const APP_DATA = process.env.APPDATA || path.join(process.env.USERPROFILE || "", "AppData", "Roaming");
const TARGET_CONFIG_PATH = path.join(LOCAL_APP_DATA, "DiscordP2P", "addon-target.json");

function resolveOriginalPatcher() {
    const candidates = [];
    try {
        if (fs.existsSync(TARGET_CONFIG_PATH)) {
            const cfg = JSON.parse(fs.readFileSync(TARGET_CONFIG_PATH, "utf8").replace(/^\uFEFF/, ""));
            if (cfg && typeof cfg.targetPatcher === "string" && cfg.targetPatcher.trim()) {
                candidates.push(cfg.targetPatcher.trim());
            }
        }
    } catch (err) {
        console.error("[DiscordP2P Add-on] Error leyendo addon-target.json:", err);
    }

    // Safe fallbacks if the user moved or reinstalled Vencord/Equicord to standard locations
    candidates.push(
        path.join(APP_DATA, "Equicord", "dist", "desktop", "patcher.js"),
        path.join(APP_DATA, "Equicord", "dist", "patcher.js"),
        path.join(APP_DATA, "Vencord", "dist", "patcher.js")
    );

    const selfPath = path.resolve(__filename).toLowerCase();
    for (const c of candidates) {
        try {
            if (!c) continue;
            const resolved = path.resolve(c);
            if (resolved.toLowerCase() === selfPath) continue;
            if (fs.existsSync(resolved)) return resolved;
        } catch {}
    }
    return null;
}

function setupDiscordP2PAddonHooks() {
    let nativeMethods = {};
    try {
        nativeMethods = require(path.join(ADDON_DIR, "addon-native.cjs")) || {};
    } catch (err) {
        console.error("[DiscordP2P Add-on] Error cargando addon-native.cjs:", err);
        return;
    }

    // 1. Register native IPC handlers for DiscordP2P
    const dp2pMappings = {};
    for (const [methodName, fn] of Object.entries(nativeMethods)) {
        if (typeof fn !== "function") continue;
        const channel = `VencordPluginNative_DiscordP2P_${methodName}`;
        try {
            ipcMain.removeHandler(channel);
        } catch {}
        ipcMain.handle(channel, fn);
        dp2pMappings[methodName] = channel;
    }

    // 2. Intercept Vencord/Equicord's 3 standard IPC endpoints non-destructively
    const origOn = ipcMain.on.bind(ipcMain);
    ipcMain.on = function (channel, listener) {
        if (channel === "VencordGetPluginIpcMethodMap") {
            return origOn(channel, (event, ...args) => {
                listener(event, ...args);
                try {
                    const base = (event.returnValue && typeof event.returnValue === "object")
                        ? event.returnValue
                        : {};
                    if (!base.DiscordP2P) {
                        event.returnValue = { ...base, DiscordP2P: dp2pMappings };
                    }
                } catch (err) {
                    console.error("[DiscordP2P Add-on] Error inyectando PluginIpcMethodMap:", err);
                }
            });
        }

        if (channel === "VencordPreloadGetRendererJs") {
            return origOn(channel, (event, ...args) => {
                listener(event, ...args);
                try {
                    let js = typeof event.returnValue === "string" ? event.returnValue : "";
                    if (!js || js.includes("[DiscordP2P Add-on]")) return;

                    // Inject DiscordP2P into PluginMeta so Vencord/Equicord Plugins modal never crashes
                    const metaRe = /(\[[A-Za-z0-9_$]+\.name\]:\{folderName:"(?:src\/plugins\/)?_core\/settings\.tsx",userPlugin:!1\})/;
                    if (metaRe.test(js) && !js.includes('DiscordP2P:{folderName:')) {
                        js = js.replace(metaRe, 'DiscordP2P:{folderName:"src/userplugins/discordP2P",userPlugin:!0},$1');
                    }

                    const addonJs = fs.readFileSync(path.join(ADDON_DIR, "addon-renderer.js"), "utf8");
                    event.returnValue = js + "\n;\n" + addonJs;
                } catch (err) {
                    console.error("[DiscordP2P Add-on] Error inyectando addon-renderer.js:", err);
                }
            });
        }

        return origOn(channel, listener);
    };

    const origHandle = ipcMain.handle.bind(ipcMain);
    ipcMain.handle = function (channel, listener) {
        if (channel === "VencordGetRendererCss") {
            return origHandle(channel, async (event, ...args) => {
                const css = await listener(event, ...args);
                try {
                    const cssPath = path.join(ADDON_DIR, "addon-renderer.css");
                    if (fs.existsSync(cssPath)) {
                        const addonCss = fs.readFileSync(cssPath, "utf8");
                        return (typeof css === "string" ? css : "") + "\n" + addonCss;
                    }
                } catch (err) {
                    console.error("[DiscordP2P Add-on] Error inyectando addon-renderer.css:", err);
                }
                return css;
            });
        }
        return origHandle(channel, listener);
    };

    // 3. Preserve Vencord/Equicord CSP handler while adding DiscordP2P's allowed domains
    const cspPolicies = globalThis.__DP2P_CSP_POLICIES__ || {};
    const hostEntries = Object.entries(cspPolicies);
    if (hostEntries.length > 0) {
        app.whenReady().then(() => {
            try {
                const wr = session.defaultSession.webRequest;
                const origOnHeaders = wr.onHeadersReceived.bind(wr);
                const appendCsp = (headers) => {
                    if (!headers) return headers;
                    const key = Object.keys(headers).find(k => k.toLowerCase() === "content-security-policy");
                    if (!key || !Array.isArray(headers[key]) || !headers[key][0]) return headers;
                    let policy = String(headers[key][0]);
                    for (const [host, directives] of hostEntries) {
                        for (const dir of directives) {
                            const re = new RegExp(`(${dir}\\b[^;]*)`, "i");
                            if (re.test(policy) && !policy.includes(host)) {
                                policy = policy.replace(re, `$1 ${host}`);
                            }
                        }
                    }
                    headers[key] = [policy];
                    return headers;
                };

                // Chain our CSP extension on top of any listener Vencord/Equicord registers
                wr.onHeadersReceived = function (filterOrListener, maybeListener) {
                    const hasFilter = typeof filterOrListener !== "function";
                    const userListener = hasFilter ? maybeListener : filterOrListener;
                    if (typeof userListener !== "function") {
                        return origOnHeaders(filterOrListener, maybeListener);
                    }
                    const wrapped = (details, callback) => {
                        userListener(details, (res) => {
                            try {
                                if (res && res.responseHeaders) {
                                    res.responseHeaders = appendCsp(res.responseHeaders);
                                }
                            } catch {}
                            callback(res);
                        });
                    };
                    return hasFilter ? origOnHeaders(filterOrListener, wrapped) : origOnHeaders(wrapped);
                };
            } catch (err) {
                console.error("[DiscordP2P Add-on] Error configurando CSP:", err);
            }
        }).catch(() => {});
    }
}

const targetPatcher = resolveOriginalPatcher();
if (targetPatcher) {
    setupDiscordP2PAddonHooks();
    console.log("[DiscordP2P Add-on] Cargando cliente original intacto:", targetPatcher);
    require(targetPatcher);
} else {
    // Emergency safety: boot original Discord app.asar so Discord NEVER gets stuck
    console.error("[DiscordP2P Add-on] No se encontró Vencord/Equicord original; iniciando Discord normal.");
    const injectorPath = require.main.filename;
    const asarName = require.main.path.endsWith("app.asar") ? "_app.asar" : "app.asar";
    const asarPath = path.join(path.dirname(injectorPath), "..", asarName);
    const discordPkg = require(path.join(asarPath, "package.json"));
    require.main.filename = path.join(asarPath, discordPkg.main);
    app.setAppPath(asarPath);
    require(require.main.filename);
}
