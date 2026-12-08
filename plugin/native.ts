import { ConnectSrc, CspPolicies, ImageAndMediaSrc } from "@main/csp";
import { app, dialog, IpcMainInvokeEvent } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";

import { uploadToGofile, uploadToLitterbox } from "./nativeHosts";
import { cancelRustUpload, uploadViaRustCore } from "./nativeRustBridge";
import { closeRpcBridgeServer, ensureRpcBridgeServer, getActiveRpcState as getNativeRpcState } from "./nativeRpcBridge";
import {
    ensureHttpServer,
    getAllShares,
    getShareById,
    getTunnelState,
    installCloudflared,
    loadPersistedShares,
    pollBridgeRead as pollServerBridgeRead,
    regenerateQuickTunnel,
    regenerateShareToken,
    registerShare,
    setHidePreviewNames,
    startTunnel,
    stopTunnel,
    submitBridgeChunk as submitServerBridgeChunk,
    submitBridgeError as submitServerBridgeError,
    updateSharePolicy as updateServerSharePolicy,
    updateShareStatus,
    waitForUrlReady
} from "./nativeServer";
import { setTmdbApiKey as setNativeTmdbApiKey } from "./nativeTmdb";
import { checkLatestRelease, downloadAndLaunchUpdater } from "./nativeUpdater";
import { closeUpnpP2PServer, ensureAutoUpnpReceiverUrl } from "./nativeUpnp";
import { inferMimeType } from "./nativeUtils";
import { scanDirectoryForZip } from "./nativeZip";
import type { LitterboxExpiry, PickedNativeFile, ShareRecord, UploadProgress, WebFolderEntryMeta } from "./types";

CspPolicies["*.trycloudflare.com"] = ImageAndMediaSrc;
CspPolicies["litter.catbox.moe"] = ImageAndMediaSrc;
CspPolicies["*.gofile.io"] = ImageAndMediaSrc;
CspPolicies["0.peerjs.com"] = ConnectSrc;
CspPolicies["*.peerjs.com"] = ConnectSrc;
CspPolicies["wss://0.peerjs.com"] = ConnectSrc;
CspPolicies["wss://*.peerjs.com"] = ConnectSrc;

app.once("before-quit", () => {
    closeRpcBridgeServer();
    void closeUpnpP2PServer();
});

const uploadProgressMap = new Map<string, UploadProgress>();
const uploadAbortMap = new Map<string, AbortController>();

function setProgress(p: UploadProgress) {
    uploadProgressMap.set(p.taskId, p);
}

export async function cancelUpload(_: IpcMainInvokeEvent, taskId: string): Promise<boolean> {
    const ac = uploadAbortMap.get(taskId);
    let cancelled = false;
    if (ac) {
        ac.abort();
        uploadAbortMap.delete(taskId);
        cancelled = true;
    }
    const rustCancelled = await cancelRustUpload(taskId);
    return cancelled || rustCancelled;
}

export async function initNative(_: IpcMainInvokeEvent, hidePreviewNames: boolean, tmdbApiKey?: string) {
    setHidePreviewNames(Boolean(hidePreviewNames));
    if (typeof tmdbApiKey === "string") {
        setNativeTmdbApiKey(tmdbApiKey);
    }
    const srv = await ensureHttpServer();
    await ensureRpcBridgeServer();
    const shares = loadPersistedShares();
    const tunnel = await getTunnelState();
    return {
        port: srv.port,
        shares,
        tunnel
    };
}

export async function getActiveRpcState(_: IpcMainInvokeEvent) {
    return getNativeRpcState();
}

export async function checkForUpdates(_: IpcMainInvokeEvent) {
    return checkLatestRelease();
}

export async function runUpdater(_: IpcMainInvokeEvent, installerUrl?: string, fallbackReleaseUrl?: string) {
    return downloadAndLaunchUpdater(installerUrl, fallbackReleaseUrl);
}

export async function setTmdbApiKey(_: IpcMainInvokeEvent, key: string) {
    setNativeTmdbApiKey(key);
}

export async function pollBridgeRead(_: IpcMainInvokeEvent) {
    return pollServerBridgeRead();
}

