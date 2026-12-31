import { copyWithToast, sendMessage } from "@utils/discord";
import { PluginNative } from "@utils/types";
import { showToast, useEffect, useState } from "@webpack/common";

import { RendererFileBridge } from "./bridge";
import { FIXED_TMDB_API_KEY, FIXED_WEB_URL, PROVIDER_META, settings } from "./settings";
import type {
    DownloadStartInput,
    DownloadTask,
    FirewallStatus,
    PickedNativeFile,
    ShareProviderId,
    ShareRecord,
    ShareSecurityOptions,
    TunnelState,
    UploadProgress,
    WebFolderEntryMeta
} from "./types";
import { WebRTCSeeder } from "./webrtc";

export const Native = VencordNative.pluginHelpers.DiscordP2P as PluginNative<typeof import("./native")>;

export type SelectedFileEntry =
    | { kind: "web"; file: File; filePath?: string; }
    | { kind: "native"; native: PickedNativeFile; }
    | {
        kind: "folder_web";
        filename: string;
        size: number;
        fileCount: number;
        sampleFiles: string[];
        files: File[];
        entries: WebFolderEntryMeta[];
    };

export interface IrohRuntimeState {
    available: boolean;
    running: boolean;
    nodeId: string | null;
    bridgePort: number | null;
    binaryPath: string | null;
    error?: string | null;
}

export interface PluginRuntimeState {
    initialized: boolean;
    port: number | null;
    tunnel: TunnelState;
    iroh: IrohRuntimeState;
    shares: ShareRecord[];
    speedByShareId: Record<string, number>;
    pendingByChannel: Record<string, SelectedFileEntry[]>;
    activeUploads: UploadProgress[];
    downloads: DownloadTask[];
}

const DEFAULT_IROH: IrohRuntimeState = {
    available: false,
    running: false,
    nodeId: null,
    bridgePort: null,
    binaryPath: null,
    error: null
};

const DEFAULT_TUNNEL: TunnelState = {
    running: false,
    mode: "stopped",
    publicUrl: null,
    localPort: null,
    cloudflaredPath: null,
    cloudflaredInstalled: false,
    starting: false,
    lastError: null
};

class DiscordP2PController {
    state: PluginRuntimeState = {
        initialized: false,
        port: null,
        tunnel: DEFAULT_TUNNEL,
        iroh: DEFAULT_IROH,
        shares: [],
        speedByShareId: {},
        pendingByChannel: {},
        activeUploads: [],
        downloads: []
    };

    getState(): PluginRuntimeState {
        return this.state;
    }

    private listeners = new Set<() => void>();
    private revokeListeners = new Set<(share: ShareRecord) => void>();
    private bridge = new RendererFileBridge();
    private seeder: WebRTCSeeder | null = null;
    private statsPollTimer: number | null = null;
    private downloadPollTimer: number | null = null;
    private lastBytesSample = new Map<string, { bytes: number; at: number; }>();

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    onShareRevoked(listener: (share: ShareRecord) => void): () => void {
        this.revokeListeners.add(listener);
        return () => {
            this.revokeListeners.delete(listener);
        };
    }

    private emit() {
        for (const fn of this.listeners) fn();
    }

    private setState(patch: Partial<PluginRuntimeState>) {
        this.state = { ...this.state, ...patch };
        this.emit();
    }

    async init() {
        migrateLegacyDefaultSettings();
        const res = await Native.initNative(settings.store.hidePreviewNames, FIXED_TMDB_API_KEY);
        this.bridge.configure({
            pollBridgeRead: () => Native.pollBridgeRead(),
            submitBridgeChunk: (reqId, data) => Native.submitBridgeChunk(reqId, data),
            submitBridgeError: (reqId, message) => Native.submitBridgeError(reqId, message)
        });
        this.seeder = new WebRTCSeeder(
            settings.store.webrtcSignalingUrl,
            (shareId, patch) => {
                const next = this.state.shares.map(s => (s.id === shareId ? { ...s, ...patch } : s));
                this.setState({ shares: next });
            },
            {
                urls: settings.store.webrtcTurnUrl,
                username: settings.store.webrtcTurnUsername,
                credential: settings.store.webrtcTurnCredential
            }
        );

        for (const share of res.shares) {
            if (share.provider === "webrtc" && (share.filePath || share.folderPath || share.filePaths?.length) && share.status === "active") {
                this.seeder.addSource({ share, localServerPort: res.port });
            }
        }

        this.setState({
            initialized: true,
            port: res.port,
            tunnel: res.tunnel,
            iroh: res.iroh || DEFAULT_IROH,
            shares: res.shares
        });

        this.startStatsPoll();

        // Warm up Iroh QUIC helper in background for hybrid P2P
        void Native.ensureIroh().then(iroh => {
            if (iroh) this.setState({ iroh });
        }).catch(() => { /* ignore */ });
    }

    destroy() {
        if (this.statsPollTimer !== null) {
            clearInterval(this.statsPollTimer);
            this.statsPollTimer = null;
        }
        if (this.downloadPollTimer !== null) {
            clearInterval(this.downloadPollTimer);
            this.downloadPollTimer = null;
        }
        this.bridge.stop();
        this.seeder?.disconnect();
        this.seeder = null;
        this.setState({ pendingByChannel: {}, activeUploads: [] });
    }

