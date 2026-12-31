import type { ShareRecord } from "./types";

const CHUNK_SIZE = 64 * 1024; // 64 KB SCTP frame
const DISK_READ_SIZE = 1024 * 1024; // 1 MB super-slice from File
const MAX_RANGE_BYTES = 4 * 1024 * 1024; // 4 MB max range window
const MAX_BUFFERED_AMOUNT = 8 * 1024 * 1024; // 8 MB send buffer for higher WAN throughput
const LOW_BUFFERED_THRESHOLD = 2 * 1024 * 1024; // 2 MB resume threshold
const MAX_CONCURRENT_RANGES = 3;
const MAX_CONCURRENT_HTTP = 16;
const STATS_THROTTLE_MS = 250;
const DEFAULT_SIGNALING_URL = "wss://0.peerjs.com/peerjs";
const DISCONNECT_GRACE_MS = 12_000;
const BASE_STUN_SERVERS: RTCIceServer[] = [
    { urls: "stun:stun.cloudflare.com:3478" },
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" }
];

export interface WebRTCTurnConfig {
    urls?: string;
    username?: string;
    credential?: string;
}

function buildIceServers(turnConfig?: WebRTCTurnConfig): RTCIceServer[] {
    const servers: RTCIceServer[] = [...BASE_STUN_SERVERS];
    const rawUrls = (turnConfig?.urls || "")
        .split(/[\s,;]+/)
        .map(s => s.trim())
        .filter(s => /^turns?:/i.test(s));
    if (rawUrls.length > 0) {
        const entry: RTCIceServer = { urls: rawUrls.length === 1 ? rawUrls[0] : rawUrls };
        const user = turnConfig?.username?.trim();
        const cred = turnConfig?.credential?.trim();
        if (user) entry.username = user;
        if (cred) entry.credential = cred;
        servers.push(entry);
    }
    return servers;
}

function waitForBufferLow(dc: RTCDataChannel, timeoutMs = 250): Promise<void> {
    if (dc.bufferedAmount <= MAX_BUFFERED_AMOUNT || dc.readyState !== "open") {
        return Promise.resolve();
    }
    return new Promise<void>(resolve => {
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            dc.removeEventListener("bufferedamountlow", finish);
            resolve();
        };
        const timer = setTimeout(finish, timeoutMs);
        dc.addEventListener("bufferedamountlow", finish, { once: true });
    });
}

function frameMuxChunk(reqSeq: number, payload: Uint8Array): Uint8Array {
    const out = new Uint8Array(4 + payload.byteLength);
    const view = new DataView(out.buffer);
    view.setUint32(0, reqSeq >>> 0, false);
    out.set(payload, 4);
    return out;
}

function getSafeChunkSize(pc: RTCPeerConnection, overheadBytes = 4): number {
    const sctpMax = pc.sctp?.maxMessageSize;
    const limit = (typeof sctpMax === "number" && Number.isFinite(sctpMax) && sctpMax > 1024)
        ? Math.min(CHUNK_SIZE, sctpMax)
        : CHUNK_SIZE;
    return Math.max(8 * 1024, limit - overheadBytes - 64);
}

function isAllowedWebRtcHttpPath(rawPath: string, shareToken: string): boolean {
    if (!rawPath || typeof rawPath !== "string" || !rawPath.startsWith("/") || rawPath.startsWith("//")) return false;
    if (rawPath.includes("\0") || rawPath.includes("\\") || rawPath.includes("..")) return false;
    let pathname = "";
    try {
        const parsed = new URL(rawPath, "http://127.0.0.1");
        if (parsed.origin !== "http://127.0.0.1") return false;
        pathname = decodeURIComponent(parsed.pathname);
    } catch {
        return false;
    }
    if (pathname.includes("..") || pathname.includes("\\") || pathname.includes("\0")) return false;
    if (
        pathname.startsWith("/rpc") ||
        pathname.startsWith("/api/") ||
        pathname === "/api" ||
        pathname.startsWith("/p2p-proxy") ||
        pathname.startsWith("/remote-stream") ||
        pathname.startsWith("/remote-probe")
    ) {
        return false;
    }
    if (pathname === "/health" || pathname === "/watch.js" || pathname === "/hls.min.js") return true;
    const esc = shareToken.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const tokenRe = new RegExp(`^\\/(?:watch|meta|osubs|subs|sub|preview|stream|hls|dl|dl-entry|dl-zip|room|stats|auth|m3u)\\/${esc}(?:\\/|$)`);
    return tokenRe.test(pathname);
}

const ALLOWED_REQ_HEADERS = new Set([
    "range",
    "content-type",
    "accept",
    "if-range",
    "if-none-match",
    "if-modified-since"
]);

const ALLOWED_RES_HEADERS = new Set([
    "content-type",
    "content-length",
    "content-range",
    "accept-ranges",
    "content-disposition",
    "cache-control",
    "x-content-type-options",
    "content-security-policy",
    "etag",
    "last-modified",
    "vary"
]);

