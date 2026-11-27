import * as crypto from "node:crypto";
import * as net from "node:net";
import * as path from "node:path";

import { getActiveRpcState } from "../plugin/nativeRpcBridge";
import type { BrowserRpcState } from "../plugin/types";

const DEFAULT_CLIENT_ID = "1512598323725602878";
const DEFAULT_REPO_URL = "https://github.com/MVP-Savyn/DiscordP2P";

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_PING = 3;
const OP_PONG = 4;

let socket: net.Socket | null = null;
let connected = false;
let handshakeDone = false;
let connecting = false;
let pollTimer: NodeJS.Timeout | null = null;
let lastSignature = "";
let lastSentStartSec: number | null = null;
let activitySet = false;
let lastActivityTitle: string | null = null;
let readBuffer = Buffer.alloc(0);

function getIpcPath(index: number): string {
    if (process.platform === "win32") {
        return `\\\\?\\pipe\\discord-ipc-${index}`;
    }
    const base = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || process.env.TEMP || "/tmp";
    return path.join(base, `discord-ipc-${index}`);
}

function sendPacket(op: number, payload: unknown): boolean {
    if (!socket || socket.destroyed) return false;
    try {
        const body = Buffer.from(JSON.stringify(payload), "utf8");
        const header = Buffer.alloc(8);
        header.writeInt32LE(op, 0);
        header.writeInt32LE(body.length, 4);
        socket.write(Buffer.concat([header, body]));
        return true;
    } catch {
        return false;
    }
}

function cleanupSocket() {
    connected = false;
    handshakeDone = false;
    activitySet = false;
    lastSignature = "";
    lastSentStartSec = null;
    readBuffer = Buffer.alloc(0);
    if (socket) {
        try { socket.destroy(); } catch { /* ignore */ }
        socket = null;
    }
}

function connectNextPipe(index = 0): Promise<boolean> {
    if (index > 9) return Promise.resolve(false);
    return new Promise(resolve => {
        const sock = net.createConnection(getIpcPath(index));
        let settled = false;

        const fail = () => {
            if (settled) return;
            settled = true;
            try { sock.destroy(); } catch { /* ignore */ }
            void connectNextPipe(index + 1).then(resolve);
        };

        sock.setTimeout(1200);
        sock.once("timeout", fail);
        sock.once("error", fail);

        sock.once("connect", () => {
            if (settled) return;
            settled = true;
            sock.setTimeout(0);
            socket = sock;
            connected = true;
            handshakeDone = false;
            readBuffer = Buffer.alloc(0);

            sock.on("data", chunk => {
                readBuffer = Buffer.concat([readBuffer, chunk]);
                while (readBuffer.length >= 8) {
                    const op = readBuffer.readInt32LE(0);
                    const len = readBuffer.readInt32LE(4);
                    if (len < 0 || len > 1024 * 1024) {
                        cleanupSocket();
                        return;
                    }
                    if (readBuffer.length < 8 + len) break;
                    const bodyStr = readBuffer.subarray(8, 8 + len).toString("utf8");
                    readBuffer = readBuffer.subarray(8 + len);

                    if (op === OP_PING) {
                        sendPacket(OP_PONG, bodyStr ? JSON.parse(bodyStr) : {});
                    } else if (op === OP_FRAME) {
                        try {
                            const msg = JSON.parse(bodyStr);
                            if (msg?.cmd === "DISPATCH" && msg?.evt === "READY") {
                                handshakeDone = true;
                                lastSignature = "";
                                void syncOnce();
                            }
                        } catch { /* ignore */ }
                    }
                }
            });

            sock.on("close", cleanupSocket);
            sock.on("error", cleanupSocket);

            sendPacket(OP_HANDSHAKE, { v: 1, client_id: DEFAULT_CLIENT_ID });
            resolve(true);
        });
    });
}

async function ensureConnected(): Promise<boolean> {
    if (connected && socket && !socket.destroyed) return handshakeDone;
    if (connecting) return false;
    connecting = true;
    try {
        await connectNextPipe(0);
    } finally {
        connecting = false;
    }
    return handshakeDone;
}

function buildStateLine(rpc: BrowserRpcState): string {
    const parts: string[] = [];
    if (rpc.paused) parts.push("⏸ Pausado");
    if (rpc.epInfo) parts.push(rpc.epInfo);
    if (rpc.partyActive) {
        parts.push(`Watch Together! • ${Math.max(1, rpc.viewers)} viendo`);
    } else if (!rpc.paused && !rpc.epInfo) {
        parts.push("Reproduciendo");
    }
    return parts.join(" • ").slice(0, 128);
}

function clearActivity() {
    if (!activitySet) return;
    activitySet = false;
    lastSignature = "";
    lastSentStartSec = null;
    lastActivityTitle = null;
    if (connected && handshakeDone) {
        sendPacket(OP_FRAME, {
            cmd: "SET_ACTIVITY",
            args: { pid: process.pid, activity: null },
            nonce: crypto.randomUUID()
        });
    }
}

async function syncOnce() {
    const rpc = getActiveRpcState();
    if (!rpc) {
        clearActivity();
        return;
    }

    const ready = await ensureConnected();
    if (!ready) return;

    const nowMs = Date.now();
    const elapsedSec = rpc.paused
        ? rpc.currentTime
        : rpc.currentTime + Math.max(0, (nowMs - rpc.updatedAtMs) / 1000);
    const startSec = !rpc.paused && rpc.duration > 0
        ? Math.floor((nowMs - elapsedSec * 1000) / 1000)
        : null;
    const endSec = startSec !== null
        ? Math.floor(startSec + rpc.duration)
        : null;

    const stateLine = buildStateLine(rpc);
    const sig = JSON.stringify([rpc.title, stateLine, rpc.posterUrl, rpc.tmdbUrl, rpc.paused, rpc.partyActive, rpc.viewers]);
    const drifted = startSec !== null && (lastSentStartSec === null || Math.abs(startSec - lastSentStartSec) > 4);

    if (activitySet && sig === lastSignature && !drifted) return;

    const buttons: Array<{ label: string; url: string; }> = [];
    if (rpc.tmdbUrl) {
        buttons.push({ label: "Ver información", url: rpc.tmdbUrl });
    }
    buttons.push({ label: "DiscordP2P", url: DEFAULT_REPO_URL });

    const activity: Record<string, any> = {
        type: 3, // WATCHING
        details: rpc.title.slice(0, 128),
        state: stateLine,
        assets: {
            large_image: rpc.posterUrl || "mpv-icon",
            large_text: rpc.title.slice(0, 128)
        },
        buttons,
        instance: true
    };

    if (startSec !== null && endSec !== null && endSec > startSec) {
        activity.timestamps = { start: startSec, end: endSec };
    }

    const sent = sendPacket(OP_FRAME, {
        cmd: "SET_ACTIVITY",
        args: { pid: process.pid, activity },
        nonce: crypto.randomUUID()
    });

    if (sent) {
        activitySet = true;
        lastSignature = sig;
        lastSentStartSec = startSec;
        lastActivityTitle = rpc.title;
    }
}

export function startDiscordIpcLoop() {
    if (pollTimer) return;
    void ensureConnected();
    pollTimer = setInterval(() => {
        void syncOnce();
    }, 2500);
}

export function stopDiscordIpcLoop() {
    if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
    clearActivity();
    cleanupSocket();
}

export function getDiscordIpcStatus(): { connected: boolean; activityTitle: string | null; } {
    return {
        connected: connected && handshakeDone,
        activityTitle: activitySet ? lastActivityTitle : null
    };
}