    private upsertActiveUpload(progress: UploadProgress) {
        const list = this.state.activeUploads;
        const idx = list.findIndex(u => u.taskId === progress.taskId);
        const next = idx >= 0
            ? list.map((u, i) => (i === idx ? progress : u))
            : [...list, progress];
        this.setState({ activeUploads: next });
    }

    private removeActiveUpload(taskId: string) {
        if (!this.state.activeUploads.some(u => u.taskId === taskId)) return;
        this.setState({
            activeUploads: this.state.activeUploads.filter(u => u.taskId !== taskId)
        });
    }

    getPendingFiles(channelId: string): SelectedFileEntry[] {
        return this.state.pendingByChannel[channelId] ?? [];
    }

    addPendingFiles(channelId: string, entries: SelectedFileEntry[]) {
        if (!entries.length) return;
        const current = this.getPendingFiles(channelId);
        this.setState({
            pendingByChannel: {
                ...this.state.pendingByChannel,
                [channelId]: [...current, ...entries]
            }
        });
    }

    removePendingFile(channelId: string, index: number) {
        const current = this.getPendingFiles(channelId);
        const next = current.filter((_, i) => i !== index);
        const copy = { ...this.state.pendingByChannel };
        if (next.length) copy[channelId] = next;
        else delete copy[channelId];
        this.setState({ pendingByChannel: copy });
    }

    removePendingEntries(channelId: string, entriesToRemove: SelectedFileEntry[]) {
        if (!entriesToRemove.length) return;
        const removeSet = new Set(entriesToRemove);
        const current = this.getPendingFiles(channelId);
        const next = current.filter(item => !removeSet.has(item));
        const copy = { ...this.state.pendingByChannel };
        if (next.length) copy[channelId] = next;
        else delete copy[channelId];
        this.setState({ pendingByChannel: copy });
    }

    prependPendingFiles(channelId: string, entries: SelectedFileEntry[]) {
        if (!entries.length) return;
        const current = this.getPendingFiles(channelId);
        const currentSet = new Set(current);
        const toAdd = entries.filter(item => !currentSet.has(item));
        if (!toAdd.length) return;
        this.setState({
            pendingByChannel: {
                ...this.state.pendingByChannel,
                [channelId]: [...toAdd, ...current]
            }
        });
    }

    clearPendingFiles(channelId: string) {
        if (!this.state.pendingByChannel[channelId]?.length) return;
        const copy = { ...this.state.pendingByChannel };
        delete copy[channelId];
        this.setState({ pendingByChannel: copy });
    }

    private lastPollSignature = "";

    private startStatsPoll() {
        if (this.statsPollTimer !== null) clearInterval(this.statsPollTimer);
        this.statsPollTimer = window.setInterval(async () => {
            try {
                if (this.listeners.size === 0 || document.hidden) return;
                const [shares, tunnel] = await Promise.all([
                    Native.listShares(),
                    Native.getTunnelStatus()
                ]);
                const now = Date.now();
                const speedByShareId: Record<string, number> = {};
                for (const x of shares) {
                    const prev = this.lastBytesSample.get(x.id);
                    if (prev && now > prev.at && x.bytesServed >= prev.bytes) {
                        const dt = (now - prev.at) / 1000;
                        const spd = (x.bytesServed - prev.bytes) / dt;
                        if (spd >= 1024) speedByShareId[x.id] = Math.round(spd);
                    }
                    this.lastBytesSample.set(x.id, { bytes: x.bytesServed, at: now });
                }
                const sig = JSON.stringify({
                    t: [tunnel.running, tunnel.starting, tunnel.publicUrl, tunnel.cloudflaredInstalled, tunnel.lastError],
                    s: shares.map(x => [x.id, x.status, x.bytesServed, x.activeDownloaders, x.viewersCount || 0, x.downloadsCount, x.url, x.expiresAt || 0, x.hasPin || false, x.maxDownloads || 0])
                });
                if (sig !== this.lastPollSignature) {
                    this.lastPollSignature = sig;
                    this.setState({ shares, tunnel, speedByShareId });
                }
            } catch {
                // ignore background poll errors
            }
        }, 2500);
    }

    async cancelUpload(taskId: string): Promise<boolean> {
        try {
            const ok = await Native.cancelUpload(taskId);
            this.removeActiveUpload(taskId);
            return ok;
        } catch {
            this.removeActiveUpload(taskId);
            return false;
        }
    }

    private ensureDownloadPoll() {
        if (this.downloadPollTimer !== null) return;
        this.downloadPollTimer = window.setInterval(async () => {
            try {
                const downloads = await Native.listDownloads();
                this.setState({ downloads });
                const hasRunning = downloads.some(d => d.stage === "downloading" || d.stage === "probing");
                if (!hasRunning && this.downloadPollTimer !== null) {
                    clearInterval(this.downloadPollTimer);
                    this.downloadPollTimer = null;
                }
            } catch {
                // ignore
            }
        }, 400);
    }

    async refreshDownloads() {
        try {
            const downloads = await Native.listDownloads();
            this.setState({ downloads });
            if (downloads.some(d => d.stage === "downloading" || d.stage === "probing")) {
                this.ensureDownloadPoll();
            }
        } catch {
            // ignore
        }
    }

