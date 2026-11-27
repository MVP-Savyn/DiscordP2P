import { Activity } from "@vencord/discord-types";
import { ActivityFlags, ActivityStatusDisplayType, ActivityType } from "@vencord/discord-types/enums";
import { ApplicationAssetUtils, FluxDispatcher } from "@webpack/common";

import { Native } from "./controller";
import { settings } from "./settings";
import type { BrowserRpcState } from "./types";

const SOCKET_ID = "DiscordP2P";
const POLL_INTERVAL_MS = 2500;
const SEEK_DRIFT_MS = 3500;

const assetIdCache = new Map<string, string>();
let pollTimer: number | null = null;
let lastSignature = "";
let lastSentStartMs: number | null = null;
let lastSyncedTmdbKey: string | null = null;
let rpcActive = false;

async function resolveAssetId(appId: string, keyOrUrl: string): Promise<string | undefined> {
    const cacheKey = `${appId}::${keyOrUrl}`;
    if (assetIdCache.has(cacheKey)) return assetIdCache.get(cacheKey);
    try {
        const ids = await ApplicationAssetUtils.fetchAssetIds(appId, [keyOrUrl]);
        const resolved = ids?.[0];
        if (resolved) {
            assetIdCache.set(cacheKey, resolved);
            return resolved;
        }
    } catch {
        // ignore asset resolution errors
    }
    return undefined;
}

function clearActivity() {
    if (!rpcActive) return;
    rpcActive = false;
    lastSignature = "";
    lastSentStartMs = null;
    FluxDispatcher.dispatch({
        type: "LOCAL_ACTIVITY_UPDATE",
        socketId: SOCKET_ID,
        activity: null
    });
}

function buildStateLine(rpc: BrowserRpcState): string {
    const parts: string[] = [];
    if (rpc.paused) parts.push("⏸ Pausado");
    if (rpc.epInfo) parts.push(rpc.epInfo);
    if (rpc.partyActive) {
        const count = Math.max(1, rpc.viewers);
        parts.push(`Watch Together! • ${count} viendo`);
    } else if (!rpc.paused && !rpc.epInfo) {
        parts.push("Reproduciendo");
    }
    return parts.join(" • ").slice(0, 128);
}

async function syncOnce() {
    const currentTmdbKey = (settings.store.tmdbApiKey || "").trim();
    if (lastSyncedTmdbKey !== null && currentTmdbKey !== lastSyncedTmdbKey) {
        lastSyncedTmdbKey = currentTmdbKey;
        void Native.setTmdbApiKey(currentTmdbKey).catch(() => {});
    } else if (lastSyncedTmdbKey === null) {
        lastSyncedTmdbKey = currentTmdbKey;
    }

    if (!settings.store.enableRichPresence) {
        clearActivity();
        return;
    }

    let rpc: BrowserRpcState | null = null;
    try {
        rpc = await Native.getActiveRpcState();
    } catch {
        return;
    }

    if (!rpc) {
        clearActivity();
        return;
    }

    const appId = (settings.store.rpcClientId || "1512598323725602878").trim() || "1512598323725602878";
    const repoUrl = (settings.store.rpcRepoUrl || "").trim();
    const showTmdbBtn = Boolean(settings.store.rpcShowTmdbButton && rpc.tmdbUrl);
    const showRepoBtn = Boolean(settings.store.rpcShowRepoButton && /^https?:\/\//i.test(repoUrl));

    const nowMs = Date.now();
    const elapsedSec = rpc.paused
        ? rpc.currentTime
        : rpc.currentTime + Math.max(0, (nowMs - rpc.updatedAtMs) / 1000);
    const computedStartMs = !rpc.paused && rpc.duration > 0
        ? Math.round(nowMs - elapsedSec * 1000)
        : null;
    const computedEndMs = computedStartMs !== null
        ? Math.round(computedStartMs + rpc.duration * 1000)
        : null;

    const stateLine = buildStateLine(rpc);
    const sig = JSON.stringify([
        appId,
        rpc.title,
        stateLine,
        rpc.posterUrl,
        rpc.tmdbUrl,
        rpc.paused,
        rpc.partyActive,
        rpc.viewers,
        showTmdbBtn,
        showRepoBtn,
        repoUrl
    ]);

    const startDrifted = computedStartMs !== null && (
        lastSentStartMs === null || Math.abs(computedStartMs - lastSentStartMs) > SEEK_DRIFT_MS
    );

    if (rpcActive && sig === lastSignature && !startDrifted) {
        return;
    }

    const activity: Activity = {
        application_id: appId,
        name: rpc.title,
        details: rpc.title,
        state: stateLine,
        status_display_type: ActivityStatusDisplayType.NAME,
        type: ActivityType.WATCHING,
        flags: ActivityFlags.INSTANCE
    };

    if (computedStartMs !== null && computedEndMs !== null && computedEndMs > computedStartMs) {
        activity.timestamps = {
            start: computedStartMs,
            end: computedEndMs
        };
    }

    const imageSource = rpc.posterUrl || "mpv-icon";
    const largeImage = await resolveAssetId(appId, imageSource);
    if (largeImage) {
        activity.assets = {
            large_image: largeImage,
            large_text: rpc.title
        };
    }

    const buttons: string[] = [];
    const buttonUrls: string[] = [];
    if (showTmdbBtn && rpc.tmdbUrl) {
        buttons.push("Ver información");
        buttonUrls.push(rpc.tmdbUrl);
    }
    if (showRepoBtn && repoUrl) {
        buttons.push("DiscordP2P");
        buttonUrls.push(repoUrl);
    }
    if (buttons.length > 0) {
        activity.buttons = buttons;
        activity.metadata = { button_urls: buttonUrls };
    }

    lastSignature = sig;
    lastSentStartMs = computedStartMs;
    rpcActive = true;

    FluxDispatcher.dispatch({
        type: "LOCAL_ACTIVITY_UPDATE",
        socketId: SOCKET_ID,
        activity
    });
}

export function startBrowserRpcSync() {
    stopBrowserRpcSync();
    void syncOnce();
    pollTimer = window.setInterval(() => {
        void syncOnce();
    }, POLL_INTERVAL_MS);
}

export function stopBrowserRpcSync() {
    if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
    clearActivity();
}

export function refreshBrowserRpcNow() {
    lastSignature = "";
    void syncOnce();
}
