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
    private peerId: string;
    private wsToken: string;
    private signalingUrl: string;
    private sources = new Map<string, WebRTCShareSource>();
    private activePeers = new Map<string, RTCPeerConnection>();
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
        const sep = /\/p2p$/i.test(base) ? "" : "/";
        return `${base}${sep}#${params.toString()}`;
    }

    async ensureConnected(): Promise<string> {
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
                    this.stopHeartbeat();
                    if (!wasConnected) {
                        settleErr(new Error("El servidor de señalización WebRTC cerró la conexión."));
                    }
                };
            } catch (err) {
                this.connectPromise = null;
                settleErr(err);
            }
        });

        return this.connectPromise;
    }

    disconnect() {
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
                    try { pc.close(); } catch { /* ignore */ }
                }
            };

            pc.ondatachannel = ev => {
                this.attachDataChannel(ev.channel, pc, key);
            };

            await pc.setRemoteDescription(new RTCSessionDescription(msg.payload.sdp));
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);

            this.sendSignal({
                type: "ANSWER",
                dst: remoteId,
                payload: {
                    sdp: pc.localDescription,
                    connectionId: connId,
                    type: "data",
                    browser: "Chrome"
                }
            });
        } else if (msg.type === "CANDIDATE") {
            const pc = this.activePeers.get(key);
            if (pc && msg.payload?.candidate) {
                try {
                    await pc.addIceCandidate(new RTCIceCandidate(msg.payload.candidate));
                } catch {
                    // ignore stale candidate
                }
            }
        }
    }

    private attachDataChannel(dc: RTCDataChannel, pc: RTCPeerConnection, peerKey: string) {
        dc.binaryType = "arraybuffer";
        dc.bufferedAmountLowThreshold = LOW_BUFFERED_THRESHOLD;

        let authedSource: WebRTCShareSource | null = null;
        let cancelled = false;
        let activeCounted = false;

        const cleanup = () => {
            cancelled = true;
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
                }
            } catch (err: any) {
                try {
                    dc.send(JSON.stringify({ type: "ERROR", message: err?.message || "Error leyendo archivo." }));
                } catch { /* ignore */ }
            }
        };
    }

    private async streamFileOverChannel(
        source: WebRTCShareSource,
        dc: RTCDataChannel,
        startOffset: number,
        isCancelled: () => boolean
    ) {
        const { share, file, localServerPort } = source;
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

        ws.onerror = () => fail(new Error("No se pudo conectar al servidor de señalización WebRTC."));

        ws.onmessage = async ev => {
            try {
                const msg = JSON.parse(String(ev.data));
                if (msg.type === "OPEN") {
                    const offer = await pc.createOffer();
                    await pc.setLocalDescription(offer);
                    sendSig({
                        type: "OFFER",
                        dst: targetPeer,
                        payload: {
                            sdp: pc.localDescription,
                            connectionId: connId,
                            type: "data",
                            serialization: "binary",
                            reliable: true
                        }
                    });
                } else if (msg.type === "ANSWER" && msg.payload?.sdp) {
                    await pc.setRemoteDescription(new RTCSessionDescription(msg.payload.sdp));
                } else if (msg.type === "CANDIDATE" && msg.payload?.candidate) {
                    await pc.addIceCandidate(new RTCIceCandidate(msg.payload.candidate)).catch(() => { /* ignore */ });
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