    async startDownload(input: DownloadStartInput): Promise<DownloadTask> {
        const task = await Native.startDownload(input);
        await this.refreshDownloads();
        this.ensureDownloadPoll();
        showToast({ text: `Descargando ${task.filename} (${task.threads} ${task.threads === 1 ? "hilo" : "hilos"})`, variant: "success" });
        return task;
    }

    async openGofileDownload(url: string, filename?: string): Promise<DownloadTask | null> {
        showToast({ text: "Pulsa Descargar en la ventana de Gofile para iniciar la descarga multi-hilo" });
        const res = await Native.openGofileDownloadWindow(url, filename);
        if (res.started && res.task) {
            await this.refreshDownloads();
            this.ensureDownloadPoll();
            showToast({ text: `Descargando ${res.task.filename} (${res.task.threads} hilos)`, variant: "success" });
            return res.task;
        }
        if (res.error) {
            showToast({ text: res.error, variant: "critical" });
        }
        return null;
    }

    async openVikingFileDownload(url: string, filename?: string): Promise<DownloadTask | null> {
        const isDirect = /\/d\//i.test(url);
        if (!isDirect) {
            showToast({ text: "Completa la verificación y pulsa Descargar (los popups de anuncios están bloqueados)" });
        }
        const res = await Native.openVikingFileDownloadWindow(url, filename);
        if (res.started && res.task) {
            await this.refreshDownloads();
            this.ensureDownloadPoll();
            showToast({ text: `Descargando ${res.task.filename} (${res.task.threads} hilos)`, variant: "success" });
            return res.task;
        }
        if (res.error) {
            showToast({ text: res.error, variant: "critical" });
        }
        return null;
    }

    async pauseDownload(taskId: string) {
        await Native.pauseDownload(taskId);
        await this.refreshDownloads();
    }

    async resumeDownload(taskId: string) {
        await Native.resumeDownload(taskId);
        await this.refreshDownloads();
        this.ensureDownloadPoll();
    }

    async cancelDownload(taskId: string) {
        await Native.cancelDownload(taskId);
        await this.refreshDownloads();
    }

    async dismissDownload(taskId: string) {
        await Native.dismissDownload(taskId);
        await this.refreshDownloads();
    }

    async revealDownloadedFile(filePath: string) {
        await Native.revealDownloadedFile(filePath);
    }

    async checkFirewallStatus(): Promise<FirewallStatus> {
        try {
            if (typeof Native?.checkFirewallStatus === "function") {
                return await Native.checkFirewallStatus();
            }
        } catch {
            // ignore
        }
        return { supported: false, allowed: true };
    }

    async allowInFirewall(): Promise<FirewallStatus> {
        try {
            if (typeof Native?.allowInFirewall === "function") {
                return await Native.allowInFirewall();
            }
        } catch {
            // ignore
        }
        return this.checkFirewallStatus();
    }

    async refresh() {
        const [shares, tunnel] = await Promise.all([
            Native.listShares(),
            Native.getTunnelStatus()
        ]);
        this.setState({ shares, tunnel });
    }

    async pickFiles(): Promise<SelectedFileEntry[]> {
        const picked = await Native.pickFiles();
        return picked.map(native => ({ kind: "native", native }));
    }

    async pickFilesAsZip(): Promise<SelectedFileEntry | null> {
        const picked = await Native.pickFilesAsZip();
        return picked ? { kind: "native", native: picked } : null;
    }

    async inspectFilesAsZip(filePaths: string[]): Promise<SelectedFileEntry | null> {
        const picked = await Native.inspectFilesAsZip(filePaths);
        return picked ? { kind: "native", native: picked } : null;
    }

    async pickFolder(): Promise<SelectedFileEntry | null> {
        const picked = await Native.pickFolder();
        return picked ? { kind: "native", native: picked } : null;
    }

    async inspectFolder(dirPath: string): Promise<SelectedFileEntry | null> {
        const picked = await Native.inspectFolder(dirPath);
        return picked ? { kind: "native", native: picked } : null;
    }

    async updateSharePolicy(
        id: string,
        policy: { expiresAt?: number | null; maxDownloads?: number | null; pin?: string | null; }
    ) {
        await Native.updateSharePolicy(id, policy);
        await this.refresh();
    }

    async installCloudflared() {
        const res = await Native.installCloudflaredBinary();
        this.setState({ tunnel: res.tunnel });
        return res.tunnel;
    }

    async ensureTunnelStarted(): Promise<TunnelState> {
        const tunnel = await Native.startCloudflareTunnel("quick");
        this.setState({ tunnel });
        if (!tunnel.running || !tunnel.publicUrl) {
            throw new Error(tunnel.lastError || "No se pudo iniciar el túnel de Cloudflare.");
        }
        return tunnel;
    }

    async stopTunnel() {
        const tunnel = await Native.stopCloudflareTunnel();
        this.setState({ tunnel });
        return tunnel;
    }

    async regenerateTunnel() {
        const res = await Native.regenerateCloudflareTunnel();
        this.setState({ tunnel: res.tunnel, shares: res.shares });
        if (!res.tunnel.running) {
            throw new Error(res.tunnel.lastError || "No se pudo regenerar el túnel de Cloudflare.");
        }
        return res;
    }