function decodeBase64ToBytes(b64: string): Uint8Array {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

function guessVideoMime(filename: string, fallback?: string): string {
    if (fallback && fallback !== "application/octet-stream") return fallback;
    const ext = filename.toLowerCase().split(".").pop() || "";
    if (ext === "mp4" || ext === "m4v") return "video/mp4";
    if (ext === "webm") return "video/webm";
    if (ext === "mkv") return "video/x-matroska";
    if (ext === "mov") return "video/quicktime";
    if (ext === "ogv") return "video/ogg";
    if (ext === "avi") return "video/x-msvideo";
    if (ext === "ts" || ext === "m2ts") return "video/mp2t";
    return fallback || "application/octet-stream";
}

export interface WebRTCShareSource {
    share: ShareRecord;
    file?: File;
    localServerPort?: number;
}

type StatsCallback = (shareId: string, patch: Partial<Pick<ShareRecord, "activeDownloaders" | "bytesServed" | "downloadsCount">>) => void;

export class WebRTCSeeder {
    private ws: WebSocket | null = null;
    private heartbeatTimer: number | null = null;
    private reconnectTimer: number | null = null;
    private manualDisconnect = false;
    private peerId: string;
    private wsToken: string;
    private signalingUrl: string;
    private turnConfig?: WebRTCTurnConfig;
    private sources = new Map<string, WebRTCShareSource>();
    private activePeers = new Map<string, RTCPeerConnection>();
    private pendingCandidates = new Map<string, RTCIceCandidateInit[]>();
    private onStats: StatsCallback;
    private lastStatsEmit = new Map<string, number>();
    private connected = false;
    private connectPromise: Promise<string> | null = null;

    constructor(signalingUrl: string | undefined, onStats: StatsCallback, turnConfig?: WebRTCTurnConfig) {
        this.signalingUrl = (signalingUrl || DEFAULT_SIGNALING_URL).trim();
        this.turnConfig = turnConfig;
        this.onStats = onStats;
        this.peerId = `dp2p_${randomId(14)}`;
        this.wsToken = randomId(12);
    }

    setTurnConfig(turnConfig?: WebRTCTurnConfig) {
        this.turnConfig = turnConfig;
    }

    private emitStats(shareId: string, patch: Partial<Pick<ShareRecord, "activeDownloaders" | "bytesServed" | "downloadsCount">>, force = false) {
        const now = Date.now();
        if (!force) {
            const last = this.lastStatsEmit.get(shareId) || 0;
            if (now - last < STATS_THROTTLE_MS) return;
        }
        this.lastStatsEmit.set(shareId, now);
        this.onStats(shareId, patch);
    }

    setSignalingUrl(url?: string) {
        const next = (url || DEFAULT_SIGNALING_URL).trim();
        if (next !== this.signalingUrl) {
            this.signalingUrl = next;
            this.disconnect();
        }
    }

    getPeerId(): string {
        return this.peerId;
    }

    addSource(source: WebRTCShareSource) {
        this.sources.set(source.share.token, source);
    }

    removeSource(token: string) {
        this.sources.delete(token);
    }

    buildShareUrl(receiverBaseUrl: string, share: ShareRecord, irohNodeId?: string | null): string {
        const base = receiverBaseUrl.trim().replace(/\/+$/, "");
        const params = new URLSearchParams({
            peer: this.peerId,
            key: share.token,
            name: share.filename,
            size: String(share.size)
        });
        if (irohNodeId && irohNodeId.trim()) {
            params.set("iroh", irohNodeId.trim());
        }
        if (this.signalingUrl !== DEFAULT_SIGNALING_URL) {
            params.set("sig", this.signalingUrl);
        }
        const sep = /\/p2p\/?$/i.test(base) ? (base.endsWith("/") ? "" : "/") : "/";
        return `${base}${sep}#${params.toString()}`;
    }

    async ensureConnected(): Promise<string> {
        this.manualDisconnect = false;
        if (this.reconnectTimer !== null) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        if (this.connected && this.ws?.readyState === WebSocket.OPEN) {
            return this.peerId;
        }
        if (this.connectPromise) return this.connectPromise;

        this.connectPromise = new Promise<string>((resolve, reject) => {
            let settled = false;
            const settleOk = (id: string) => {
                if (settled) return;
                settled = true;
                resolve(id);
            };
            const settleErr = (err: unknown) => {
                if (settled) return;
                settled = true;
                reject(err);
            };

            try {
                const wsUrl = buildSignalingWsUrl(this.signalingUrl, this.peerId, this.wsToken);
                const ws = new WebSocket(wsUrl);
                this.ws = ws;

                const timeout = window.setTimeout(() => {
                    if (!this.connected) {
                        this.connectPromise = null;
                        ws.close();
                        settleErr(new Error("Tiempo agotado conectando al servidor de señalización WebRTC."));
                    }
                }, 15000);

                ws.onmessage = ev => {
                    try {
                        const msg = JSON.parse(String(ev.data));
                        if (msg.type === "OPEN") {
                            clearTimeout(timeout);
                            this.connected = true;
                            this.connectPromise = null;
                            this.startHeartbeat();
                            settleOk(this.peerId);
                            return;
                        }
                        if (msg.type === "ERROR" || msg.type === "ID-TAKEN") {
                            clearTimeout(timeout);
                            this.connectPromise = null;
                            settleErr(new Error(msg.payload?.msg || msg.type));
                            return;
                        }
                        void this.handleSignal(msg);
                    } catch {
                        // ignore malformed message
                    }
                };

                ws.onerror = () => {
                    clearTimeout(timeout);
                    this.connected = false;
                    this.connectPromise = null;
                    settleErr(new Error("Error conectando al servidor de señalización WebRTC."));
                };

                ws.onclose = () => {
                    clearTimeout(timeout);
                    const wasConnected = this.connected;
                    this.connected = false;
                    this.connectPromise = null;
                    this.ws = null;
                    this.stopHeartbeat();
                    if (!wasConnected) {
                        settleErr(new Error("El servidor de señalización WebRTC cerró la conexión."));
                    }
                    if (!this.manualDisconnect && this.sources.size > 0) {
                        this.scheduleReconnect();
                    }
                };
            } catch (err) {
                this.connectPromise = null;
                settleErr(err);
            }
        });

        return this.connectPromise;
    }

    private scheduleReconnect(delayMs = 2500) {
        if (this.manualDisconnect || this.reconnectTimer !== null || this.sources.size === 0) return;
        this.reconnectTimer = window.setTimeout(() => {
            this.reconnectTimer = null;
            if (this.manualDisconnect || this.sources.size === 0) return;
            void this.ensureConnected().catch(() => {
                this.scheduleReconnect(Math.min(15000, delayMs * 2));
            });
        }, delayMs);
    }

    disconnect() {
        this.manualDisconnect = true;
        if (this.reconnectTimer !== null) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this.stopHeartbeat();
        this.connected = false;
        this.connectPromise = null;
        if (this.ws) {
            try { this.ws.close(); } catch { /* ignore */ }
            this.ws = null;
        }
        for (const pc of this.activePeers.values()) {
            try { pc.close(); } catch { /* ignore */ }
        }
        this.activePeers.clear();
        this.pendingCandidates.clear();
    }

    private startHeartbeat() {
        this.stopHeartbeat();
        this.heartbeatTimer = window.setInterval(() => {
            if (this.ws?.readyState === WebSocket.OPEN) {
                this.ws.send(JSON.stringify({ type: "HEARTBEAT" }));
            }
        }, 20000);
    }

    private stopHeartbeat() {
        if (this.heartbeatTimer !== null) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }
    }

    private sendSignal(msg: Record<string, any>) {
        if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify(msg));
        }
    }

    private async handleSignal(msg: any) {
        const remoteId = msg.src as string | undefined;
        if (!remoteId) return;
        const connId = msg.payload?.connectionId || remoteId;
        const key = `${remoteId}:${connId}`;

        if (msg.type === "OFFER") {
            const pc = new RTCPeerConnection({ iceServers: buildIceServers(this.turnConfig) });
            this.activePeers.set(key, pc);
            let disconnectTimer: number | null = null;
            const clearDisconnectTimer = () => {
                if (disconnectTimer !== null) {
                    clearTimeout(disconnectTimer);
                    disconnectTimer = null;
                }
            };
            const closePeer = () => {
                clearDisconnectTimer();
                this.activePeers.delete(key);
                this.pendingCandidates.delete(key);
                try { pc.close(); } catch { /* ignore */ }
            };

            pc.onicecandidate = ev => {
                if (ev.candidate) {
                    this.sendSignal({
                        type: "CANDIDATE",
                        dst: remoteId,
                        payload: {
                            candidate: ev.candidate,
                            connectionId: connId,
                            type: "data"
                        }
                    });
                }
            };

            pc.onconnectionstatechange = () => {
                const state = pc.connectionState;
                if (state === "connected" || state === "connecting") {
                    clearDisconnectTimer();
                    return;
                }
                if (state === "disconnected") {
                    clearDisconnectTimer();
                    disconnectTimer = window.setTimeout(() => {
                        if (["disconnected", "failed", "closed"].includes(pc.connectionState)) {
                            closePeer();
                        }
                    }, DISCONNECT_GRACE_MS);
                    return;
                }
                if (state === "failed" || state === "closed") {
                    closePeer();
                }
            };

            pc.ondatachannel = ev => {
                this.attachDataChannel(ev.channel, pc, key);
            };

            await pc.setRemoteDescription(new RTCSessionDescription(msg.payload.sdp));
            const queued = this.pendingCandidates.get(key);
            if (queued?.length) {
                this.pendingCandidates.delete(key);
                for (const c of queued) {
                    await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => { /* ignore */ });
                }
            }
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            const answerSdp = pc.localDescription?.toJSON ? pc.localDescription.toJSON() : pc.localDescription;

            this.sendSignal({
                type: "ANSWER",
                dst: remoteId,
                payload: {
                    sdp: answerSdp,
                    connectionId: connId,
                    type: "data",
                    browser: "Chrome"
                }
            });
        } else if (msg.type === "CANDIDATE") {
            const pc = this.activePeers.get(key);
            const cand = msg.payload?.candidate;
            if (!cand) return;
            if (pc && pc.remoteDescription) {
                try {
                    await pc.addIceCandidate(new RTCIceCandidate(cand));
                } catch {
                    // ignore stale candidate
                }
            } else {
                const list = this.pendingCandidates.get(key) || [];
                if (list.length < 64) list.push(cand);
                this.pendingCandidates.set(key, list);
            }
        }
    }

    private attachDataChannel(dc: RTCDataChannel, pc: RTCPeerConnection, peerKey: string) {
        dc.binaryType = "arraybuffer";
        dc.bufferedAmountLowThreshold = LOW_BUFFERED_THRESHOLD;

        let authedSource: WebRTCShareSource | null = null;
        let cancelled = false;
        let activeCounted = false;
        let muxEnabled = false;
        let currentRangeId: string | null = null;
        const activeRanges = new Map<string, { reqSeq: number; cancelled: boolean; abort: AbortController; }>();
        const activeHttp = new Map<number, { cancelled: boolean; abort: AbortController; }>();

        const cleanup = () => {
            cancelled = true;
            currentRangeId = null;
            for (const r of activeRanges.values()) {
                r.cancelled = true;
                try { r.abort.abort(); } catch { /* ignore */ }
            }
            activeRanges.clear();
            for (const h of activeHttp.values()) {
                h.cancelled = true;
                try { h.abort.abort(); } catch { /* ignore */ }
            }
            activeHttp.clear();
            if (activeCounted && authedSource) {
                activeCounted = false;
                const s = authedSource.share;
                s.activeDownloaders = Math.max(0, s.activeDownloaders - 1);
                this.emitStats(s.id, { activeDownloaders: s.activeDownloaders, bytesServed: s.bytesServed }, true);
            }
            this.activePeers.delete(peerKey);
        };

        dc.onclose = cleanup;
        dc.onerror = cleanup;

        dc.onmessage = async ev => {
            if (typeof ev.data !== "string") return;
            try {
                const req = JSON.parse(ev.data);
                if (req.type === "AUTH") {
                    const source = this.sources.get(String(req.token ?? ""));
                    if (!source || source.share.status !== "active") {
                        dc.send(JSON.stringify({ type: "ERROR", message: "Enlace inválido, pausado o revocado." }));
                        dc.close();
                        return;
                    }
                    authedSource = source;
                    muxEnabled = Boolean(req.mux);
                    dc.send(JSON.stringify({
                        type: "META",
                        token: source.share.token,
                        filename: source.share.filename,
                        size: source.share.size,
                        mimeType: guessVideoMime(source.share.filename, source.share.mimeType),
                        mux: muxEnabled,
                        http: Boolean(source.localServerPort)
                    }));
                } else if (req.type === "HTTP_REQ" && authedSource) {
                    const s = authedSource.share;
                    const reqSeq = Number(req.reqSeq) >>> 0;
                    const rawPath = String(req.path || "");
                    const method = String(req.method || "GET").toUpperCase();
                    if (!reqSeq) return;
                    if (s.status !== "active") {
                        dc.send(JSON.stringify({ type: "HTTP_RES_ERR", reqSeq, status: 410, message: "Envío pausado o revocado." }));
                        return;
                    }
                    if (!authedSource.localServerPort) {
                        dc.send(JSON.stringify({ type: "HTTP_RES_ERR", reqSeq, status: 503, message: "Servidor local no disponible." }));
                        return;
                    }
                    if (method !== "GET" && method !== "HEAD" && method !== "POST") {
                        dc.send(JSON.stringify({ type: "HTTP_RES_ERR", reqSeq, status: 405, message: "Método no permitido." }));
                        return;
                    }
                    if (!isAllowedWebRtcHttpPath(rawPath, s.token)) {
                        dc.send(JSON.stringify({ type: "HTTP_RES_ERR", reqSeq, status: 403, message: "Ruta no permitida." }));
                        return;
                    }
                    if (!activeCounted && /^\/(?:watch|dl|dl-entry|dl-zip|stream|hls)\//.test(rawPath)) {
                        activeCounted = true;
                        s.activeDownloaders++;
                        s.downloadsCount++;
                        this.emitStats(s.id, {
                            activeDownloaders: s.activeDownloaders,
                            downloadsCount: s.downloadsCount
                        }, true);
                    }
                    while (activeHttp.size >= MAX_CONCURRENT_HTTP) {
                        const oldestKey = activeHttp.keys().next().value;
                        if (oldestKey === undefined) break;
                        const oldest = activeHttp.get(oldestKey);
                        if (oldest) {
                            oldest.cancelled = true;
                            try { oldest.abort.abort(); } catch { /* ignore */ }
                        }
                        activeHttp.delete(oldestKey);
                    }
                    const state = { cancelled: false, abort: new AbortController() };
                    activeHttp.set(reqSeq, state);
                    const reqHeaders: Record<string, string> = {};
                    if (req.headers && typeof req.headers === "object") {
                        for (const [k, v] of Object.entries(req.headers)) {
                            const lower = k.toLowerCase();
                            if (ALLOWED_REQ_HEADERS.has(lower) && typeof v === "string") {
                                reqHeaders[lower] = v;
                            }
                        }
                    }
                    let bodyBytes: Uint8Array | undefined;
                    if (method === "POST" && typeof req.bodyBase64 === "string" && req.bodyBase64.length > 0) {
                        if (req.bodyBase64.length > 2 * 1024 * 1024) {
                            activeHttp.delete(reqSeq);
                            dc.send(JSON.stringify({ type: "HTTP_RES_ERR", reqSeq, status: 413, message: "Cuerpo demasiado grande." }));
                            return;
                        }
                        bodyBytes = decodeBase64ToBytes(req.bodyBase64);
                    }
                    const countServedBytes = /^\/(?:dl|dl-entry|dl-zip|stream|hls)\//.test(rawPath);
                    void this.proxyHttpOverChannel(
                        authedSource,
                        dc,
                        pc,
                        reqSeq,
                        method,
                        rawPath,
                        reqHeaders,
                        bodyBytes,
                        countServedBytes,
                        () => cancelled || state.cancelled,
                        state.abort.signal
                    ).finally(() => {
                        if (activeHttp.get(reqSeq) === state) activeHttp.delete(reqSeq);
                        if (countServedBytes) {
                            this.emitStats(s.id, { bytesServed: s.bytesServed }, true);
                        }
                    });
                } else if (req.type === "HTTP_ABORT") {
                    const targetSeq = Number(req.reqSeq) >>> 0;
                    const state = activeHttp.get(targetSeq);
                    if (state) {
                        state.cancelled = true;
                        try { state.abort.abort(); } catch { /* ignore */ }
                        activeHttp.delete(targetSeq);
                    }
                } else if (req.type === "START" && authedSource) {
                    const s = authedSource.share;
                    if (s.status !== "active") {
                        dc.send(JSON.stringify({ type: "ERROR", message: "Envío pausado o revocado." }));
                        dc.close();
                        return;
                    }
                    if (!activeCounted) {
                        activeCounted = true;
                        s.activeDownloaders++;
                        s.downloadsCount++;
                        this.emitStats(s.id, {
                            activeDownloaders: s.activeDownloaders,
                            downloadsCount: s.downloadsCount
                        }, true);
                    }
                    await this.streamFileOverChannel(authedSource, dc, pc, Number(req.offset) || 0, () => cancelled);
                } else if (req.type === "READ_RANGE" && authedSource) {
                    const s = authedSource.share;
                    const reqId = String(req.reqId || "");
                    if (s.status !== "active") {
                        dc.send(JSON.stringify({ type: "RANGE_ERROR", reqId, message: "Envío pausado o revocado." }));
                        return;
                    }
                    if (s.folderPath || s.filePaths?.length || s.webFolderEntries?.length) {
                        dc.send(JSON.stringify({ type: "RANGE_ERROR", reqId, message: "Los archivos .zip virtuales se descargan en flujo secuencial." }));
                        return;
                    }
                    if (!activeCounted) {
                        activeCounted = true;
                        s.activeDownloaders++;
                        s.downloadsCount++;
                        this.emitStats(s.id, {
                            activeDownloaders: s.activeDownloaders,
                            downloadsCount: s.downloadsCount
                        }, true);
                    }
                    const start = Math.max(0, Math.min(s.size - 1, Number(req.start) || 0));
                    const reqEnd = Number.isFinite(Number(req.end)) ? Number(req.end) : s.size - 1;
                    const end = Math.max(start, Math.min(s.size - 1, reqEnd, start + MAX_RANGE_BYTES - 1));
                    const reqSeq = Number(req.reqSeq) >>> 0;

                    if (muxEnabled && reqSeq > 0) {
                        // Evict oldest active range if browser exceeds concurrency cap
                        while (activeRanges.size >= MAX_CONCURRENT_RANGES) {
                            const oldestKey = activeRanges.keys().next().value;
                            if (!oldestKey) break;
                            const oldest = activeRanges.get(oldestKey);
                            if (oldest) {
                                oldest.cancelled = true;
                                try { oldest.abort.abort(); } catch { /* ignore */ }
                            }
                            activeRanges.delete(oldestKey);
                        }
                        const state = { reqSeq, cancelled: false, abort: new AbortController() };
                        activeRanges.set(reqId, state);
                        dc.send(JSON.stringify({ type: "RANGE_START", reqId, reqSeq, start, end, total: s.size }));
                        // Run concurrently so parallel MKV/MP4 header+seek probes never block each other
                        void this.streamRangeOverChannel(
                            authedSource,
                            dc,
                            pc,
                            start,
                            end,
                            () => cancelled || state.cancelled,
                            state.abort.signal,
                            reqSeq
                        ).then(() => {
                            if (!cancelled && !state.cancelled && dc.readyState === "open") {
                                dc.send(JSON.stringify({ type: "RANGE_END", reqId, reqSeq }));
                            }
                        }).catch((err: any) => {
                            if (!cancelled && !state.cancelled && dc.readyState === "open") {
                                try {
                                    dc.send(JSON.stringify({ type: "RANGE_ERROR", reqId, reqSeq, message: err?.message || "Error leyendo rango." }));
                                } catch { /* ignore */ }
                            }
                        }).finally(() => {
                            if (activeRanges.get(reqId) === state) {
                                activeRanges.delete(reqId);
                            }
                            this.emitStats(s.id, { bytesServed: s.bytesServed }, true);
                        });
                    } else {
                        currentRangeId = reqId;
                        const abort = new AbortController();
                        dc.send(JSON.stringify({ type: "RANGE_START", reqId, start, end, total: s.size }));
                        await this.streamRangeOverChannel(authedSource, dc, pc, start, end, () => cancelled || currentRangeId !== reqId, abort.signal, 0);
                        if (!cancelled && currentRangeId === reqId && dc.readyState === "open") {
                            dc.send(JSON.stringify({ type: "RANGE_END", reqId }));
                        }
                        this.emitStats(s.id, { bytesServed: s.bytesServed }, true);
                    }
                } else if (req.type === "ABORT_RANGE") {
                    const targetId = String(req.reqId || "");
                    const state = activeRanges.get(targetId);
                    if (state) {
                        state.cancelled = true;
                        try { state.abort.abort(); } catch { /* ignore */ }
                        activeRanges.delete(targetId);
                    }
                    if (currentRangeId === targetId) {
                        currentRangeId = null;
                    }
                }
            } catch (err: any) {
                try {
                    dc.send(JSON.stringify({ type: "ERROR", message: err?.message || "Error leyendo archivo." }));
                } catch { /* ignore */ }
            }
        };
    }

    private async proxyHttpOverChannel(
        source: WebRTCShareSource,
        dc: RTCDataChannel,
        pc: RTCPeerConnection,
        reqSeq: number,
        method: string,
        rawPath: string,
        headers: Record<string, string>,
        bodyBytes: Uint8Array | undefined,
        countServedBytes: boolean,
        isCancelled: () => boolean,
        signal: AbortSignal
    ) {
        const { share, localServerPort } = source;
        if (!localServerPort) return;
        const maxPayload = getSafeChunkSize(pc, 4);
        let headSent = false;
        try {
            const resp = await fetch(`http://127.0.0.1:${localServerPort}${rawPath}`, {
                method,
                headers,
                body: bodyBytes ? (bodyBytes as unknown as BodyInit) : undefined,
                redirect: "manual",
                signal
            });
            if (isCancelled() || dc.readyState !== "open") return;

            const outHeaders: Record<string, string> = {};
            resp.headers.forEach((value, key) => {
                const lower = key.toLowerCase();
                if (ALLOWED_RES_HEADERS.has(lower)) {
                    outHeaders[lower] = value;
                }
            });
            if (resp.status >= 300 && resp.status < 400) {
                const loc = resp.headers.get("location");
                if (loc && loc.startsWith("/") && isAllowedWebRtcHttpPath(loc, share.token)) {
                    outHeaders["location"] = loc;
                }
            }
            dc.send(JSON.stringify({
                type: "HTTP_RES_HEAD",
                reqSeq,
                status: resp.status,
                headers: outHeaders
            }));
            headSent = true;

            if (method === "HEAD" || !resp.body || resp.status === 204 || resp.status === 304) {
                if (!isCancelled() && dc.readyState === "open") {
                    dc.send(JSON.stringify({ type: "HTTP_RES_END", reqSeq }));
                }
                return;
            }

            const reader = resp.body.getReader();
            try {
                while (!isCancelled() && dc.readyState === "open") {
                    const { value, done } = await reader.read();
                    if (done) break;
                    if (!value || value.byteLength === 0) continue;
                    let pos = 0;
                    while (pos < value.byteLength && !isCancelled() && dc.readyState === "open") {
                        if (dc.bufferedAmount > MAX_BUFFERED_AMOUNT) {
                            await waitForBufferLow(dc);
                            continue;
                        }
                        const next = Math.min(pos + maxPayload, value.byteLength);
                        const slice = value.subarray(pos, next);
                        dc.send(frameMuxChunk(reqSeq, slice) as unknown as ArrayBuffer);
                        pos = next;
                        if (countServedBytes) {
                            share.bytesServed += slice.byteLength;
                            this.emitStats(share.id, { bytesServed: share.bytesServed });
                        }
                    }
                }
            } finally {
                await reader.cancel().catch(() => { /* ignore */ });
            }
            if (!isCancelled() && dc.readyState === "open") {
                dc.send(JSON.stringify({ type: "HTTP_RES_END", reqSeq }));
            }
        } catch (err: any) {
            if (isCancelled() || dc.readyState !== "open") return;
            try {
                console.warn("[DiscordP2P WebRTC] HTTP proxy error:", method, rawPath, err);
                dc.send(JSON.stringify({
                    type: "HTTP_RES_ERR",
                    reqSeq,
                    status: 502,
                    message: `${err?.message || "Error leyendo servidor local."} (${method} ${rawPath.split("?")[0]})`
                }));
            } catch { /* ignore */ }
        }
    }

    private async streamRangeOverChannel(
        source: WebRTCShareSource,
        dc: RTCDataChannel,
        pc: RTCPeerConnection,
        start: number,
        endInclusive: number,
        isCancelled: () => boolean,
        signal?: AbortSignal,
        muxReqSeq = 0
    ) {
        const { share, file, localServerPort } = source;
        const maxPayload = getSafeChunkSize(pc, muxReqSeq > 0 ? 4 : 0);
        const sendPayload = (slice: Uint8Array) => {
            if (muxReqSeq > 0) {
                dc.send(frameMuxChunk(muxReqSeq, slice) as unknown as ArrayBuffer);
            } else {
                dc.send(slice as unknown as ArrayBuffer);
            }
            share.bytesServed += slice.byteLength;
            this.emitStats(share.id, { bytesServed: share.bytesServed });
        };

        if (file) {
            let offset = start;
            while (offset <= endInclusive && !isCancelled() && dc.readyState === "open") {
                const sliceEnd = Math.min(offset + DISK_READ_SIZE - 1, endInclusive);
                const ab = await file.slice(offset, sliceEnd + 1).arrayBuffer();
                const bytes = new Uint8Array(ab);
                let pos = 0;
                while (pos < bytes.byteLength && !isCancelled() && dc.readyState === "open") {
                    if (dc.bufferedAmount > MAX_BUFFERED_AMOUNT) {
                        await waitForBufferLow(dc);
                        continue;
                    }
                    const next = Math.min(pos + maxPayload, bytes.byteLength);
                    sendPayload(bytes.subarray(pos, next));
                    pos = next;
                }
                offset = sliceEnd + 1;
            }
            return;
        }

        if (localServerPort) {
            // Single streaming HTTP Range request per WebRTC range instead of one fetch per 64 KB chunk
            const resp = await fetch(`http://127.0.0.1:${localServerPort}/dl/${share.token}/${encodeURIComponent(share.filename)}`, {
                headers: { Range: `bytes=${start}-${endInclusive}` },
                signal
            });
            if (!resp.ok || !resp.body) {
                throw new Error(`HTTP ${resp.status} leyendo disco local`);
            }
            const reader = resp.body.getReader();
            try {
                while (!isCancelled() && dc.readyState === "open") {
                    const { value, done } = await reader.read();
                    if (done) break;
                    if (!value || value.byteLength === 0) continue;
                    let pos = 0;
                    while (pos < value.byteLength && !isCancelled() && dc.readyState === "open") {
                        if (dc.bufferedAmount > MAX_BUFFERED_AMOUNT) {
                            await waitForBufferLow(dc);
                            continue;
                        }
                        const next = Math.min(pos + maxPayload, value.byteLength);
                        sendPayload(value.subarray(pos, next));
                        pos = next;
                    }
                }
            } finally {
                await reader.cancel().catch(() => { /* ignore */ });
            }
            return;
        }

        throw new Error("Sin fuente de lectura disponible.");
    }

    private async streamFileOverChannel(
        source: WebRTCShareSource,
        dc: RTCDataChannel,
        pc: RTCPeerConnection,
        startOffset: number,
        isCancelled: () => boolean
    ) {
        const { share, file, localServerPort } = source;
        const maxPayload = getSafeChunkSize(pc, 0);
        const isVirtualZip = Boolean(share.folderPath || share.filePaths?.length || share.webFolderEntries?.length);

        const pumpReadable = async (reader: ReadableStreamDefaultReader<Uint8Array>, abortCtrl: AbortController, skipBytes = 0) => {
            let toSkip = Math.max(0, skipBytes);
            try {
                while (!isCancelled() && dc.readyState === "open") {
                    const { value, done } = await reader.read();
                    if (done) break;
                    if (!value || value.byteLength === 0) continue;
                    let slice = value;
                    if (toSkip > 0) {
                        if (toSkip >= slice.byteLength) {
                            toSkip -= slice.byteLength;
                            continue;
                        }
                        slice = slice.subarray(toSkip);
                        toSkip = 0;
                    }
                    let pos = 0;
                    while (pos < slice.byteLength && !isCancelled() && dc.readyState === "open") {
                        if (dc.bufferedAmount > MAX_BUFFERED_AMOUNT) {
                            await waitForBufferLow(dc, 300);
                            continue;
                        }
                        const end = Math.min(pos + maxPayload, slice.byteLength);
                        const chunk = slice.subarray(pos, end);
                        dc.send(chunk as unknown as ArrayBuffer);
                        pos = end;
                        share.bytesServed += chunk.byteLength;
                        this.emitStats(share.id, { bytesServed: share.bytesServed });
                    }
                }
            } finally {
                if (isCancelled() || dc.readyState !== "open") {
                    abortCtrl.abort();
                }
                await reader.cancel().catch(() => { /* ignore */ });
                this.emitStats(share.id, { bytesServed: share.bytesServed }, true);
            }
        };

        if (file && !isVirtualZip) {
            let offset = startOffset;
            while (offset < share.size && !isCancelled() && dc.readyState === "open") {
                const sliceEnd = Math.min(offset + DISK_READ_SIZE, share.size);
                const ab = await file.slice(offset, sliceEnd).arrayBuffer();
                const bytes = new Uint8Array(ab);
                let pos = 0;
                while (pos < bytes.byteLength && !isCancelled() && dc.readyState === "open") {
                    if (dc.bufferedAmount > MAX_BUFFERED_AMOUNT) {
                        await waitForBufferLow(dc, 300);
                        continue;
                    }
                    const next = Math.min(pos + maxPayload, bytes.byteLength);
                    const chunk = bytes.subarray(pos, next);
                    dc.send(chunk as unknown as ArrayBuffer);
                    pos = next;
                    share.bytesServed += chunk.byteLength;
                    this.emitStats(share.id, { bytesServed: share.bytesServed });
                }
                offset = sliceEnd;
            }
            this.emitStats(share.id, { bytesServed: share.bytesServed }, true);
            if (!isCancelled() && dc.readyState === "open") {
                dc.send(JSON.stringify({ type: "EOF" }));
            }
            return;
        }

        if (localServerPort) {
            const abortCtrl = new AbortController();
            const headers: Record<string, string> = {};
            let skipBytes = 0;
            if (isVirtualZip) {
                skipBytes = startOffset;
            } else if (startOffset > 0) {
                headers.Range = `bytes=${startOffset}-${Math.max(startOffset, share.size - 1)}`;
            }
            const resp = await fetch(`http://127.0.0.1:${localServerPort}/dl/${share.token}/${encodeURIComponent(share.filename)}`, {
                headers,
                signal: abortCtrl.signal
            });
            if (!resp.ok || !resp.body) {
                throw new Error(`HTTP ${resp.status} leyendo disco local`);
            }
            await pumpReadable(resp.body.getReader(), abortCtrl, skipBytes);
            if (!isCancelled() && dc.readyState === "open") {
                dc.send(JSON.stringify({ type: "EOF" }));
            }
            return;
        }

        throw new Error("Sin fuente de lectura disponible.");
    }
}

