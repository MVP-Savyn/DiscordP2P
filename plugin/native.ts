import { ConnectSrc, CspPolicies, ImageAndMediaSrc } from "@main/csp";
import { app, BrowserWindow, dialog, IpcMainInvokeEvent, shell } from "electron";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
    cancelNativeDownload,
    dismissNativeDownload,
    listNativeDownloads,
    pauseNativeDownload,
    resumeNativeDownload,
    startNativeDownload
} from "./nativeDownloader";
import { deleteFromGofile, uploadToGofile, uploadToLitterbox, uploadToPomf2, uploadToVikingFile } from "./nativeHosts";
import { ensureIrohHelper, findIrohBinaryPath, getIrohStatus as getNativeIrohStatus, type IrohStatus, stopIrohHelper } from "./nativeIroh";
import { closeRpcBridgeServer, ensureRpcBridgeServer, getActiveRpcState as getNativeRpcState } from "./nativeRpcBridge";
import {
    closeP2pStreamProxy as closeServerP2pStreamProxy,
    createP2pStreamProxy as createServerP2pStreamProxy,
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
import { closeUpnpP2PServer, ensureAutoUpnpReceiverUrl } from "./nativeUpnp";
import { inferMimeType } from "./nativeUtils";
import { scanDirectoryForZip, scanFilesForZip } from "./nativeZip";
import type { DownloadStartInput, DownloadTask, FirewallStatus, LitterboxExpiry, PickedNativeFile, ShareRecord, UploadProgress, WebFolderEntryMeta } from "./types";

CspPolicies["*.trycloudflare.com"] = ImageAndMediaSrc;
CspPolicies["litter.catbox.moe"] = ImageAndMediaSrc;
CspPolicies["pomf2.lain.la"] = ImageAndMediaSrc;
CspPolicies["*.gofile.io"] = ImageAndMediaSrc;
CspPolicies["*.vikingfile.com"] = ImageAndMediaSrc;
CspPolicies["vikingfile.com"] = ImageAndMediaSrc;
CspPolicies["0.peerjs.com"] = ConnectSrc;
CspPolicies["*.peerjs.com"] = ConnectSrc;
CspPolicies["wss://0.peerjs.com"] = ConnectSrc;
CspPolicies["wss://*.peerjs.com"] = ConnectSrc;
CspPolicies["api.themoviedb.org"] = ConnectSrc;
CspPolicies["image.tmdb.org"] = ["connect-src", "img-src"];
CspPolicies["opensubtitles-v3.strem.io"] = ConnectSrc;
CspPolicies["http://127.0.0.1:*"] = [...new Set([...(CspPolicies["http://127.0.0.1:*"] || []), ...ImageAndMediaSrc])];
CspPolicies["127.0.0.1:*"] = [...new Set([...(CspPolicies["127.0.0.1:*"] || []), ...ImageAndMediaSrc])];

app.once("before-quit", () => {
    closeRpcBridgeServer();
    stopIrohHelper();
    void closeUpnpP2PServer();
    if (pipWindow && !pipWindow.isDestroyed()) {
        try { pipWindow.close(); } catch {}
        pipWindow = null;
    }
});

export async function getIrohStatus(_?: IpcMainInvokeEvent): Promise<IrohStatus> {
    return getNativeIrohStatus();
}

export async function ensureIroh(_?: IpcMainInvokeEvent): Promise<IrohStatus> {
    const srv = await ensureHttpServer();
    return ensureIrohHelper(srv.port);
}

let pipWindow: BrowserWindow | null = null;

export async function createP2pStreamProxy(
    _: IpcMainInvokeEvent,
    input: { filename: string; size: number; mimeType?: string; }
) {
    return createServerP2pStreamProxy(input);
}

export async function closeP2pStreamProxy(
    _: IpcMainInvokeEvent,
    streamId: string
): Promise<boolean> {
    return closeServerP2pStreamProxy(streamId);
}

export async function openFloatingPip(
    _: IpcMainInvokeEvent,
    targetUrl: string,
    width = 480,
    height = 270
): Promise<boolean> {
    try {
        const parsed = new URL(targetUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
        const w = Math.max(240, Math.min(1280, Math.round(width || 480)));
        const h = Math.max(135, Math.min(720, Math.round(height || 270)));
        const ratio = w / h;

        if (pipWindow && !pipWindow.isDestroyed()) {
            pipWindow.setAspectRatio(ratio);
            pipWindow.setSize(w, h);
            await pipWindow.loadURL(parsed.toString());
            pipWindow.show();
            pipWindow.focus();
            return true;
        }

        pipWindow = new BrowserWindow({
            width: w,
            height: h,
            minWidth: 240,
            minHeight: 135,
            frame: true,
            autoHideMenuBar: true,
            alwaysOnTop: true,
            resizable: true,
            backgroundColor: "#000000",
            title: "DiscordP2P PiP",
            webPreferences: {
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true
            }
        });
        pipWindow.setAlwaysOnTop(true, "screen-saver");
        pipWindow.setAspectRatio(ratio);
        pipWindow.on("closed", () => {
            pipWindow = null;
        });
        await pipWindow.loadURL(parsed.toString());
        return true;
    } catch {
        return false;
    }
}

const uploadProgressMap = new Map<string, UploadProgress>();
const uploadAbortMap = new Map<string, AbortController>();

function setProgress(p: UploadProgress) {
    uploadProgressMap.set(p.taskId, p);
}

export async function cancelUpload(_: IpcMainInvokeEvent, taskId: string): Promise<boolean> {
    const ac = uploadAbortMap.get(taskId);
    if (ac) {
        ac.abort();
        uploadAbortMap.delete(taskId);
        return true;
    }
    return false;
}

export async function checkFirewallStatus(_?: IpcMainInvokeEvent): Promise<FirewallStatus> {
    if (process.platform !== "win32") {
        return { supported: false, allowed: true };
    }
    const exePath = path.resolve(process.execPath);
    const psScript = [
        "$ErrorActionPreference = 'SilentlyContinue'",
        "$target = [System.IO.Path]::GetFullPath($env:DP2P_FW_EXE).ToLowerInvariant()",
        "$filters = @(Get-NetFirewallApplicationFilter | Where-Object {",
        "  $_.Program -and ($_.Program -ne 'Any') -and ([System.Environment]::ExpandEnvironmentVariables($_.Program).Trim('\"').ToLowerInvariant() -eq $target)",
        "})",
        "if ($filters.Count -eq 0) { Write-Output 'NONE'; exit 0 }",
        "$rules = @($filters | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Enabled -eq 'True' })",
        "$hasBlock = @($rules | Where-Object { $_.Action -eq 'Block' }).Count -gt 0",
        "$hasAllow = @($rules | Where-Object { $_.Action -eq 'Allow' }).Count -gt 0",
        "if ($hasAllow -and -not $hasBlock) { Write-Output 'ALLOWED' } else { Write-Output 'BLOCKED' }"
    ].join("; ");

    return new Promise<FirewallStatus>(resolve => {
        execFile(
            "powershell.exe",
            ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", psScript],
            {
                windowsHide: true,
                timeout: 10_000,
                env: { ...process.env, DP2P_FW_EXE: exePath }
            },
            (err, stdout) => {
                if (err) {
                    resolve({ supported: true, allowed: false });
                    return;
                }
                const out = String(stdout || "").trim().toUpperCase();
                resolve({ supported: true, allowed: out === "ALLOWED" });
            }
        );
    });
}

export async function allowInFirewall(_?: IpcMainInvokeEvent): Promise<FirewallStatus> {
    if (process.platform !== "win32") {
        return { supported: false, allowed: true };
    }
    const exePath = path.resolve(process.execPath);
    const irohBin = findIrohBinaryPath();
    const escapedExe = exePath.replace(/'/g, "''");
    const escapedIroh = irohBin ? path.resolve(irohBin).replace(/'/g, "''") : "";
    const tmpScriptPath = path.join(os.tmpdir(), `dp2p-fw-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.ps1`);
    const elevatedScript = [
        "$ErrorActionPreference = 'SilentlyContinue'",
        `$exe = '${escapedExe}'`,
        "$target = [System.IO.Path]::GetFullPath($exe).ToLowerInvariant()",
        "$filters = @(Get-NetFirewallApplicationFilter | Where-Object {",
        "  $_.Program -and ($_.Program -ne 'Any') -and ([System.Environment]::ExpandEnvironmentVariables($_.Program).Trim('\"').ToLowerInvariant() -eq $target)",
        "})",
        "if ($filters.Count -gt 0) {",
        "  $filters | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' } | Remove-NetFirewallRule",
        "}",
        "Get-NetFirewallRule -DisplayName 'DiscordP2P (TCP)' | Remove-NetFirewallRule",
        "Get-NetFirewallRule -DisplayName 'DiscordP2P (UDP)' | Remove-NetFirewallRule",
        "New-NetFirewallRule -DisplayName 'DiscordP2P (TCP)' -Direction Inbound -Program $exe -Protocol TCP -Action Allow -Profile Any -Enabled True | Out-Null",
        "New-NetFirewallRule -DisplayName 'DiscordP2P (UDP)' -Direction Inbound -Program $exe -Protocol UDP -Action Allow -Profile Any -Enabled True | Out-Null",
        ...(escapedIroh ? [
            `$irohExe = '${escapedIroh}'`,
            "Get-NetFirewallRule -DisplayName 'DiscordP2P Iroh (UDP)' | Remove-NetFirewallRule",
            "Get-NetFirewallRule -DisplayName 'DiscordP2P Iroh (TCP)' | Remove-NetFirewallRule",
            "New-NetFirewallRule -DisplayName 'DiscordP2P Iroh (UDP)' -Direction Inbound -Program $irohExe -Protocol UDP -Action Allow -Profile Any -Enabled True | Out-Null",
            "New-NetFirewallRule -DisplayName 'DiscordP2P Iroh (TCP)' -Direction Inbound -Program $irohExe -Protocol TCP -Action Allow -Profile Any -Enabled True | Out-Null"
        ] : [])
    ].join("\r\n");

    try {
        await fs.promises.writeFile(tmpScriptPath, elevatedScript, "utf8");
        const escapedScriptPath = tmpScriptPath.replace(/'/g, "''");
        const launcherCmd = `Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','${escapedScriptPath}')`;
        await new Promise<void>(resolve => {
            execFile(
                "powershell.exe",
                ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", launcherCmd],
                { windowsHide: true, timeout: 120_000 },
                () => resolve()
            );
        });
    } finally {
        await fs.promises.unlink(tmpScriptPath).catch(() => {});
    }

    return checkFirewallStatus();
}

export async function initNative(_: IpcMainInvokeEvent, hidePreviewNames: boolean, tmdbApiKey?: string) {
    setHidePreviewNames(Boolean(hidePreviewNames));
    if (typeof tmdbApiKey === "string") {
        setNativeTmdbApiKey(tmdbApiKey);
    }
    const srv = await ensureHttpServer();
    await ensureRpcBridgeServer();
    void ensureIrohHelper(srv.port);
    const shares = loadPersistedShares();
    const tunnel = await getTunnelState();
    const iroh = getNativeIrohStatus();
    return {
        port: srv.port,
        shares,
        tunnel,
        iroh
    };
}

export async function getActiveRpcState(_: IpcMainInvokeEvent) {
    return getNativeRpcState();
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
    return { url: "https://mvp-savyn.github.io/DiscordP2P/p2p" };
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

export async function pickFilesAsZip(_: IpcMainInvokeEvent): Promise<PickedNativeFile | null> {
    const res = await dialog.showOpenDialog({
        title: "Seleccionar archivos para compartir como .zip",
        properties: ["openFile", "multiSelections"]
    });
    if (res.canceled || !res.filePaths.length) return null;
    return inspectFilesAsZip(_, res.filePaths);
}

export async function inspectFilesAsZip(_: IpcMainInvokeEvent, filePaths: string[]): Promise<PickedNativeFile | null> {
    try {
        const plan = await scanFilesForZip(filePaths);
        const validPaths = plan.entries.map(e => e.absPath).filter((p): p is string => Boolean(p));
        if (!validPaths.length) return null;
        return {
            filePaths: validPaths,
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
        filePaths?: string[];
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
    if (status === "revoked") {
        const existing = getShareById(id);
        if (existing?.provider === "gofile" && existing.cloudContentId && existing.cloudDeleteToken) {
            void deleteFromGofile(existing.cloudContentId, existing.cloudDeleteToken).catch(() => {});
        }
    }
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
        provider: "litterbox" | "gofile" | "vikingfile" | "pomf2";
        filename: string;
        size: number;
        mimeType: string;
        lastModified?: number;
        filePath?: string;
        folderPath?: string;
        filePaths?: string[];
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
        if (input.filePaths?.length && !input.filePaths.some(p => fs.existsSync(p))) {
            throw new Error("Los archivos seleccionados ya no existen en disco.");
        }

        let url = "";
        let expiresAt: number | undefined;
        let cloudDeleteToken: string | undefined;
        let cloudContentId: string | undefined;
        const ac = new AbortController();
        uploadAbortMap.set(input.taskId, ac);

        try {
            if (input.provider === "litterbox") {
                const res = await uploadToLitterbox(
                    {
                        taskId: input.taskId,
                        filename: input.filename,
                        size: input.size,
                        mimeType: input.mimeType,
                        filePath: input.filePath,
                        folderPath: input.folderPath,
                        filePaths: input.filePaths,
                        webFolderEntries: input.webFolderEntries,
                        bridgeShareId: input.bridgeShareId,
                        expiry: input.litterboxExpiry ?? "24h",
                        signal: ac.signal
                    },
                    setProgress
                );
                url = res.url;
                expiresAt = res.expiresAt;
            } else if (input.provider === "vikingfile") {
                const res = await uploadToVikingFile(
                    {
                        taskId: input.taskId,
                        filename: input.filename,
                        size: input.size,
                        mimeType: input.mimeType,
                        filePath: input.filePath,
                        folderPath: input.folderPath,
                        filePaths: input.filePaths,
                        webFolderEntries: input.webFolderEntries,
                        bridgeShareId: input.bridgeShareId,
                        signal: ac.signal
                    },
                    setProgress
                );
                url = res.url;
            } else if (input.provider === "pomf2") {
                const res = await uploadToPomf2(
                    {
                        taskId: input.taskId,
                        filename: input.filename,
                        size: input.size,
                        mimeType: input.mimeType,
                        filePath: input.filePath,
                        folderPath: input.folderPath,
                        filePaths: input.filePaths,
                        webFolderEntries: input.webFolderEntries,
                        bridgeShareId: input.bridgeShareId,
                        signal: ac.signal
                    },
                    setProgress
                );
                url = res.url;
            } else {
                const res = await uploadToGofile(
                    {
                        taskId: input.taskId,
                        filename: input.filename,
                        size: input.size,
                        mimeType: input.mimeType,
                        filePath: input.filePath,
                        folderPath: input.folderPath,
                        filePaths: input.filePaths,
                        webFolderEntries: input.webFolderEntries,
                        bridgeShareId: input.bridgeShareId,
                        signal: ac.signal
                    },
                    setProgress
                );
                url = res.url;
                cloudDeleteToken = res.cloudDeleteToken;
                cloudContentId = res.cloudContentId;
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
            filePaths: input.filePaths,
            fileCount: input.fileCount,
            sampleFiles: input.sampleFiles,
            provider: input.provider,
            url,
            expiresAt,
            cloudDeleteToken,
            cloudContentId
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

export async function startDownload(_: IpcMainInvokeEvent, input: DownloadStartInput): Promise<DownloadTask> {
    const downloadsDir = app.getPath("downloads");
    let chosenPath = input.savePath;
    if (input.askLocation && !chosenPath) {
        const res = await dialog.showSaveDialog({
            title: "Guardar archivo con DiscordP2P",
            defaultPath: path.join(downloadsDir, input.filename || "archivo")
        });
        if (res.canceled || !res.filePath) {
            throw new Error("Descarga cancelada.");
        }
        chosenPath = res.filePath;
    }
    return startNativeDownload({ ...input, savePath: chosenPath }, downloadsDir);
}

export async function listDownloads(_: IpcMainInvokeEvent): Promise<DownloadTask[]> {
    return listNativeDownloads();
}

export async function pauseDownload(_: IpcMainInvokeEvent, taskId: string): Promise<boolean> {
    return pauseNativeDownload(taskId);
}

export async function resumeDownload(_: IpcMainInvokeEvent, taskId: string): Promise<DownloadTask | null> {
    return resumeNativeDownload(taskId);
}

export async function cancelDownload(_: IpcMainInvokeEvent, taskId: string): Promise<boolean> {
    return cancelNativeDownload(taskId);
}

export async function dismissDownload(_: IpcMainInvokeEvent, taskId: string): Promise<boolean> {
    return dismissNativeDownload(taskId);
}

export async function revealDownloadedFile(_: IpcMainInvokeEvent, filePath: string): Promise<boolean> {
    if (!filePath || !fs.existsSync(filePath)) return false;
    shell.showItemInFolder(filePath);
    return true;
}

export async function openGofileDownloadWindow(
    _: IpcMainInvokeEvent,
    pageUrl: string,
    suggestedName?: string
): Promise<{ started: boolean; task?: DownloadTask; cancelled?: boolean; error?: string; }> {
    let parsed: URL;
    try {
        parsed = new URL(pageUrl);
        if (parsed.protocol !== "https:" || !(parsed.hostname === "gofile.io" || parsed.hostname.endsWith(".gofile.io"))) {
            return { started: false, error: "Enlace de Gofile no válido." };
        }
    } catch {
        return { started: false, error: "Enlace de Gofile no válido." };
    }

    return new Promise(resolve => {
        let settled = false;
        const win = new BrowserWindow({
            width: 960,
            height: 700,
            autoHideMenuBar: true,
            title: "DiscordP2P — Descarga rápida desde Gofile",
            backgroundColor: "#0e1015",
            webPreferences: {
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true
            }
        });

        const ses = win.webContents.session;
        const onWillDownload = async (_event: Electron.Event, item: Electron.DownloadItem, wc: Electron.WebContents) => {
            if (wc !== win.webContents) return;
            _event.preventDefault();
            const directUrl = item.getURL();
            const filename = item.getFilename() || suggestedName || "archivo";
            item.cancel();

            if (settled) return;
            settled = true;
            ses.removeListener("will-download", onWillDownload);

            try {
                const cookies = await ses.cookies.get({ url: directUrl });
                const cookieHeader = cookies.map(c => `${c.name}=${c.value}`).join("; ");
                const headers: Record<string, string> = {
                    Referer: parsed.toString(),
                    "User-Agent": win.webContents.getUserAgent()
                };
                if (cookieHeader) headers.Cookie = cookieHeader;

                const task = await startNativeDownload({
                    url: directUrl,
                    filename,
                    provider: "gofile",
                    headers,
                    threads: 6
                }, app.getPath("downloads"));

                if (!win.isDestroyed()) win.close();
                resolve({ started: true, task });
            } catch (err: any) {
                if (!win.isDestroyed()) win.close();
                resolve({ started: false, error: err?.message || String(err) });
            }
        };

        ses.on("will-download", onWillDownload);
        win.on("closed", () => {
            ses.removeListener("will-download", onWillDownload);
            if (!settled) {
                settled = true;
                resolve({ started: false, cancelled: true });
            }
        });

        void win.loadURL(parsed.toString()).catch(err => {
            if (!settled) {
                settled = true;
                ses.removeListener("will-download", onWillDownload);
                if (!win.isDestroyed()) win.close();
                resolve({ started: false, error: err?.message || String(err) });
            }
        });
    });
}

export async function openVikingFileDownloadWindow(
    _: IpcMainInvokeEvent,
    pageUrl: string,
    suggestedName?: string
): Promise<{ started: boolean; task?: DownloadTask; cancelled?: boolean; error?: string; }> {
    let parsed: URL;
    try {
        parsed = new URL(pageUrl);
        const host = parsed.hostname.toLowerCase();
        if (
            parsed.protocol !== "https:" ||
            !(host === "vikingfile.com" || host.endsWith(".vikingfile.com") || host === "vik1ngf1le.online" || host.endsWith(".vik1ngf1le.online"))
        ) {
            return { started: false, error: "Enlace de VikingFile no válido." };
        }
    } catch {
        return { started: false, error: "Enlace de VikingFile no válido." };
    }

    // Direct /d/ links skip the web page completely and go straight to the multi-thread downloader
    if (parsed.pathname.startsWith("/d/")) {
        try {
            const task = await startNativeDownload({
                url: parsed.toString(),
                filename: suggestedName,
                provider: "vikingfile",
                threads: 6
            }, app.getPath("downloads"));
            return { started: true, task };
        } catch (err: any) {
            return { started: false, error: err?.message || String(err) };
        }
    }

    return new Promise(resolve => {
        let settled = false;
        const win = new BrowserWindow({
            width: 820,
            height: 620,
            autoHideMenuBar: true,
            title: "DiscordP2P — Verificación manual en VikingFile",
            backgroundColor: "#0e1015",
            webPreferences: {
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true
            }
        });

        // Block popup ad tabs opened by VikingFile
        win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

        const ses = win.webContents.session;
        const onWillDownload = async (_event: Electron.Event, item: Electron.DownloadItem, wc: Electron.WebContents) => {
            if (wc !== win.webContents) return;
            _event.preventDefault();
            const directUrl = item.getURL();
            const filename = item.getFilename() || suggestedName || "archivo";
            item.cancel();

            if (settled) return;
            settled = true;
            ses.removeListener("will-download", onWillDownload);

            try {
                const task = await startNativeDownload({
                    url: directUrl,
                    filename,
                    provider: "vikingfile",
                    headers: { "User-Agent": win.webContents.getUserAgent() },
                    threads: 6
                }, app.getPath("downloads"));

                if (!win.isDestroyed()) win.close();
                resolve({ started: true, task });
            } catch (err: any) {
                if (!win.isDestroyed()) win.close();
                resolve({ started: false, error: err?.message || String(err) });
            }
        };

        ses.on("will-download", onWillDownload);
        win.on("closed", () => {
            ses.removeListener("will-download", onWillDownload);
            if (!settled) {
                settled = true;
                resolve({ started: false, cancelled: true });
            }
        });

        void win.loadURL(parsed.toString()).catch(err => {
            if (!settled) {
                settled = true;
                ses.removeListener("will-download", onWillDownload);
                if (!win.isDestroyed()) win.close();
                resolve({ started: false, error: err?.message || String(err) });
            }
        });
    });
}
