/*
 * DiscordP2P Non-Destructive Add-on Chain-Loader (GPL-3.0)
 * Loads DiscordP2P dynamically on top of an existing Vencord or Equicord install
 * WITHOUT replacing it, WITHOUT touching its files, and surviving its auto-updates!
 */
"use strict";

const electron = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { app, ipcMain, session } = electron;

const ADDON_DIR = __dirname;
const HOME_DIR = os.homedir();

function getDataBaseDir() {
    if (process.platform === "win32") {
        return process.env.LOCALAPPDATA || path.join(HOME_DIR, "AppData", "Local");
    }
    if (process.platform === "darwin") {
        return path.join(HOME_DIR, "Library", "Application Support");
    }
    return process.env.XDG_DATA_HOME || path.join(HOME_DIR, ".local", "share");
}

function getConfigBaseDir() {
    if (process.platform === "win32") {
        return process.env.APPDATA || path.join(HOME_DIR, "AppData", "Roaming");
    }
    if (process.platform === "darwin") {
        return path.join(HOME_DIR, "Library", "Application Support");
    }
    return process.env.XDG_CONFIG_HOME || path.join(HOME_DIR, ".config");
}

const DATA_BASE = getDataBaseDir();
const CONFIG_BASE = getConfigBaseDir();
const TARGET_CONFIG_PATH = path.join(DATA_BASE, "DiscordP2P", "addon-target.json");
const RUNTIME_LOG_PATH = path.join(DATA_BASE, "DiscordP2P", "addon-runtime.log");

function logRuntime(msg, reset = false) {
    try {
        const line = `[${new Date().toISOString()}] ${msg}\n`;
        fs.mkdirSync(path.dirname(RUNTIME_LOG_PATH), { recursive: true });
        if (reset) fs.writeFileSync(RUNTIME_LOG_PATH, line, "utf8");
        else fs.appendFileSync(RUNTIME_LOG_PATH, line, "utf8");
    } catch {}
}

