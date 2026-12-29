import type { ShareRecord } from "./types";

const CHUNK_SIZE = 64 * 1024; // 64 KB
const MAX_BUFFERED_AMOUNT = 2 * 1024 * 1024;
const LOW_BUFFERED_THRESHOLD = 512 * 1024;
const DEFAULT_SIGNALING_URL = "wss://0.peerjs.com/peerjs";
const ICE_SERVERS: RTCIceServer[] = [
    { urls: "stun:stun.cloudflare.com:3478" },
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" }
];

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
    private sources = new Map<string, WebRTCShareSource>();
    private activePeers = new Map<string, RTCPeerConnection>();
    private pendingCandidates = new Map<string, RTCIceCandidateInit[]>();
    private onStats: StatsCallback;
    private connected = false;
    private connectPromise: Promise<string> | null = null;

    constructor(signalingUrl: string | undefined, onStats: StatsCallback) {
        this.signalingUrl = (signalingUrl || DEFAULT_SIGNALING_URL).trim();
        this.onStats = onStats;
        this.peerId = `dp2p_${randomId(14)}`;
        this.wsToken = randomId(12);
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

    buildShareUrl(receiverBaseUrl: string, share: ShareRecord): string {
        const base = receiverBaseUrl.trim().replace(/\/+$/, "");
        const params = new URLSearchParams({
            peer: this.peerId,
            key: share.token,
            name: share.filename,
            size: String(share.size)
        });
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
            const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
            this.activePeers.set(key, pc);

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
                if (["failed", "closed", "disconnected"].includes(pc.connectionState)) {
                    this.activePeers.delete(key);
                    this.pendingCandidates.delete(key);
                    try { pc.close(); } catch { /* ignore */ }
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
        let currentRangeId: string | null = null;

        const cleanup = () => {
            cancelled = true;
            currentRangeId = null;
            if (activeCounted && authedSource) {
                activeCounted = false;
                const s = authedSource.share;
                s.activeDownloaders = Math.max(0, s.activeDownloaders - 1);
                this.onStats(s.id, { activeDownloaders: s.activeDownloaders });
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
                    dc.send(JSON.stringify({
                        type: "META",
                        filename: source.share.filename,
                        size: source.share.size,
                        mimeType: source.share.mimeType
                    }));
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
                        this.onStats(s.id, {
                            activeDownloaders: s.activeDownloaders,
                            downloadsCount: s.downloadsCount
                        });
                    }
                    await this.streamFileOverChannel(authedSource, dc, Number(req.offset) || 0, () => cancelled);
                } else if (req.type === "READ_RANGE" && authedSource) {
                    const s = authedSource.share;
                    if (s.status !== "active") {
                        dc.send(JSON.stringify({ type: "RANGE_ERROR", reqId: req.reqId, message: "Envío pausado o revocado." }));
                        return;
                    }
                    if (s.folderPath || s.filePaths?.length || s.webFolderEntries?.length) {
                        dc.send(JSON.stringify({ type: "RANGE_ERROR", reqId: req.reqId, message: "Los archivos .zip virtuales se descargan en flujo secuencial." }));
                        return;
                    }
                    if (!activeCounted) {
                        activeCounted = true;
                        s.activeDownloaders++;
                        s.downloadsCount++;
                        this.onStats(s.id, {
                            activeDownloaders: s.activeDownloaders,
                            downloadsCount: s.downloadsCount
                        });
                    }
                    const reqId = String(req.reqId || "");
                    currentRangeId = reqId;
                    const start = Math.max(0, Math.min(s.size - 1, Number(req.start) || 0));
                    const reqEnd = Number.isFinite(Number(req.end)) ? Number(req.end) : s.size - 1;
                    // Cap each range response at 2 MB so scrubbing stays instant and RAM stays tiny
                    const end = Math.max(start, Math.min(s.size - 1, reqEnd, start + 2 * 1024 * 1024 - 1));
                    dc.send(JSON.stringify({ type: "RANGE_START", reqId, start, end, total: s.size }));
                    await this.streamRangeOverChannel(authedSource, dc, start, end, () => cancelled || currentRangeId !== reqId);
                    if (!cancelled && currentRangeId === reqId && dc.readyState === "open") {
                        dc.send(JSON.stringify({ type: "RANGE_END", reqId }));
                    }
                } else if (req.type === "ABORT_RANGE") {
                    if (currentRangeId === String(req.reqId || "")) {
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

    private async streamRangeOverChannel(
        source: WebRTCShareSource,
        dc: RTCDataChannel,
        start: number,
        endInclusive: number,
        isCancelled: () => boolean
    ) {
        const { share, file, localServerPort } = source;
        let offset = start;
        while (offset <= endInclusive && !isCancelled() && dc.readyState === "open") {
            if (dc.bufferedAmount > MAX_BUFFERED_AMOUNT) {
                await new Promise<void>(resolve => {
                    const onLow = () => {
                        dc.removeEventListener("bufferedamountlow", onLow);
                        resolve();
                    };
                    dc.addEventListener("bufferedamountlow", onLow);
                    setTimeout(() => {
                        dc.removeEventListener("bufferedamountlow", onLow);
                        resolve();
                    }, 250);
                });
                continue;
            }
            const end = Math.min(offset + CHUNK_SIZE - 1, endInclusive);
            let buf: ArrayBuffer;
            if (file) {
                buf = await file.slice(offset, end + 1).arrayBuffer();
            } else if (localServerPort) {
                const resp = await fetch(`http://127.0.0.1:${localServerPort}/dl/${share.token}/${encodeURIComponent(share.filename)}`, {
                    headers: { Range: `bytes=${offset}-${end}` }
                });
                if (!resp.ok) throw new Error(`HTTP ${resp.status} leyendo disco local`);
                buf = await resp.arrayBuffer();
            } else {
                throw new Error("Sin fuente de lectura disponible.");
            }
            if (isCancelled() || dc.readyState !== "open") break;
            dc.send(buf);
            offset += buf.byteLength;
            share.bytesServed += buf.byteLength;
            this.onStats(share.id, { bytesServed: share.bytesServed });
        }
    }

    private async streamFileOverChannel(
        source: WebRTCShareSource,
        dc: RTCDataChannel,
        startOffset: number,
        isCancelled: () => boolean
    ) {
        const { share, file, localServerPort } = source;
        const isVirtualZip = Boolean(share.folderPath || share.filePaths?.length || share.webFolderEntries?.length);

        if (isVirtualZip && localServerPort) {
            const abortCtrl = new AbortController();
            const resp = await fetch(`http://127.0.0.1:${localServerPort}/dl/${share.token}/${encodeURIComponent(share.filename)}`, {
                signal: abortCtrl.signal
            });
            if (!resp.ok || !resp.body) {
                throw new Error(`HTTP ${resp.status} leyendo ZIP virtual`);
            }
            const reader = resp.body.getReader();
            let toSkip = Math.max(0, startOffset);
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
                            await new Promise<void>(resolve => {
                                const onLow = () => {
                                    dc.removeEventListener("bufferedamountlow", onLow);
                                    resolve();
                                };
                                dc.addEventListener("bufferedamountlow", onLow);
                                setTimeout(() => {
                                    dc.removeEventListener("bufferedamountlow", onLow);
                                    resolve();
                                }, 300);
                            });
                            continue;
                        }
                        const end = Math.min(pos + CHUNK_SIZE, slice.byteLength);
                        const chunk = slice.subarray(pos, end);
                        dc.send(chunk);
                        pos = end;
                        share.bytesServed += chunk.byteLength;
                        this.onStats(share.id, { bytesServed: share.bytesServed });
                    }
                }
            } finally {
                if (isCancelled() || dc.readyState !== "open") {
                    abortCtrl.abort();
                }
                await reader.cancel().catch(() => { /* ignore */ });
            }
            if (!isCancelled() && dc.readyState === "open") {
                dc.send(JSON.stringify({ type: "EOF" }));
            }
            return;
        }

        let offset = startOffset;

        while (offset < share.size && !isCancelled() && dc.readyState === "open") {
            if (dc.bufferedAmount > MAX_BUFFERED_AMOUNT) {
                await new Promise<void>(resolve => {
                    const onLow = () => {
                        dc.removeEventListener("bufferedamountlow", onLow);
                        resolve();
                    };
                    dc.addEventListener("bufferedamountlow", onLow);
                    setTimeout(() => {
                        dc.removeEventListener("bufferedamountlow", onLow);
                        resolve();
                    }, 300);
                });
                continue;
            }

            const end = Math.min(offset + CHUNK_SIZE, share.size);
            let buf: ArrayBuffer;
            if (file) {
                buf = await file.slice(offset, end).arrayBuffer();
            } else if (localServerPort) {
                const resp = await fetch(`http://127.0.0.1:${localServerPort}/dl/${share.token}/${encodeURIComponent(share.filename)}`, {
                    headers: { Range: `bytes=${offset}-${end - 1}` }
                });
                if (!resp.ok) throw new Error(`HTTP ${resp.status} leyendo disco local`);
                buf = await resp.arrayBuffer();
            } else {
                throw new Error("Sin fuente de lectura disponible.");
            }

            if (isCancelled() || dc.readyState !== "open") break;
            dc.send(buf);
            offset += buf.byteLength;
            share.bytesServed += buf.byteLength;
            this.onStats(share.id, { bytesServed: share.bytesServed });
        }

        if (!isCancelled() && dc.readyState === "open") {
            dc.send(JSON.stringify({ type: "EOF" }));
        }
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
    onProgress?: (percent: number) => void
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
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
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

function randomId(len: number): string {
    const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const arr = crypto.getRandomValues(new Uint8Array(len));
    let out = "";
    for (let i = 0; i < len; i++) out += chars[arr[i] % chars.length];
    return out;
}
