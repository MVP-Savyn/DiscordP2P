"use strict";
try {
    const electron = require("electron");
    const contextBridge = electron.contextBridge;
    const webUtils = electron.webUtils;
    if (contextBridge && webUtils && typeof webUtils.getPathForFile === "function") {
        contextBridge.exposeInMainWorld("__DP2P_PRELOAD__", {
            getPathForFile(file) {
                try {
                    const p = webUtils.getPathForFile(file);
                    return typeof p === "string" && p.length > 0 ? p : undefined;
                } catch {
                    return undefined;
                }
            }
        });
    }
} catch {}