export async function submitBridgeChunk(_: IpcMainInvokeEvent, reqId: string, data: Uint8Array) {
    return submitServerBridgeChunk(reqId, data);
}

export async function submitBridgeError(_: IpcMainInvokeEvent, reqId: string, message: string) {
    return submitServerBridgeError(reqId, message);
}

export async function setPrivacyPreview(_: IpcMainInvokeEvent, hidePreviewNames: boolean) {
    setHidePreviewNames(Boolean(hidePreviewNames));
}

export async function ensureAutoWebRtcReceiverUrl(_: IpcMainInvokeEvent): Promise<{ url: string | null; reason?: string; }> {
    const upnp = await ensureAutoUpnpReceiverUrl();
    if (upnp.url) return upnp;

    const tunnel = await getTunnelState();
    if (tunnel.running && tunnel.publicUrl) {
        return { url: `${tunnel.publicUrl}/p2p` };
    }

    return upnp;
}

export async function pickFiles(_: IpcMainInvokeEvent): Promise<PickedNativeFile[]> {
    const res = await dialog.showOpenDialog({
        title: "Seleccionar archivo(s) para añadir al chat",
        properties: ["openFile", "multiSelections"]
    });
    if (res.canceled || !res.filePaths.length) return [];

    const out: PickedNativeFile[] = [];
    for (const fp of res.filePaths) {
        try {
            const stat = await fs.promises.stat(fp);
            if (!stat.isFile()) continue;
            const filename = path.basename(fp);
            out.push({
                filePath: fp,
                filename,
                size: stat.size,
                mimeType: inferMimeType(filename),
                lastModified: stat.mtimeMs
            });
        } catch {
            // ignore unreadable files
        }
    }
    return out;
}

export async function pickFolder(_: IpcMainInvokeEvent): Promise<PickedNativeFile | null> {
    const res = await dialog.showOpenDialog({
        title: "Seleccionar carpeta para compartir como .zip",
        properties: ["openDirectory"]
    });
    if (res.canceled || !res.filePaths.length) return null;
    return inspectFolder(_, res.filePaths[0]);
}

export async function inspectFolder(_: IpcMainInvokeEvent, dirPath: string): Promise<PickedNativeFile | null> {
    try {
        const plan = await scanDirectoryForZip(dirPath);
        return {
            folderPath: plan.folderPath,
            filename: plan.zipFilename,
            size: plan.totalZipBytes,
            mimeType: "application/zip",
            lastModified: Date.now(),
            fileCount: plan.fileCount,
            sampleFiles: plan.sampleFiles
        };
    } catch {
        return null;
    }
}

export async function getTunnelStatus(_: IpcMainInvokeEvent) {
    return getTunnelState();
}

export async function installCloudflaredBinary(_: IpcMainInvokeEvent) {
    const binPath = await installCloudflared();
    const tunnel = await getTunnelState();
    return { binPath, tunnel };
}

export async function startCloudflareTunnel(
    _: IpcMainInvokeEvent,
    mode: "quick" | "named",
    namedToken?: string,
    namedHostname?: string
) {
    return startTunnel({ mode, namedToken, namedHostname });
}

export async function stopCloudflareTunnel(_: IpcMainInvokeEvent) {
    return stopTunnel();
}

export async function regenerateCloudflareTunnel(_: IpcMainInvokeEvent) {
    return regenerateQuickTunnel();
}

export async function waitForShareUrlReady(_: IpcMainInvokeEvent, url: string, maxWaitMs?: number): Promise<boolean> {
    return waitForUrlReady(url, maxWaitMs);
}

export async function createShareRecord(
    _: IpcMainInvokeEvent,
    input: {
        id?: string;
        token?: string;
        filename: string;
        size: number;
        mimeType?: string;
        lastModified?: number;
        filePath?: string;
        folderPath?: string;
        fileCount?: number;
        sampleFiles?: string[];
        webFolderEntries?: WebFolderEntryMeta[];
        provider: ShareRecord["provider"];
        url: string;
        expiresAt?: number;
        pin?: string;
        maxDownloads?: number;
    }
) {
    return registerShare(input);
}