    async setShareStatus(id: string, status: ShareRecord["status"]) {
        const existing = this.state.shares.find(s => s.id === id);
        if (status === "revoked") {
            if (existing) this.seeder?.removeSource(existing.token);
            this.bridge.unregisterFile(id);
        }
        await Native.setShareStatus(id, status);
        await this.refresh();
        if (status === "revoked" && existing) {
            for (const fn of this.revokeListeners) {
                try { fn(existing); } catch {}
            }
        }
    }

    async regenerateShareLink(id: string): Promise<ShareRecord | null> {
        const old = this.state.shares.find(s => s.id === id);
        const updated = await Native.regenerateShareLink(id);
        if (updated && updated.provider === "webrtc" && old && this.seeder) {
            this.seeder.removeSource(old.token);
            await this.seeder.ensureConnected();
            const iroh = this.state.iroh.running ? this.state.iroh : await Native.ensureIroh().catch(() => this.state.iroh);
            if (iroh) this.setState({ iroh });
            updated.url = this.seeder.buildShareUrl(settings.store.webrtcReceiverUrl, updated, iroh?.nodeId);
            const bridgeEntry = this.bridge.getFile(updated.id);
            this.seeder.addSource({
                share: updated,
                file: Array.isArray(bridgeEntry) ? undefined : bridgeEntry,
                localServerPort: this.state.port ?? undefined
            });
        }
        await this.refresh();
        return updated;
    }

    async switchShareProvider(
        shareId: string,
        provider: ShareProviderId,
        channelId?: string,
        onProgress?: (p: UploadProgress) => void
    ): Promise<ShareRecord> {
        const current = this.state.shares.find(s => s.id === shareId);
        if (!current) throw new Error("No se encontró el archivo compartido.");

        const file = this.bridge.getFile(shareId);
        let entry: SelectedFileEntry;
        if (current.folderPath) {
            const inspected = await this.inspectFolder(current.folderPath);
            if (!inspected) {
                throw new Error("La carpeta original ya no está disponible en disco.");
            }
            entry = inspected;
        } else if (current.filePaths?.length) {
            const inspected = await this.inspectFilesAsZip(current.filePaths);
            if (!inspected) {
                throw new Error("Los archivos originales ya no existen en disco.");
            }
            entry = inspected;
        } else if (current.filePath) {
            entry = {
                kind: "native",
                native: {
                    filePath: current.filePath,
                    filename: current.filename,
                    size: current.size,
                    mimeType: current.mimeType
                }
            };
        } else if (Array.isArray(file) && current.webFolderEntries?.length) {
            entry = {
                kind: "folder_web",
                filename: current.filename,
                size: current.size,
                fileCount: current.fileCount ?? current.webFolderEntries.length,
                sampleFiles: current.sampleFiles ?? current.webFolderEntries.slice(0, 8).map(e => e.relPath),
                files: file,
                entries: current.webFolderEntries
            };
        } else if (file && !Array.isArray(file)) {
            entry = { kind: "web", file };
        } else {
            throw new Error("El archivo original ya no está disponible en disco ni en sesión.");
        }

        const [newRecord] = await this.shareFiles([entry], provider, onProgress);
        if (channelId) {
            await sendMessage(channelId, {
                content: `Enlace alternativo (${PROVIDER_META[provider].name}):\n${formatShareMessage(newRecord)}`
            });
        } else {
            await copyWithToast(newRecord.url, `Nuevo enlace (${PROVIDER_META[provider].name}) copiado`);
        }
        return newRecord;
    }

    private findReusableShare(
        info: {
            filename: string;
            size: number;
            mimeType: string;
            lastModified?: number;
            filePath?: string;
            folderPath?: string;
            filePaths?: string[];
        },
        provider: ShareProviderId,
        security?: ShareSecurityOptions
    ): ShareRecord | null {
        if (security?.pin?.trim() || (security?.maxDownloads && security.maxDownloads > 0) || (security?.ttlMinutes && security.ttlMinutes > 0)) {
            return null;
        }
        const now = Date.now();
        for (const share of this.state.shares) {
            if (share.provider !== provider || share.status !== "active" || !share.url) continue;
            if (share.hasPin || share.pin || (share.maxDownloads && share.maxDownloads > 0)) continue;
            if (share.expiresAt && share.expiresAt <= now + 60_000) continue;
            if (share.filename !== info.filename || share.size !== info.size) continue;

            if (info.folderPath || share.folderPath) {
                if (info.folderPath !== share.folderPath) continue;
            } else if (info.filePaths?.length || share.filePaths?.length) {
                const a = info.filePaths ?? [];
                const b = share.filePaths ?? [];
                if (a.length !== b.length || a.some((p, i) => p !== b[i])) continue;
            } else if (info.filePath && share.filePath) {
                if (share.filePath !== info.filePath) continue;
            } else if (info.lastModified != null && share.lastModified != null) {
                if (share.lastModified !== info.lastModified) continue;
            } else if (share.mimeType !== info.mimeType) {
                continue;
            }

            if (provider === "cloudflare") {
                if (!this.state.tunnel.running || !this.state.tunnel.publicUrl) continue;
                if (!share.url.startsWith(this.state.tunnel.publicUrl)) continue;
                if (!share.filePath && !share.folderPath && !share.filePaths?.length && !this.bridge.getFile(share.id)) continue;
            } else if (provider === "webrtc") {
                if (!this.seeder || !share.url.includes(`peer=${this.seeder.getPeerId()}`)) continue;
                if (!share.filePath && !share.folderPath && !share.filePaths?.length && !this.bridge.getFile(share.id)) continue;
            }

            return share;
        }
        return null;
    }