function buildSignalingWsUrl(baseUrl: string, peerId: string, wsToken: string): string {
    const u = new URL(baseUrl);
    if (u.hostname.endsWith("peerjs.com") || u.pathname.endsWith("/peerjs")) {
        u.searchParams.set("key", u.searchParams.get("key") || "peerjs");
        u.searchParams.set("id", peerId);
        u.searchParams.set("token", wsToken);
        u.searchParams.set("version", "1.5.4");
    } else {
        u.searchParams.set("id", peerId);
        u.searchParams.set("token", wsToken);
    }
    return u.toString();
}

export async function downloadWebRtcInDiscord(
    shareUrl: string,
    onProgress?: (percent: number) => void,
    turnConfig?: WebRTCTurnConfig
): Promise<void> {
    const u = new URL(shareUrl);
    const params = new URLSearchParams(u.hash.startsWith("#") ? u.hash.slice(1) : u.search);
    const targetPeer = params.get("peer");
    const token = params.get("key");
    const fallbackName = params.get("name") || "archivo";
    const fallbackSize = Number(params.get("size") || 0);
    const sigBase = params.get("sig") || DEFAULT_SIGNALING_URL;

    if (!targetPeer || !token) {
        throw new Error("Enlace WebRTC inválido o incompleto.");
    }

    const myId = `dp2p_rx_${randomId(12)}`;
    const wsToken = randomId(10);
    const connId = `dc_${randomId(10)}`;

    const ws = new WebSocket(buildSignalingWsUrl(sigBase, myId, wsToken));
    const pc = new RTCPeerConnection({ iceServers: buildIceServers(turnConfig) });
    const dc = pc.createDataChannel("discordp2p", { ordered: true });
    dc.binaryType = "arraybuffer";

    let writable: any = null;
    if ("showSaveFilePicker" in window) {
        try {
            const handle = await (window as any).showSaveFilePicker({ suggestedName: fallbackName });
            writable = await handle.createWritable();
        } catch (err: any) {
            if (err?.name === "AbortError") {
                ws.close();
                pc.close();
                throw new Error("Guardado cancelado.");
            }
            writable = null;
        }
    }

    await new Promise<void>((resolve, reject) => {
        let settled = false;
        let fileMeta = { filename: fallbackName, size: fallbackSize, mimeType: "application/octet-stream" };
        let chunks: ArrayBuffer[] = [];
        let received = 0;
        let pendingCandidates: RTCIceCandidateInit[] = [];
        let writeQueue = Promise.resolve();

        const cleanup = () => {
            try { dc.close(); } catch { /* ignore */ }
            try { pc.close(); } catch { /* ignore */ }
            try { ws.close(); } catch { /* ignore */ }
        };

        const fail = (err: Error) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err);
        };

        const timeout = window.setTimeout(() => {
            fail(new Error("El remitente no respondió o cerró Discord."));
        }, 20000);

        const sendSig = (obj: unknown) => {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
        };

        pc.onicecandidate = ev => {
            if (ev.candidate) {
                sendSig({
                    type: "CANDIDATE",
                    dst: targetPeer,
                    payload: { candidate: ev.candidate, connectionId: connId, type: "data" }
                });
            }
        };

        pc.oniceconnectionstatechange = () => {
            if (pc.iceConnectionState === "failed") {
                clearTimeout(timeout);
                fail(new Error("Conexión P2P bloqueada por NAT o firewall."));
            }
        };

        ws.onerror = () => fail(new Error("No se pudo conectar al servidor de señalización WebRTC."));

        ws.onmessage = async ev => {
            try {
                const msg = JSON.parse(String(ev.data));
                if (msg.type === "OPEN") {
                    const offer = await pc.createOffer();
                    await pc.setLocalDescription(offer);
                    const offerSdp = pc.localDescription?.toJSON ? pc.localDescription.toJSON() : pc.localDescription;
                    sendSig({
                        type: "OFFER",
                        dst: targetPeer,
                        payload: {
                            sdp: offerSdp,
                            connectionId: connId,
                            type: "data",
                            label: "discordp2p",
                            serialization: "binary",
                            reliable: true,
                            browser: "Chrome"
                        }
                    });
                } else if (msg.type === "ANSWER" && msg.payload?.sdp) {
                    await pc.setRemoteDescription(new RTCSessionDescription(msg.payload.sdp));
                    if (pendingCandidates.length) {
                        const list = pendingCandidates.splice(0);
                        for (const c of list) {
                            await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => { /* ignore */ });
                        }
                    }
                } else if (msg.type === "CANDIDATE" && msg.payload?.candidate) {
                    if (pc.remoteDescription) {
                        await pc.addIceCandidate(new RTCIceCandidate(msg.payload.candidate)).catch(() => { /* ignore */ });
                    } else if (pendingCandidates.length < 64) {
                        pendingCandidates.push(msg.payload.candidate);
                    }
                } else if (msg.type === "ERROR" || msg.type === "EXPIRE" || msg.type === "LEAVE") {
                    clearTimeout(timeout);
                    fail(new Error(msg.payload?.msg || "El remitente no está conectado o cerró Discord."));
                }
            } catch {
                // ignore malformed message
            }
        };

        dc.onopen = () => {
            dc.send(JSON.stringify({ type: "AUTH", token }));
        };

        dc.onmessage = ev => {
            if (typeof ev.data === "string") {
                try {
                    const msg = JSON.parse(ev.data);
                    if (msg.type === "ERROR") {
                        clearTimeout(timeout);
                        fail(new Error(msg.message || "Error del remitente."));
                    } else if (msg.type === "META") {
                        clearTimeout(timeout);
                        fileMeta = msg;
                        dc.send(JSON.stringify({ type: "START", offset: 0 }));
                    } else if (msg.type === "EOF") {
                        writeQueue = writeQueue.then(async () => {
                            if (writable) {
                                await writable.close();
                            } else {
                                const blob = new Blob(chunks, { type: fileMeta.mimeType || "application/octet-stream" });
                                const a = document.createElement("a");
                                a.href = URL.createObjectURL(blob);
                                a.download = fileMeta.filename;
                                a.click();
                                setTimeout(() => URL.revokeObjectURL(a.href), 10000);
                                chunks = [];
                            }
                            if (!settled) {
                                settled = true;
                                cleanup();
                                onProgress?.(100);
                                resolve();
                            }
                        });
                    }
                } catch {
                    // ignore
                }
                return;
            }

            const buf = ev.data as ArrayBuffer;
            received += buf.byteLength;
            const total = fileMeta.size || 1;
            onProgress?.(Math.min(99, Math.round((received / total) * 100)));

            if (writable) {
                writeQueue = writeQueue.then(() => writable.write(buf));
            } else {
                chunks.push(buf);
            }
        };
    });
}

