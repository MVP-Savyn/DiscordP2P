import { copyWithToast, sendMessage } from "@utils/discord";
import { PluginNative } from "@utils/types";
import { showToast, useEffect, useState } from "@webpack/common";

import { RendererFileBridge } from "./bridge";
import { FIXED_TMDB_API_KEY, PROVIDER_META, settings } from "./settings";
import type {
    PickedNativeFile,
    ShareProviderId,
    ShareRecord,
    TunnelState,
    UploadProgress
} from "./types";
import { WebRTCSeeder } from "./webrtc";

export const Native = VencordNative.pluginHelpers.DiscordP2P as PluginNative<typeof import("./native")>;

export type SelectedFileEntry =
    | { kind: "web"; file: File; filePath?: string; }
    | { kind: "native"; native: PickedNativeFile; };

export interface PluginRuntimeState {
    initialized: boolean;
    port: number | null;
    tunnel: TunnelState;
    shares: ShareRecord[];
    pendingByChannel: Record<string, SelectedFileEntry[]>;
}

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
        shares: [],
        pendingByChannel: {}
    };

    private listeners = new Set<() => void>();
    private bridge = new RendererFileBridge();
    private seeder: WebRTCSeeder | null = null;
    private statsPollTimer: number | null = null;

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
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
        this.seeder = new WebRTCSeeder(settings.store.webrtcSignalingUrl, (shareId, patch) => {
            const next = this.state.shares.map(s => (s.id === shareId ? { ...s, ...patch } : s));
            this.setState({ shares: next });
        });

        for (const share of res.shares) {
            if (share.provider === "webrtc" && share.filePath && share.status === "active") {
                this.seeder.addSource({ share, localServerPort: res.port });
            }
        }

        this.setState({
            initialized: true,
            port: res.port,
            tunnel: res.tunnel,
            shares: res.shares
        });

        this.startStatsPoll();

        if (settings.store.autoStartTunnel && res.tunnel.cloudflaredInstalled && !res.tunnel.running) {
            void this.ensureTunnelStarted().catch(() => {
                // Silent background warmup; errors surface when explicitly sending via Cloudflare
            });
        }
    }

    destroy() {
        if (this.statsPollTimer !== null) {
            clearInterval(this.statsPollTimer);
            this.statsPollTimer = null;
        }
        this.bridge.stop();
        this.seeder?.disconnect();
        this.seeder = null;
        this.setState({ pendingByChannel: {} });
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
                const sig = JSON.stringify({
                    t: [tunnel.running, tunnel.starting, tunnel.publicUrl, tunnel.cloudflaredInstalled, tunnel.lastError],
                    s: shares.map(x => [x.id, x.status, x.bytesServed, x.activeDownloaders, x.downloadsCount, x.url])
                });
                if (sig !== this.lastPollSignature) {
                    this.lastPollSignature = sig;
                    this.setState({ shares, tunnel });
                }
            } catch {
                // ignore background poll errors
            }
        }, 2500);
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
        if (status === "revoked") {
            const existing = this.state.shares.find(s => s.id === id);
            if (existing) this.seeder?.removeSource(existing.token);
            this.bridge.unregisterFile(id);
        }
        await Native.setShareStatus(id, status);
        await this.refresh();
    }

    async regenerateShareLink(id: string): Promise<ShareRecord | null> {
        const old = this.state.shares.find(s => s.id === id);
        const updated = await Native.regenerateShareLink(id);
        if (updated && updated.provider === "webrtc" && old && this.seeder) {
            this.seeder.removeSource(old.token);
            await this.seeder.ensureConnected();
            updated.url = this.seeder.buildShareUrl(settings.store.webrtcReceiverUrl, updated);
            this.seeder.addSource({
                share: updated,
                file: this.bridge.getFile(updated.id),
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
        if (!current.filePath && !file) {
            throw new Error("El archivo original ya no está disponible en disco ni en sesión.");
        }

        const entry: SelectedFileEntry = current.filePath
            ? {
                kind: "native",
                native: {
                    filePath: current.filePath,
                    filename: current.filename,
                    size: current.size,
                    mimeType: current.mimeType
                }
            }
            : { kind: "web", file: file! };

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
        info: { filename: string; size: number; mimeType: string; lastModified?: number; filePath?: string; },
        provider: ShareProviderId
    ): ShareRecord | null {
        const now = Date.now();
        for (const share of this.state.shares) {
            if (share.provider !== provider || share.status !== "active" || !share.url) continue;
            if (share.expiresAt && share.expiresAt <= now + 60_000) continue;
            if (share.filename !== info.filename || share.size !== info.size) continue;

            if (info.filePath && share.filePath) {
                if (share.filePath !== info.filePath) continue;
            } else if (info.lastModified != null && share.lastModified != null) {
                if (share.lastModified !== info.lastModified) continue;
            } else if (share.mimeType !== info.mimeType) {
                continue;
            }

            if (provider === "cloudflare") {
                if (!this.state.tunnel.running || !this.state.tunnel.publicUrl) continue;
                if (!share.url.startsWith(this.state.tunnel.publicUrl)) continue;
                if (!share.filePath && !this.bridge.getFile(share.id)) continue;
            } else if (provider === "webrtc") {
                if (!this.seeder || !share.url.includes(`peer=${this.seeder.getPeerId()}`)) continue;
                if (!share.filePath && !this.bridge.getFile(share.id)) continue;
            }

            return share;
        }
        return null;
    }

    async shareFiles(
        entries: SelectedFileEntry[],
        provider: ShareProviderId,
        onProgress?: (p: UploadProgress) => void
    ): Promise<ShareRecord[]> {
        if (!this.state.initialized) {
            await this.init();
        }

        const descriptors = entries.map(extractFileDescriptor);
        const results: Array<ShareRecord | null> = descriptors.map(info => this.findReusableShare(info, provider));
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
                    const cached = this.findReusableShare(descriptors[idx], "cloudflare");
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
                await this.seeder!.ensureConnected();
            }
        }

        let reusedCount = results.filter(Boolean).length;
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
            const record = await this.shareSingleFile(info, provider, webrtcBaseUrl, onProgress);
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
        info: { filename: string; size: number; mimeType: string; lastModified?: number; filePath?: string; file?: File; },
        provider: ShareProviderId,
        webrtcBaseUrl: string,
        onProgress?: (p: UploadProgress) => void
    ): Promise<ShareRecord> {
        if (provider === "cloudflare") {
            const id = randomToken(10);
            const token = randomToken(18);
            const publicUrl = this.state.tunnel.publicUrl!;
            const isVideo = /\.(mp4|webm|mov|m4v|mkv|ogv)$/i.test(info.filename);
            const url = `${publicUrl}/${isVideo ? "watch" : "dl"}/${token}/${encodeURIComponent(info.filename)}`;
            if (!info.filePath && info.file) {
                this.bridge.registerFile(id, info.file);
            }
            const record = await Native.createShareRecord({
                id,
                token,
                filename: info.filename,
                size: info.size,
                mimeType: info.mimeType,
                lastModified: info.lastModified,
                filePath: info.filePath,
                provider: "cloudflare",
                url
            });
            onProgress?.({
                taskId: id,
                provider: "cloudflare",
                filename: info.filename,
                loaded: info.size,
                total: info.size,
                stage: "finalizing"
            });
            const ready = await Native.waitForShareUrlReady(record.url, 25000);
            if (!ready) {
                throw new Error("El enlace de Cloudflare tardó demasiado en estar disponible. Inténtalo de nuevo.");
            }
            return record;
        }

        if (provider === "webrtc") {
            const id = randomToken(10);
            const token = randomToken(18);
            if (!info.filePath && info.file) {
                this.bridge.registerFile(id, info.file);
            }
            const provisionalUrl = `${webrtcBaseUrl.replace(/\/+$/, "")}/#peer=${this.seeder!.getPeerId()}&key=${token}&name=${encodeURIComponent(info.filename)}&size=${info.size}`;
            const record = await Native.createShareRecord({
                id,
                token,
                filename: info.filename,
                size: info.size,
                mimeType: info.mimeType,
                lastModified: info.lastModified,
                filePath: info.filePath,
                provider: "webrtc",
                url: provisionalUrl
            });
            record.url = this.seeder!.buildShareUrl(webrtcBaseUrl, record);
            this.seeder!.addSource({
                share: record,
                file: info.file,
                localServerPort: this.state.port ?? undefined
            });
            return record;
        }

        let bridgeShareId: string | undefined;
        if (!info.filePath && info.file) {
            bridgeShareId = randomToken(10);
            this.bridge.registerFile(bridgeShareId, info.file);
            await Native.createShareRecord({
                id: bridgeShareId,
                token: randomToken(18),
                filename: info.filename,
                size: info.size,
                mimeType: info.mimeType,
                lastModified: info.lastModified,
                provider,
                url: "pending://bridge"
            });
        }

        const taskId = randomToken(12);
        let poller: number | null = null;
        if (onProgress) {
            poller = window.setInterval(async () => {
                try {
                    const prog = await Native.getUploadProgress(taskId);
                    if (prog) onProgress(prog);
                } catch {
                    // ignore
                }
            }, 250);
        }

        try {
            const record = await Native.uploadToProvider({
                taskId,
                provider,
                filename: info.filename,
                size: info.size,
                mimeType: inputMime(info.mimeType),
                lastModified: info.lastModified,
                filePath: info.filePath,
                bridgeShareId,
                litterboxExpiry: settings.store.litterboxExpiry
            });
            if (onProgress) {
                const last = await Native.getUploadProgress(taskId);
                if (last) onProgress(last);
            }
            return record;
        } finally {
            if (poller !== null) clearInterval(poller);
            if (bridgeShareId) this.bridge.unregisterFile(bridgeShareId);
        }
    }
}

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