    private async bundleEntriesForVirtualZip(entries: SelectedFileEntry[]): Promise<SelectedFileEntry[]> {
        const alreadyZipped: SelectedFileEntry[] = [];
        const singleFiles: SelectedFileEntry[] = [];

        for (const entry of entries) {
            if (entry.kind === "folder_web" || (entry.kind === "native" && (entry.native.folderPath || entry.native.filePaths?.length))) {
                alreadyZipped.push(entry);
            } else {
                singleFiles.push(entry);
            }
        }

        if (singleFiles.length < 2) {
            return entries;
        }

        const singleDescs = singleFiles.map(extractFileDescriptor);
        const allHaveDiskPaths = singleDescs.every(d => Boolean(d.filePath));
        if (allHaveDiskPaths) {
            const inspected = await this.inspectFilesAsZip(singleDescs.map(d => d.filePath!)).catch(() => null);
            if (inspected) {
                return [...alreadyZipped, inspected];
            }
        }

        const allHaveWebFiles = singleDescs.every(d => Boolean(d.file));
        if (allHaveWebFiles) {
            const usedNames = new Set<string>();
            const webFiles: File[] = [];
            const webEntries: WebFolderEntryMeta[] = [];
            singleDescs.forEach((desc, idx) => {
                const relPath = deduplicateControllerZipName(desc.filename, usedNames);
                webFiles.push(desc.file!);
                webEntries.push({
                    relPath,
                    size: desc.size,
                    lastModified: desc.lastModified || Date.now(),
                    shareEntryIndex: idx
                });
            });
            const bundled: SelectedFileEntry = {
                kind: "folder_web",
                filename: `archivos-${webEntries.length}.zip`,
                size: computeControllerWebZipBytes(webEntries),
                fileCount: webEntries.length,
                sampleFiles: webEntries.slice(0, 8).map(e => e.relPath),
                files: webFiles,
                entries: webEntries
            };
            return [...alreadyZipped, bundled];
        }

        return entries;
    }

    async shareFiles(
        entries: SelectedFileEntry[],
        provider: ShareProviderId,
        onProgress?: (p: UploadProgress) => void,
        security?: ShareSecurityOptions
    ): Promise<ShareRecord[]> {
        if (!this.state.initialized) {
            await this.init();
        }

        const effectiveEntries = (provider === "cloudflare" || provider === "webrtc") && entries.length >= 2
            ? await this.bundleEntriesForVirtualZip(entries)
            : entries;

        const descriptors = effectiveEntries.map(extractFileDescriptor);
        const results: Array<ShareRecord | null> = descriptors.map(info => this.findReusableShare(info, provider, security));
        const missingIndices = results
            .map((r, i) => (r ? -1 : i))
            .filter(i => i !== -1);

        let webrtcBaseUrl = settings.store.webrtcReceiverUrl.trim();

        if (missingIndices.length > 0) {
            if (provider === "cloudflare") {
                onProgress?.({
                    taskId: "cf-tunnel",
                    provider,
                    filename: descriptors[0]?.filename ?? "",
                    loaded: 0,
                    total: descriptors[0]?.size ?? 1,
                    stage: "preparing"
                });
                await this.ensureTunnelStarted();
                // Re-check reusable Cloudflare shares once tunnel URL is active
                for (const idx of [...missingIndices]) {
                    const cached = this.findReusableShare(descriptors[idx], "cloudflare", security);
                    if (cached) {
                        results[idx] = cached;
                    }
                }
            } else if (provider === "webrtc") {
                if (!webrtcBaseUrl) {
                    const auto = await Native.ensureAutoWebRtcReceiverUrl();
                    if (!auto.url) {
                        throw new Error(
                            auto.reason ||
                            "Tu router/CGNAT no permite apertura automática UPnP. Usa Túnel Cloudflare, Gofile o Litterbox, o pega una URL en webrtcReceiverUrl."
                        );
                    }
                    webrtcBaseUrl = auto.url;
                }
                this.seeder?.setSignalingUrl(settings.store.webrtcSignalingUrl);
                this.seeder?.setTurnConfig({
                    urls: settings.store.webrtcTurnUrl,
                    username: settings.store.webrtcTurnUsername,
                    credential: settings.store.webrtcTurnCredential
                });
                await this.seeder!.ensureConnected();
            }
        }

        const reusedCount = results.filter(Boolean).length;
        for (let i = 0; i < descriptors.length; i++) {
            const info = descriptors[i];
            if (results[i]) {
                if (provider === "cloudflare") {
                    onProgress?.({
                        taskId: `verify-${i}`,
                        provider,
                        filename: info.filename,
                        loaded: info.size,
                        total: info.size,
                        stage: "finalizing"
                    });
                    const ready = await Native.waitForShareUrlReady(results[i]!.url, 25000);
                    if (!ready) {
                        throw new Error("El enlace de Cloudflare aún no responde en el navegador. Inténtalo de nuevo.");
                    }
                }
                onProgress?.({
                    taskId: `reuse-${i}`,
                    provider,
                    filename: info.filename,
                    loaded: info.size,
                    total: info.size,
                    stage: "done",
                    url: results[i]!.url
                });
                continue;
            }
            const record = await this.shareSingleFile(info, provider, webrtcBaseUrl, onProgress, security);
            results[i] = record;
        }

        if (reusedCount > 0) {
            showToast({
                text: `Reutilizando enlace existente para ${reusedCount} archivo(s) ya compartido(s)`
            });
        }

        await this.refresh();
        return results as ShareRecord[];
    }