export interface WebRtcInlineSession {
    filename: string;
    size: number;
    mimeType: string;
    close(): void;
}

const INLINE_LRU_MAX_BYTES = 16 * 1024 * 1024;
const INLINE_POST_BATCH_BYTES = 256 * 1024;
const DISCORDP2P_PEER_ID_RE = /^dp2p_[A-Za-z0-9_-]+$/;

export function isDiscordP2pWebRtcUrl(url: string | URL): boolean {
    try {
        const u = typeof url === "string" ? new URL(url) : url;
        if (u.protocol !== "https:" && u.protocol !== "http:") return false;
        const host = u.hostname.toLowerCase();
        const isGithubPages = host === "github.io" || host.endsWith(".github.io");
        const isCinemaCord = host.includes("cinemacord") || /^\/cinemacord(?:\/|$)/i.test(u.pathname);
        if (isCinemaCord) return false;
        if (isGithubPages && !/^\/discordp2p(?:\/|$)/i.test(u.pathname)) return false;
        if (!u.hash.startsWith("#")) return false;
        const params = new URLSearchParams(u.hash.slice(1));
        const targetPeer = params.get("peer")?.trim() || "";
        const token = params.get("key")?.trim() || "";
        return DISCORDP2P_PEER_ID_RE.test(targetPeer) && token.length > 0;
    } catch {
        return false;
    }
}