export function extractFileDescriptor(entry: SelectedFileEntry): {
    filename: string;
    size: number;
    mimeType: string;
    lastModified?: number;
    filePath?: string;
    file?: File;
} {
    if (entry.kind === "native") {
        return {
            filename: entry.native.filename,
            size: entry.native.size,
            mimeType: entry.native.mimeType,
            lastModified: entry.native.lastModified,
            filePath: entry.native.filePath
        };
    }
    const maybePath = (entry.file as any).path;
    return {
        filename: entry.file.name,
        size: entry.file.size,
        mimeType: entry.file.type || "application/octet-stream",
        lastModified: entry.file.lastModified,
        filePath: typeof maybePath === "string" && maybePath.length > 0 ? maybePath : undefined,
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
}

export function formatShareMessage(record: ShareRecord): string {
    const template = settings.store.messageTemplate || "[{filename}]({url}) ({size})";
    const providerLabel = PROVIDER_META[record.provider]?.name ?? record.provider;
    return template
        .replaceAll("{filename}", record.filename)
        .replaceAll("{size}", formatBytes(record.size))
        .replaceAll("{provider}", providerLabel)
        .replaceAll("{url}", record.url);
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

function randomToken(len: number): string {
    const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-";
    const bytes = crypto.getRandomValues(new Uint8Array(len));
    let out = "";
    for (let i = 0; i < len; i++) out += chars[bytes[i] % chars.length];
    return out;
}