    private async shareSingleFile(
        info: ReturnType<typeof extractFileDescriptor>,
        provider: ShareProviderId,
        webrtcBaseUrl: string,
        onProgress?: (p: UploadProgress) => void,
        security?: ShareSecurityOptions
    ): Promise<ShareRecord> {
        const pin = security?.pin?.trim() || undefined;
        const maxDownloads = security?.maxDownloads && security.maxDownloads > 0 ? security.maxDownloads : undefined;
        const expiresAt = security?.ttlMinutes && security.ttlMinutes > 0
            ? Date.now() + security.ttlMinutes * 60_000
            : undefined;

        if (provider === "cloudflare") {
            const id = randomToken(10);
            const token = randomToken(18);
            const publicUrl = this.state.tunnel.publicUrl!;
            const isFolderZip = Boolean(info.folderPath || info.filePaths?.length || info.webFolderEntries?.length);
            const hasPreview = isFolderZip || PREVIEWABLE_EXT_RE.test(info.filename);
            const url = `${publicUrl}/${hasPreview ? "watch" : "dl"}/${token}/${encodeURIComponent(info.filename)}`;
            if (!info.filePath && !info.folderPath && !info.filePaths?.length) {
                if (info.files?.length) {
                    this.bridge.registerFile(id, info.files);
                } else if (info.file) {
                    this.bridge.registerFile(id, info.file);
                }
            }
            const record = await Native.createShareRecord({
                id,
                token,
                filename: info.filename,
                size: info.size,
                mimeType: info.mimeType,
                lastModified: info.lastModified,
                filePath: info.filePath,
                folderPath: info.folderPath,
                filePaths: info.filePaths,
                fileCount: info.fileCount,
                sampleFiles: info.sampleFiles,
                webFolderEntries: info.webFolderEntries,
                provider: "cloudflare",
                url,
                expiresAt,
                pin,
                maxDownloads
            });
            onProgress?.({
                taskId: id,
                provider: "cloudflare",
                filename: info.filename,
                loaded: info.size,
                total: info.size,
                stage: "finalizing"
            });
            const verifyUrl = pin ? `${record.url}?pin=${encodeURIComponent(pin)}` : record.url;
            const ready = await Native.waitForShareUrlReady(verifyUrl, 25000);
            if (!ready) {
                throw new Error("El enlace de Cloudflare tardó demasiado en estar disponible. Inténtalo de nuevo.");
            }
            return record;
        }

        if (provider === "webrtc") {
            const id = randomToken(10);
            const token = randomToken(18);
            if (!info.filePath && !info.folderPath && !info.filePaths?.length) {
                if (info.files?.length) {
                    this.bridge.registerFile(id, info.files);
                } else if (info.file) {
                    this.bridge.registerFile(id, info.file);
                }
            }
            const irohState = this.state.iroh.running
                ? this.state.iroh
                : await Native.ensureIroh().catch(() => this.state.iroh);
            if (irohState) this.setState({ iroh: irohState });
            const cleanWebrtcBase = webrtcBaseUrl.replace(/\/+$/, "");
            const webrtcSep = /\/p2p$/i.test(cleanWebrtcBase) ? "/" : "/";
            const irohParam = irohState?.nodeId ? `&iroh=${encodeURIComponent(irohState.nodeId)}` : "";
            const provisionalUrl = `${cleanWebrtcBase}${webrtcSep}#peer=${this.seeder!.getPeerId()}&key=${token}&name=${encodeURIComponent(info.filename)}&size=${info.size}${irohParam}`;
            const record = await Native.createShareRecord({
                id,
                token,
                filename: info.filename,
                size: info.size,
                mimeType: info.mimeType,
                lastModified: info.lastModified,
                filePath: info.filePath,
                folderPath: info.folderPath,
                filePaths: info.filePaths,
                fileCount: info.fileCount,
                sampleFiles: info.sampleFiles,
                webFolderEntries: info.webFolderEntries,
                provider: "webrtc",
                url: provisionalUrl,
                expiresAt,
                pin,
                maxDownloads
            });
            record.url = this.seeder!.buildShareUrl(webrtcBaseUrl, record, irohState?.nodeId);
            this.seeder!.addSource({
                share: record,
                file: info.filePaths?.length || info.folderPath || info.webFolderEntries?.length ? undefined : info.file,
                localServerPort: this.state.port ?? undefined
            });
            return record;
        }

        let bridgeShareId: string | undefined;
        if (!info.filePath && !info.folderPath && !info.filePaths?.length && (info.file || info.files?.length)) {
            bridgeShareId = randomToken(10);
            if (info.files?.length) {
                this.bridge.registerFile(bridgeShareId, info.files);
            } else if (info.file) {
                this.bridge.registerFile(bridgeShareId, info.file);
            }
            await Native.createShareRecord({
                id: bridgeShareId,
                token: randomToken(18),
                filename: info.filename,
                size: info.size,
                mimeType: info.mimeType,
                lastModified: info.lastModified,
                fileCount: info.fileCount,
                sampleFiles: info.sampleFiles,
                webFolderEntries: info.webFolderEntries,
                provider,
                url: "pending://bridge"
            });
        }

        const taskId = randomToken(12);
        let poller: number | null = null;
        let lastSampleLoaded = 0;
        let lastSampleAt = Date.now();
        let smoothedSpeed = 0;
        const initialProgress: UploadProgress = {
            taskId,
            provider,
            filename: info.filename,
            loaded: 0,
            total: info.size,
            speedBps: 0,
            stage: "preparing"
        };
        this.upsertActiveUpload(initialProgress);
        onProgress?.(initialProgress);
        poller = window.setInterval(async () => {
            try {
                const prog = await Native.getUploadProgress(taskId);
                if (prog) {
                    const now = Date.now();
                    if (typeof prog.speedBps === "number" && prog.speedBps > 0) {
                        smoothedSpeed = prog.speedBps;
                    } else if (now > lastSampleAt && prog.loaded >= lastSampleLoaded) {
                        const inst = ((prog.loaded - lastSampleLoaded) / (now - lastSampleAt)) * 1000;
                        smoothedSpeed = smoothedSpeed > 0 ? Math.round(smoothedSpeed * 0.6 + inst * 0.4) : Math.round(inst);
                        lastSampleLoaded = prog.loaded;
                        lastSampleAt = now;
                    }
                    const enriched: UploadProgress = { ...prog, speedBps: smoothedSpeed };
                    this.upsertActiveUpload(enriched);
                    onProgress?.(enriched);
                }
            } catch {
                // ignore
            }
        }, 220);

        try {
            const record = await Native.uploadToProvider({
                taskId,
                provider,
                filename: info.filename,
                size: info.size,
                mimeType: inputMime(info.mimeType),
                lastModified: info.lastModified,
                filePath: info.filePath,
                folderPath: info.folderPath,
                filePaths: info.filePaths,
                fileCount: info.fileCount,
                sampleFiles: info.sampleFiles,
                webFolderEntries: info.webFolderEntries,
                bridgeShareId
            });
            if (onProgress) {
                const last = await Native.getUploadProgress(taskId);
                if (last) onProgress(last);
            }
            return record;
        } finally {
            if (poller !== null) clearInterval(poller);
            this.removeActiveUpload(taskId);
            if (bridgeShareId) this.bridge.unregisterFile(bridgeShareId);
        }
    }
}