function makeSyncCaptureEvent(realEvent) {
    const capture = Object.create(realEvent);
    let capturedValue;
    let hasValue = false;
    Object.defineProperty(capture, "returnValue", {
        configurable: true,
        enumerable: true,
        get() {
            return capturedValue;
        },
        set(val) {
            capturedValue = val;
            hasValue = true;
        }
    });
    return {
        capture,
        getValue: () => capturedValue,
        hasValue: () => hasValue
    };
}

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
        path.join(CONFIG_BASE, "Equicord", "dist", "desktop", "patcher.js"),
        path.join(CONFIG_BASE, "Equicord", "dist", "patcher.js"),
        path.join(CONFIG_BASE, "Vencord", "dist", "patcher.js"),
        path.join(CONFIG_BASE, "Vencord", "dist", "desktop", "patcher.js")
    );
    if (process.platform === "linux") {
        candidates.push(
            path.join(HOME_DIR, ".var", "app", "com.discordapp.Discord", "config", "Equicord", "dist", "desktop", "patcher.js"),
            path.join(HOME_DIR, ".var", "app", "com.discordapp.Discord", "config", "Equicord", "dist", "patcher.js"),
            path.join(HOME_DIR, ".var", "app", "com.discordapp.Discord", "config", "Vencord", "dist", "patcher.js"),
            path.join(HOME_DIR, "snap", "discord", "current", ".config", "Equicord", "dist", "desktop", "patcher.js"),
            path.join(HOME_DIR, "snap", "discord", "current", ".config", "Vencord", "dist", "patcher.js"),
            "/usr/share/vencord/patcher.js",
            "/usr/lib/vencord/patcher.js"
        );
    }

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

    // 2. Intercept Vencord/Equicord's 3 standard IPC endpoints non-destructively.
    //    CRITICAL: In Electron, assigning event.returnValue immediately sends the sync IPC reply
    //    and returnValue is write-only. We pass a capture proxy to the original listener so we can
    //    safely read and augment the payload before writing real event.returnValue ONCE!
    const wrapSyncListener = (channel, listener) => {
        if (channel === "VencordGetPluginIpcMethodMap") {
            return (event, ...args) => {
                const { capture, getValue } = makeSyncCaptureEvent(event);
                try {
                    listener(capture, ...args);
                } catch (err) {
                    logRuntime("ERROR in original VencordGetPluginIpcMethodMap: " + (err?.stack || err));
                }
                const origVal = getValue();
                const base = (origVal && typeof origVal === "object") ? origVal : {};
                const merged = base.DiscordP2P ? base : { ...base, DiscordP2P: dp2pMappings };
                logRuntime(`IPC VencordGetPluginIpcMethodMap merged (keys=${Object.keys(merged).length}, hasDiscordP2P=${Boolean(merged.DiscordP2P)})`);
                event.returnValue = merged;
            };
        }

        if (channel === "VencordPreloadGetRendererJs") {
            return (event, ...args) => {
                const { capture, getValue } = makeSyncCaptureEvent(event);
                try {
                    listener(capture, ...args);
                } catch (err) {
                    logRuntime("ERROR in original VencordPreloadGetRendererJs: " + (err?.stack || err));
                }
                let js = typeof getValue() === "string" ? getValue() : "";
                if (!js) {
                    logRuntime("WARN VencordPreloadGetRendererJs returned empty string");
                    event.returnValue = js;
                    return;
                }
                if (js.includes("[DiscordP2P Add-on]")) {
                    event.returnValue = js;
                    return;
                }
                try {
                    // Inject DiscordP2P into PluginMeta so Vencord/Equicord Plugins modal works seamlessly
                    const metaRe = /(\[[A-Za-z0-9_$]+\.name\]:\{folderName:"(?:src\/plugins\/)?_core\/settings\.tsx",userPlugin:!1\})/;
                    const metaMatched = metaRe.test(js);
                    if (metaMatched && !js.includes('DiscordP2P:{folderName:')) {
                        js = js.replace(metaRe, 'DiscordP2P:{folderName:"src/userplugins/discordP2P",userPlugin:!0},$1');
                    }

                    const addonJs = fs.readFileSync(path.join(ADDON_DIR, "addon-renderer.js"), "utf8");
                    logRuntime(`IPC VencordPreloadGetRendererJs injected (base=${js.length}, addon=${addonJs.length}, metaMatched=${metaMatched})`);
                    event.returnValue = js + "\n;\n" + addonJs;
                } catch (err) {
                    logRuntime("ERROR injecting addon-renderer.js: " + (err?.stack || err));
                    console.error("[DiscordP2P Add-on] Error inyectando addon-renderer.js:", err);
                    event.returnValue = js;
                }
            };
        }

        return listener;
    };

    const origOn = ipcMain.on.bind(ipcMain);
    const origAddListener = typeof ipcMain.addListener === "function" ? ipcMain.addListener.bind(ipcMain) : origOn;
    ipcMain.on = function (channel, listener) {
        return origOn(channel, wrapSyncListener(channel, listener));
    };
    ipcMain.addListener = function (channel, listener) {
        return origAddListener(channel, wrapSyncListener(channel, listener));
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
                    logRuntime("ERROR injecting addon-renderer.css: " + (err?.stack || err));
                    console.error("[DiscordP2P Add-on] Error inyectando addon-renderer.css:", err);
                }
                return css;
            });
        }
        return origHandle(channel, listener);
    };

    // 3. Register lightweight preload (exposes webUtils.getPathForFile) + preserve CSP overrides
    const cspPolicies = globalThis.__DP2P_CSP_POLICIES__ || {};
    const hostEntries = Object.entries(cspPolicies);
    const preloadPath = path.join(ADDON_DIR, "addon-preload.js");

    app.whenReady().then(() => {
        if (fs.existsSync(preloadPath)) {
            try {
                if (typeof session.defaultSession.registerPreloads === "function") {
                    session.defaultSession.registerPreloads([{ type: "frame", id: "dp2p-preload", filePath: preloadPath }]);
                    logRuntime("Registered addon-preload.js via session.registerPreloads");
                } else if (typeof session.defaultSession.setPreloads === "function") {
                    const existing = session.defaultSession.getPreloads?.() || [];
                    if (!existing.includes(preloadPath)) {
                        session.defaultSession.setPreloads([...existing, preloadPath]);
                        logRuntime("Registered addon-preload.js via session.setPreloads");
                    }
                }
            } catch (err) {
                logRuntime("WARN addon-preload registration failed: " + (err?.message || err));
            }
        }

        if (hostEntries.length > 0) {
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
        }
    }).catch(() => {});
}

const targetPatcher = resolveOriginalPatcher();
logRuntime("Booting chain-loader (addonDir=" + ADDON_DIR + ", targetPatcher=" + (targetPatcher || "NONE") + ")", true);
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