export function parseWebRtcShareUrl(shareUrl: string): {
    targetPeer: string;
    token: string;
    filename: string;
    size: number;
    signalingUrl: string;
    irohNodeId?: string;
} | null {
    try {
        const u = new URL(shareUrl);
        if (!isDiscordP2pWebRtcUrl(u)) return null;
        const params = new URLSearchParams(u.hash.slice(1));
        const targetPeer = params.get("peer")!.trim();
        const token = params.get("key")!.trim();
        const irohNodeId = params.get("iroh")?.trim() || undefined;
        return {
            targetPeer,
            token,
            filename: params.get("name") || "video.mp4",
            size: Number(params.get("size") || 0),
            signalingUrl: params.get("sig") || DEFAULT_SIGNALING_URL,
            irohNodeId
        };
    } catch {
        return null;
    }
}

export async function startWebRtcInlineProxy(
    shareUrl: string,
    createProxy: (meta: { filename: string; size: number; mimeType?: string; }) => Promise<{ streamId: string; url: string; baseUrl: string; }>,
    onCloseProxy?: (streamId: string) => void,
    turnConfig?: WebRTCTurnConfig
): Promise<{ proxyUrl: string; session: WebRtcInlineSession; }> {
    const parsed = parseWebRtcShareUrl(shareUrl);
    if (!parsed) throw new Error("Enlace WebRTC inválido o incompleto.");

    const myId = `dp2p_inl_${randomId(10)}`;
    const wsToken = randomId(10);
    const connId = `dc_${randomId(10)}`;

    const ws = new WebSocket(buildSignalingWsUrl(parsed.signalingUrl, myId, wsToken));
    const pc = new RTCPeerConnection({ iceServers: buildIceServers(turnConfig) });
    const dc = pc.createDataChannel("discordp2p", { ordered: true });
    dc.binaryType = "arraybuffer";

    let closed = false;
    let muxEnabled = false;
    let nextReqSeq = 1;
    let proxyStreamId = "";
    let proxyBaseUrl = "";
    let pendingCandidates: RTCIceCandidateInit[] = [];

    const lru = new Map<string, Uint8Array>();
    let lruBytes = 0;

    interface InlineRangeState {
        reqId: string;
        reqSeq: number;
        start: number;
        end: number;
        expected: number;
        collected: number;
        bufParts: Uint8Array[];
        batchParts: Uint8Array[];
        batchLen: number;
        postChain: Promise<void>;
        collectLru: boolean;
        aborted: boolean;
    }

    const rangesById = new Map<string, InlineRangeState>();
    const rangesBySeq = new Map<number, InlineRangeState>();
    let legacyReqId: string | null = null;

    const lruGet = (start: number, end: number): Uint8Array | null => {
        const key = `${start}-${end}`;
        const exact = lru.get(key);
        if (exact) {
            lru.delete(key);
            lru.set(key, exact);
            return exact;
        }
        for (const [k, buf] of lru.entries()) {
            const [cs, ce] = k.split("-").map(Number);
            if (start >= cs && end <= ce) {
                lru.delete(k);
                lru.set(k, buf);
                return buf.subarray(start - cs, end - cs + 1);
            }
        }
        return null;
    };

    const lruPut = (start: number, end: number, parts: Uint8Array[], totalLen: number) => {
        if (totalLen <= 0 || totalLen > 6 * 1024 * 1024) return;
        const merged = new Uint8Array(totalLen);
        let pos = 0;
        for (const p of parts) {
            merged.set(p, pos);
            pos += p.byteLength;
        }
        const key = `${start}-${end}`;
        const prev = lru.get(key);
        if (prev) {
            lruBytes -= prev.byteLength;
            lru.delete(key);
        }
        while (lruBytes + merged.byteLength > INLINE_LRU_MAX_BYTES && lru.size > 0) {
            const oldestKey = lru.keys().next().value;
            if (!oldestKey) break;
            const oldest = lru.get(oldestKey);
            if (oldest) lruBytes -= oldest.byteLength;
            lru.delete(oldestKey);
        }
        lru.set(key, merged);
        lruBytes += merged.byteLength;
    };

    const flushBatch = (state: InlineRangeState, isDone: boolean) => {
        if (state.aborted || !proxyBaseUrl || !proxyStreamId) return;
        if (!state.batchLen && !isDone) return;
        const parts = state.batchParts.splice(0);
        const total = state.batchLen;
        state.batchLen = 0;
        const merged = new Uint8Array(total);
        let pos = 0;
        for (const p of parts) {
            merged.set(p, pos);
            pos += p.byteLength;
        }
        state.postChain = state.postChain.then(async () => {
            if (closed || state.aborted) return;
            await fetch(`${proxyBaseUrl}/p2p-proxy-data/${proxyStreamId}/${state.reqId}`, {
                method: "POST",
                headers: isDone ? { "X-DP2P-Done": "1" } : undefined,
                body: merged
            }).catch(() => { /* ignore */ });
        });
    };

    const onChunk = (state: InlineRangeState, slice: Uint8Array) => {
        if (state.aborted || closed) return;
        const copy = slice.slice();
        if (state.collectLru) {
            state.bufParts.push(copy);
            state.collected += copy.byteLength;
        }
        state.batchParts.push(copy);
        state.batchLen += copy.byteLength;
        if (state.batchLen >= INLINE_POST_BATCH_BYTES) {
            flushBatch(state, false);
        }
    };

    const closeAll = () => {
        if (closed) return;
        closed = true;
        for (const s of rangesById.values()) s.aborted = true;
        rangesById.clear();
        rangesBySeq.clear();
        legacyReqId = null;
        if (proxyStreamId) {
            if (proxyBaseUrl) {
                fetch(`${proxyBaseUrl}/p2p-proxy-close/${proxyStreamId}`, { method: "POST" }).catch(() => { /* ignore */ });
            }
            onCloseProxy?.(proxyStreamId);
        }
        try { dc.close(); } catch { /* ignore */ }
        try { pc.close(); } catch { /* ignore */ }
        try { ws.close(); } catch { /* ignore */ }
    };

    const meta = await new Promise<{ filename: string; size: number; mimeType: string; }>((resolve, reject) => {
        let settled = false;
        const fail = (err: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            closeAll();
            reject(err);
        };
        const timer = setTimeout(() => fail(new Error("El emisor no respondió o cerró Discord.")), 15000);

        const sendSig = (obj: unknown) => {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
        };

        pc.onicecandidate = ev => {
            if (ev.candidate) {
                sendSig({ type: "CANDIDATE", dst: parsed.targetPeer, payload: { candidate: ev.candidate, connectionId: connId, type: "data" } });
            }
        };
        pc.oniceconnectionstatechange = () => {
            if (pc.iceConnectionState === "failed") fail(new Error("NAT o firewall bloqueó la conexión P2P."));
        };
        ws.onerror = () => fail(new Error("Error conectando a señalización WebRTC."));
        ws.onmessage = async ev => {
            try {
                const msg = JSON.parse(String(ev.data));
                if (msg.type === "OPEN") {
                    const offer = await pc.createOffer();
                    await pc.setLocalDescription(offer);
                    const offerSdp = pc.localDescription?.toJSON ? pc.localDescription.toJSON() : pc.localDescription;
                    sendSig({
                        type: "OFFER",
                        dst: parsed.targetPeer,
                        payload: { sdp: offerSdp, connectionId: connId, type: "data", label: "discordp2p", serialization: "binary", reliable: true, browser: "Chrome" }
                    });
                } else if (msg.type === "ANSWER" && msg.payload?.sdp) {
                    await pc.setRemoteDescription(new RTCSessionDescription(msg.payload.sdp));
                    if (pendingCandidates.length) {
                        for (const c of pendingCandidates.splice(0)) {
                            await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => { /* ignore */ });
                        }
                    }
                } else if (msg.type === "CANDIDATE" && msg.payload?.candidate) {
                    if (pc.remoteDescription) {
                        await pc.addIceCandidate(new RTCIceCandidate(msg.payload.candidate)).catch(() => { /* ignore */ });
                    } else if (pendingCandidates.length < 64) {
                        pendingCandidates.push(msg.payload.candidate);
                    }
                } else if (msg.type === "ERROR" || msg.type === "EXPIRE" || msg.type === "LEAVE") {
                    fail(new Error(msg.payload?.msg || "Emisor desconectado o Discord cerrado."));
                }
            } catch { /* ignore */ }
        };

        dc.onopen = () => {
            dc.send(JSON.stringify({ type: "AUTH", token: parsed.token, mux: true }));
        };
        dc.onclose = () => {
            if (!settled) fail(new Error("El emisor cerró la conexión P2P."));
            else closeAll();
        };
        dc.onmessage = ev => {
            if (typeof ev.data === "string") {
                try {
                    const msg = JSON.parse(ev.data);
                    if (msg.type === "ERROR") {
                        fail(new Error(msg.message || "Enlace no disponible."));
                    } else if (msg.type === "META") {
                        clearTimeout(timer);
                        muxEnabled = Boolean(msg.mux);
                        if (!settled) {
                            settled = true;
                            resolve({
                                filename: msg.filename || parsed.filename,
                                size: Number(msg.size) || parsed.size,
                                mimeType: guessVideoMime(msg.filename || parsed.filename, msg.mimeType)
                            });
                        }
                    } else if (msg.type === "RANGE_START") {
                        const s = rangesById.get(msg.reqId);
                        if (!s || s.aborted) return;
                        s.start = msg.start;
                        s.end = msg.end;
                        s.expected = msg.end - msg.start + 1;
                        s.collectLru = s.expected <= 6 * 1024 * 1024;
                    } else if (msg.type === "RANGE_END") {
                        const s = rangesById.get(msg.reqId);
                        if (!s) return;
                        if (!s.aborted) {
                            if (s.collectLru && s.collected === s.expected) {
                                lruPut(s.start, s.end, s.bufParts, s.collected);
                            }
                            flushBatch(s, true);
                        }
                        rangesById.delete(msg.reqId);
                        rangesBySeq.delete(s.reqSeq);
                        if (legacyReqId === msg.reqId) legacyReqId = null;
                    } else if (msg.type === "RANGE_ERROR") {
                        const s = rangesById.get(msg.reqId);
                        if (s) {
                            s.aborted = true;
                            rangesById.delete(msg.reqId);
                            rangesBySeq.delete(s.reqSeq);
                            if (proxyBaseUrl && proxyStreamId) {
                                fetch(`${proxyBaseUrl}/p2p-proxy-error/${proxyStreamId}/${s.reqId}`, { method: "POST" }).catch(() => { /* ignore */ });
                            }
                        }
                        if (legacyReqId === msg.reqId) legacyReqId = null;
                    }
                } catch { /* ignore */ }
                return;
            }

            const raw = ev.data as ArrayBuffer;
            if (muxEnabled && raw.byteLength >= 4) {
                const view = new DataView(raw);
                const reqSeq = view.getUint32(0, false);
                const state = rangesBySeq.get(reqSeq);
                if (state) onChunk(state, new Uint8Array(raw, 4));
            } else if (legacyReqId) {
                const state = rangesById.get(legacyReqId);
                if (state) onChunk(state, new Uint8Array(raw));
            }
        };
    });

    const proxy = await createProxy({
        filename: meta.filename,
        size: meta.size,
        mimeType: meta.mimeType
    });
    proxyStreamId = proxy.streamId;
    proxyBaseUrl = proxy.baseUrl;

    // Start long-poll bridge loop for loopback HTTP Range requests
    void (async () => {
        while (!closed) {
            try {
                const r = await fetch(`${proxyBaseUrl}/p2p-proxy-poll/${proxyStreamId}`);
                if (!r.ok) break;
                const payload = await r.json();
                if (payload?.closed || closed) break;
                if (Array.isArray(payload?.abortedIds)) {
                    for (const abortId of payload.abortedIds) {
                        const st = rangesById.get(abortId);
                        if (st) {
                            st.aborted = true;
                            rangesById.delete(abortId);
                            rangesBySeq.delete(st.reqSeq);
                            if (legacyReqId === abortId) legacyReqId = null;
                            if (dc.readyState === "open") {
                                dc.send(JSON.stringify({ type: "ABORT_RANGE", reqId: abortId }));
                            }
                        }
                    }
                }
                const next = payload?.req;
                if (next && dc.readyState === "open") {
                    const start = Number(next.start) || 0;
                    const end = Number(next.end) || start;
                    const cached = lruGet(start, end);
                    if (cached) {
                        const copy = cached.slice();
                        void fetch(`${proxyBaseUrl}/p2p-proxy-data/${proxyStreamId}/${next.reqId}`, {
                            method: "POST",
                            headers: { "X-DP2P-Done": "1" },
                            body: copy
                        }).catch(() => { /* ignore */ });
                        continue;
                    }
                    if (!muxEnabled && legacyReqId && legacyReqId !== next.reqId) {
                        const prev = rangesById.get(legacyReqId);
                        if (prev) prev.aborted = true;
                        rangesById.delete(legacyReqId);
                        dc.send(JSON.stringify({ type: "ABORT_RANGE", reqId: legacyReqId }));
                    }
                    const reqSeq = nextReqSeq++;
                    const state: InlineRangeState = {
                        reqId: next.reqId,
                        reqSeq,
                        start,
                        end,
                        expected: 0,
                        collected: 0,
                        bufParts: [],
                        batchParts: [],
                        batchLen: 0,
                        postChain: Promise.resolve(),
                        collectLru: false,
                        aborted: false
                    };
                    rangesById.set(next.reqId, state);
                    rangesBySeq.set(reqSeq, state);
                    if (!muxEnabled) legacyReqId = next.reqId;
                    dc.send(JSON.stringify({ type: "READ_RANGE", reqId: next.reqId, reqSeq, start, end }));
                }
            } catch {
                if (closed) break;
                await new Promise(res => setTimeout(res, 250));
            }
        }
    })();

    return {
        proxyUrl: proxy.url,
        session: {
            filename: meta.filename,
            size: meta.size,
            mimeType: meta.mimeType,
            close: closeAll
        }
    };
}

function randomId(len: number): string {
    const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const arr = crypto.getRandomValues(new Uint8Array(len));
    let out = "";
    for (let i = 0; i < len; i++) out += chars[arr[i] % chars.length];
    return out;
}