const PREVIEWABLE_EXT_RE = /\.(mp4|webm|mov|m4v|mkv|ogv|avi|ts|m2ts|flac|wav|mp3|ogg|opus|m4a|aac|alac|aiff|wma|png|jpe?g|gif|webp|avif|svg|bmp|ico|cr2|cr3|nef|arw|dng|orf|rw2|raf|pef|srw|heic|heif|tiff?|pdf|zip|txt|md|json|jsx?|tsx?|py|rs|go|c|cpp|h|cs|java|html|css|scss|xml|ya?ml|toml|ini|cfg|conf|log|sh|ps1|bat|sql|csv|srt|vtt)$/i;

function inputMime(mime: string): string {
    return mime || "application/octet-stream";
}

export const controller = new DiscordP2PController();

export function usePluginState(): PluginRuntimeState {
    const [state, setState] = useState(controller.state);
    useEffect(() => {
        setState(controller.state);
        return controller.subscribe(() => setState(controller.state));
    }, []);
    return state;
}

export function resolveNativeFilePath(file: File | null | undefined): string | undefined {
    if (!file) return undefined;
    try {
        const fromPreload = (window as any).__DP2P_PRELOAD__?.getPathForFile?.(file);
        if (typeof fromPreload === "string" && fromPreload.length > 0) {
            return fromPreload;
        }
    } catch {
        // ignore preload path lookup error
    }
    const maybePath = (file as any).path;
    return typeof maybePath === "string" && maybePath.length > 0 ? maybePath : undefined;
}