export async function listShares(_: IpcMainInvokeEvent) {
    return getAllShares();
}

export async function setShareStatus(_: IpcMainInvokeEvent, id: string, status: ShareRecord["status"]) {
    return updateShareStatus(id, status);
}

export async function updateSharePolicy(
    _: IpcMainInvokeEvent,
    id: string,
    policy: { expiresAt?: number | null; maxDownloads?: number | null; pin?: string | null; }
) {
    return updateServerSharePolicy(id, policy);
}

export async function regenerateShareLink(_: IpcMainInvokeEvent, id: string) {
    return regenerateShareToken(id);
}

export async function getUploadProgress(_: IpcMainInvokeEvent, taskId: string): Promise<UploadProgress | null> {
    return uploadProgressMap.get(taskId) ?? null;
}

export async function uploadToProvider(
    _: IpcMainInvokeEvent,
    input: {
        taskId: string;
        provider: "litterbox" | "gofile";
        filename: string;
        size: number;
        mimeType: string;
        lastModified?: number;
        filePath?: string;
        folderPath?: string;
        fileCount?: number;
        sampleFiles?: string[];
        webFolderEntries?: WebFolderEntryMeta[];
        bridgeShareId?: string;
        litterboxExpiry?: LitterboxExpiry;
    }
): Promise<ShareRecord> {
    try {
        if (input.filePath && !fs.existsSync(input.filePath)) {
            throw new Error("El archivo ya no existe en disco.");
        }
        if (input.folderPath && !fs.existsSync(input.folderPath)) {
            throw new Error("La carpeta ya no existe en disco.");
        }

        let url = "";
        let expiresAt: number | undefined;
        const ac = new AbortController();
        uploadAbortMap.set(input.taskId, ac);

        try {
            const rustRes = await uploadViaRustCore(
                {
                    taskId: input.taskId,
                    provider: input.provider,
                    filename: input.filename,
                    filePath: input.filePath,
                    folderPath: input.folderPath,
                    expiry: input.litterboxExpiry ?? "24h"
                },
                setProgress
            );
            if (rustRes) {
                url = rustRes.url;
                expiresAt = rustRes.expiresAt;
            } else if (input.provider === "litterbox") {
                const res = await uploadToLitterbox(
                    {
                        taskId: input.taskId,
                        filename: input.filename,
                        size: input.size,
                        mimeType: input.mimeType,
                        filePath: input.filePath,
                        folderPath: input.folderPath,
                        webFolderEntries: input.webFolderEntries,
                        bridgeShareId: input.bridgeShareId,
                        expiry: input.litterboxExpiry ?? "24h",
                        signal: ac.signal
                    },
                    setProgress
                );
                url = res.url;
                expiresAt = res.expiresAt;
            } else {
                const res = await uploadToGofile(
                    {
                        taskId: input.taskId,
                        filename: input.filename,
                        size: input.size,
                        mimeType: input.mimeType,
                        filePath: input.filePath,
                        folderPath: input.folderPath,
                        webFolderEntries: input.webFolderEntries,
                        bridgeShareId: input.bridgeShareId,
                        signal: ac.signal
                    },
                    setProgress
                );
                url = res.url;
            }
        } finally {
            uploadAbortMap.delete(input.taskId);
        }

        if (input.bridgeShareId && getShareById(input.bridgeShareId)) {
            updateShareStatus(input.bridgeShareId, "revoked");
        }

        return registerShare({
            filename: input.filename,
            size: input.size,
            mimeType: input.mimeType,
            lastModified: input.lastModified,
            filePath: input.filePath,
            folderPath: input.folderPath,
            fileCount: input.fileCount,
            sampleFiles: input.sampleFiles,
            provider: input.provider,
            url,
            expiresAt
        });
    } catch (err: any) {
        const message = err?.message || String(err);
        setProgress({
            taskId: input.taskId,
            provider: input.provider,
            filename: input.filename,
            loaded: 0,
            total: input.size,
            stage: "error",
            error: message
        });
        throw err;
    }
}