export function extractFileDescriptor(entry: SelectedFileEntry): {
    filename: string;
    size: number;
    mimeType: string;
    lastModified?: number;
    filePath?: string;
    folderPath?: string;
    filePaths?: string[];
    fileCount?: number;
    sampleFiles?: string[];
    file?: File;
    files?: File[];
    webFolderEntries?: WebFolderEntryMeta[];
} {
    if (entry.kind === "native") {
        return {
            filename: entry.native.filename,
            size: entry.native.size,
            mimeType: entry.native.mimeType,
            lastModified: entry.native.lastModified,
            filePath: entry.native.filePath,
            folderPath: entry.native.folderPath,
            filePaths: entry.native.filePaths,
            fileCount: entry.native.fileCount,
            sampleFiles: entry.native.sampleFiles
        };
    }
    if (entry.kind === "folder_web") {
        return {
            filename: entry.filename,
            size: entry.size,
            mimeType: "application/zip",
            lastModified: Date.now(),
            fileCount: entry.fileCount,
            sampleFiles: entry.sampleFiles,
            files: entry.files,
            webFolderEntries: entry.entries
        };
    }
    const resolvedPath = entry.filePath || resolveNativeFilePath(entry.file);
    return {
        filename: entry.file.name,
        size: entry.file.size,
        mimeType: entry.file.type || "application/octet-stream",
        lastModified: entry.file.lastModified,
        filePath: resolvedPath,
        file: entry.file
    };
}

function migrateLegacyDefaultSettings() {
    const LEGACY_TEMPLATES = new Set([
        "\u{1F4E6} **{filename}** ({size}) — [Descargar por {provider}]({url})",
        "\u{1F4E6} [{filename}]({url}) ({size})"
    ]);
    if (LEGACY_TEMPLATES.has(settings.store.messageTemplate)) {
        settings.store.messageTemplate = "[{filename}]({url}) ({size})";
    }
    if ((settings.store.defaultMethod as string) === "litterbox") {
        settings.store.defaultMethod = "pomf2";
    }
    if ((settings.store.defaultMethod as string) === "cloudflare") {
        settings.store.defaultMethod = "gofile";
    }
}

export function buildProtectedShareUrl(record: ShareRecord): string {
    const base = FIXED_WEB_URL.replace(/\/+$/, "");
    if (record.provider === "webrtc" && record.url.startsWith(`${base}/p2p`)) {
        return record.url;
    }
    if ((record.provider === "pomf2" || (record.provider === "vikingfile" && /\/d\//i.test(record.url))) && /\.(mp4|webm|mov|m4v|mkv|ogv|avi|ts|m2ts)$/i.test(record.filename)) {
        const params = new URLSearchParams();
        params.set("u", record.url);
        params.set("n", record.filename);
        params.set("p", record.provider);
        if (record.size > 0) params.set("s", String(record.size));
        return `${base}/watch/#${params.toString()}`;
    }
    if (record.provider === "cloudflare" || record.provider === "webrtc") {
        const params = new URLSearchParams();
        params.set("u", record.url);
        params.set("n", record.filename);
        params.set("p", record.provider);
        return `${base}/go/#${params.toString()}`;
    }
    return record.url;
}

export function formatShareMessage(record: ShareRecord): string {
    const template = settings.store.messageTemplate || "[{filename}]({url}) ({size})";
    const providerLabel = PROVIDER_META[record.provider]?.name ?? record.provider;
    const finalUrl = buildProtectedShareUrl(record);
    return template
        .replaceAll("{filename}", record.filename)
        .replaceAll("{size}", formatBytes(record.size))
        .replaceAll("{provider}", providerLabel)
        .replaceAll("{url}", finalUrl);
}

export function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let idx = 0;
    let v = bytes;
    while (v >= 1024 && idx < units.length - 1) {
        v /= 1024;
        idx++;
    }
    return `${v.toFixed(idx === 0 ? 0 : 2)} ${units[idx]}`;
}

function deduplicateControllerZipName(baseName: string, used: Set<string>): string {
    const clean = (baseName || "archivo").replace(/[\\/:*?"<>|]/g, "_").trim() || "archivo";
    const key = clean.toLowerCase();
    if (!used.has(key)) {
        used.add(key);
        return clean;
    }
    const dotIdx = clean.lastIndexOf(".");
    const hasExt = dotIdx > 0 && dotIdx < clean.length - 1;
    const stem = hasExt ? clean.slice(0, dotIdx) : clean;
    const ext = hasExt ? clean.slice(dotIdx) : "";
    let counter = 1;
    while (counter < 10000) {
        const candidate = `${stem} (${counter})${ext}`;
        const candKey = candidate.toLowerCase();
        if (!used.has(candKey)) {
            used.add(candKey);
            return candidate;
        }
        counter++;
    }
    const fallback = `${stem}_${Date.now()}${ext}`;
    used.add(fallback.toLowerCase());
    return fallback;
}

function computeControllerWebZipBytes(entries: WebFolderEntryMeta[]): number {
    const enc = new TextEncoder();
    let stdSum = 22;
    let need64 = entries.length >= 65535;
    for (const e of entries) {
        const nameLen = enc.encode(e.relPath).length;
        if (e.size >= 0xffffffff) need64 = true;
        stdSum += 30 + nameLen + e.size + 16 + 46 + nameLen;
    }
    if (stdSum >= 0xffffffff) need64 = true;
    if (!need64) return stdSum;
    let z64Sum = 56 + 20 + 22;
    for (const e of entries) {
        const nameLen = enc.encode(e.relPath).length;
        z64Sum += (30 + nameLen + 20) + e.size + 24 + (46 + nameLen + 28);
    }
    return z64Sum;
}

function randomToken(len: number): string {
    const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-";
    const bytes = crypto.getRandomValues(new Uint8Array(len));
    let out = "";
    for (let i = 0; i < len; i++) out += chars[bytes[i] % chars.length];
    return out;
}
