import * as crypto from "node:crypto";
import * as http from "node:http";

import type { ShareRecord } from "./types";

const VIEWER_TTL_MS = 12_000;
const MAX_VIEWERS_PER_SHARE = 250;
const MAX_ROOMS_PER_SHARE = 20;
const MAX_BODY_BYTES = 4096;
const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const VIEWER_ID_RE = /^[A-Za-z0-9_-]{8,48}$/;
const ROOM_ID_RE = /^[A-Z0-9]{4,12}$/;

interface ViewerEntry {
    viewerId: string;
    name?: string;
    lastSeenMs: number;
    roomId: string | null;
}

interface WatchRoom {
    roomId: string;
    shareToken: string;
    hostViewerId: string;
    paused: boolean;
    baseTimeSec: number;
    playbackRate: number;
    updatedAtMs: number;
    lastExplicitSyncAtMs: number;
    revision: number;
    lastControllerId: string;
    allowAllControl: boolean;
    privilegedViewers: Set<string>;
    createdAtMs: number;
    barrierId: number;
    barrierWaiting: boolean;
    barrierUntilMs: number;
    barrierResumePaused: boolean;
    barrierReady: Set<string>;
}

interface RoomActionPayload {
    action?: string;
    viewerId?: string;
    viewerName?: string;
    roomId?: string;
    time?: number;
    paused?: boolean;
    rate?: number;
    knownRevision?: number;
    allowAllControl?: boolean;
    targetViewerId?: string;
    allowControl?: boolean;
    barrierId?: number;
    toViewerId?: string;
    signal?: unknown;
}

const viewersByToken = new Map<string, Map<string, ViewerEntry>>();
const roomsByToken = new Map<string, Map<string, WatchRoom>>();
const sseClientsByToken = new Map<string, Set<{ viewerId: string; res: http.ServerResponse }>>();
const barrierTimersByRoom = new Map<string, NodeJS.Timeout>();

function notifyP2pSignalSse(token: string, fromViewerId: string, toViewerId: string, signal: unknown) {
    const clients = sseClientsByToken.get(token);
    if (!clients || clients.size === 0) return;
    const payload = JSON.stringify({ fromViewerId, toViewerId, signal });
    for (const c of Array.from(clients)) {
        if (c.res.writableEnded || c.res.destroyed) {
            clients.delete(c);
            continue;
        }
        if (c.viewerId === fromViewerId) continue;
        if (toViewerId && c.viewerId !== toViewerId) continue;
        try {
            c.res.write(`event: p2p_signal\ndata: ${payload}\n\n`);
        } catch {
            clients.delete(c);
        }
    }
}

function notifyRoomSse(token: string) {
    const clients = sseClientsByToken.get(token);
    if (!clients || clients.size === 0) return;
    const nowMs = Date.now();
    pruneShareState(token, nowMs);
    for (const c of Array.from(clients)) {
        if (c.res.writableEnded || c.res.destroyed) {
            clients.delete(c);
            continue;
        }
        try {
            const snap = buildSnapshot(token, c.viewerId, nowMs);
            c.res.write(`event: room\ndata: ${JSON.stringify(snap)}\n\n`);
        } catch {
            clients.delete(c);
        }
    }
}

function resolveBarrierIfReady(room: WatchRoom, members: number, nowMs: number): boolean {
    if (!room.barrierWaiting) return false;
    if (members <= 1 || room.barrierReady.size >= members || nowMs >= room.barrierUntilMs) {
        room.barrierWaiting = false;
        room.paused = room.barrierResumePaused;
        room.updatedAtMs = nowMs;
        room.lastExplicitSyncAtMs = nowMs;
        room.revision++;
        room.barrierReady.clear();
        const key = `${room.shareToken}:${room.roomId}`;
        const t = barrierTimersByRoom.get(key);
        if (t) {
            clearTimeout(t);
            barrierTimersByRoom.delete(key);
        }
        return true;
    }
    return false;
}

function generateRoomCode(existing: Map<string, WatchRoom>): string {
    for (let attempt = 0; attempt < 16; attempt++) {
        const bytes = crypto.randomBytes(6);
        let code = "";
        for (let i = 0; i < 6; i++) {
            code += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
        }
        if (!existing.has(code)) return code;
    }
    return crypto.randomBytes(4).toString("hex").toUpperCase();
}

function getViewerMap(token: string): Map<string, ViewerEntry> {
    let map = viewersByToken.get(token);
    if (!map) {
        map = new Map();
        viewersByToken.set(token, map);
    }
    return map;
}

function getRoomMap(token: string): Map<string, WatchRoom> {
    let map = roomsByToken.get(token);
    if (!map) {
        map = new Map();
        roomsByToken.set(token, map);
    }
    return map;
}

function sanitizeTime(val: unknown, fallback = 0): number {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) return fallback;
    return Math.min(n, 86_400 * 7);
}

function sanitizeRate(val: unknown, fallback = 1): number {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0.25 || n > 4) return fallback;
    return n;
}

function countRoomMembers(viewers: Map<string, ViewerEntry>, roomId: string): number {
    let count = 0;
    for (const v of viewers.values()) {
        if (v.roomId === roomId) count++;
    }
    return count;
}

export function computeRoomExpectedTime(room: WatchRoom, nowMs: number): number {
    if (room.paused) return Math.max(0, room.baseTimeSec);
    const elapsedSec = Math.max(0, (nowMs - room.updatedAtMs) / 1000);
    return Math.max(0, room.baseTimeSec + elapsedSec * room.playbackRate);
}

function pruneShareState(token: string, nowMs: number) {
    const viewers = viewersByToken.get(token);
    const rooms = roomsByToken.get(token);
    if (viewers) {
        for (const [id, entry] of viewers) {
            if (nowMs - entry.lastSeenMs > VIEWER_TTL_MS) {
                viewers.delete(id);
            }
        }
    }

    if (!rooms || !viewers) return;

    for (const [roomId, room] of rooms) {
        let members = 0;
        let firstMemberId: string | null = null;
        let hostPresent = false;

        for (const v of viewers.values()) {
            if (v.roomId === roomId) {
                members++;
                if (!firstMemberId) firstMemberId = v.viewerId;
                if (v.viewerId === room.hostViewerId) hostPresent = true;
            }
        }

        if (members === 0) {
            if (nowMs - room.updatedAtMs > VIEWER_TTL_MS) {
                rooms.delete(roomId);
            }
            continue;
        }

        for (const pid of Array.from(room.privilegedViewers)) {
            const pv = viewers.get(pid);
            if (!pv || pv.roomId !== roomId) room.privilegedViewers.delete(pid);
        }
        if (!hostPresent && firstMemberId) {
            room.hostViewerId = firstMemberId;
        }
        resolveBarrierIfReady(room, members, nowMs);
    }

    if (viewers.size === 0) viewersByToken.delete(token);
    if (rooms.size === 0) roomsByToken.delete(token);
}

function serializeRoom(room: WatchRoom, viewers: Map<string, ViewerEntry>, viewerId: string, nowMs: number) {
    const roomViewers: ViewerEntry[] = [];
    for (const v of viewers.values()) {
        if (v.roomId === room.roomId) roomViewers.push(v);
    }
    roomViewers.sort((a, b) => {
        const ah = a.viewerId === room.hostViewerId ? 1 : 0;
        const bh = b.viewerId === room.hostViewerId ? 1 : 0;
        if (bh !== ah) return bh - ah;
        return a.viewerId.localeCompare(b.viewerId);
    });
    const p2pPeers = roomViewers.map(v => v.viewerId);
    const privilegedViewerIds = Array.from(room.privilegedViewers)
        .filter(id => id !== room.hostViewerId && p2pPeers.includes(id))
        .sort();
    let guestIdx = 0;
    const viewerProfiles = roomViewers.map(v => {
        const isH = v.viewerId === room.hostViewerId;
        if (!isH) guestIdx++;
        const cleanName = (v.name || "").trim();
        return {
            viewerId: v.viewerId,
            name: cleanName || (isH ? "Anfitrión" : `Espectador ${guestIdx}`),
            isHost: isH,
            canControl: isH || room.allowAllControl || room.privilegedViewers.has(v.viewerId)
        };
    });
    return {
        roomId: room.roomId,
        expectedTime: Number(computeRoomExpectedTime(room, nowMs).toFixed(3)),
        paused: room.paused,
        playbackRate: room.playbackRate,
        revision: room.revision,
        lastControllerId: room.lastControllerId,
        allowAllControl: room.allowAllControl,
        isHost: room.hostViewerId === viewerId,
        members: p2pPeers.length,
        barrierWaiting: room.barrierWaiting,
        barrierId: room.barrierId,
        barrierUntilMs: room.barrierUntilMs,
        p2pPeers,
        privilegedViewerIds,
        viewerProfiles
    };
}

function buildSnapshot(token: string, viewerId: string, nowMs: number) {
    const viewers = viewersByToken.get(token) ?? new Map<string, ViewerEntry>();
    const rooms = roomsByToken.get(token) ?? new Map<string, WatchRoom>();
    const self = viewers.get(viewerId);
    const joinedRoom = self?.roomId ? rooms.get(self.roomId) ?? null : null;

    const availableRooms = Array.from(rooms.values())
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
        .map(r => serializeRoom(r, viewers, viewerId, nowMs));

    return {
        serverNowMs: nowMs,
        viewers: viewers.size,
        room: joinedRoom ? serializeRoom(joinedRoom, viewers, viewerId, nowMs) : null,
        availableRooms
    };
}

function detachViewerFromRoom(token: string, viewer: ViewerEntry, nowMs: number) {
    const prevRoomId = viewer.roomId;
    viewer.roomId = null;
    if (!prevRoomId) return;

    const rooms = roomsByToken.get(token);
    const viewers = viewersByToken.get(token);
    const room = rooms?.get(prevRoomId);
    if (!room || !rooms || !viewers) return;

    const remaining: string[] = [];
    for (const v of viewers.values()) {
        if (v.roomId === prevRoomId && v.viewerId !== viewer.viewerId) {
            remaining.push(v.viewerId);
        }
    }

    if (remaining.length === 0) {
        rooms.delete(prevRoomId);
        return;
    }

    room.privilegedViewers.delete(viewer.viewerId);
    if (room.hostViewerId === viewer.viewerId) {
        // Freeze projected baseTime before transferring host ownership
        room.baseTimeSec = computeRoomExpectedTime(room, nowMs);
        room.updatedAtMs = nowMs;
        room.hostViewerId = remaining[0];
    }
}

export function clearWatchRoomsForToken(token: string) {
    viewersByToken.delete(token);
    roomsByToken.delete(token);
}

export function getShareViewerCount(token: string): number {
    pruneShareState(token, Date.now());
    return viewersByToken.get(token)?.size ?? 0;
}

function readJsonBody(req: http.IncomingMessage): Promise<RoomActionPayload | null> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let total = 0;

        req.on("data", (chunk: Buffer) => {
            total += chunk.length;
            if (total > MAX_BODY_BYTES) {
                reject(new Error("Payload too large"));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            if (chunks.length === 0) {
                resolve({});
                return;
            }
            try {
                const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                resolve(parsed && typeof parsed === "object" ? parsed : null);
            } catch {
                resolve(null);
            }
        });
        req.on("error", reject);
    });
}

export async function handleRoomRoute(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parsedUrl: URL,
    getShareByToken: (token: string) => ShareRecord | undefined
) {
    const corsHeaders: Record<string, string> = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
    };

    if (req.method === "OPTIONS") {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
    }

    const eventsMatch = /^\/room\/([A-Za-z0-9_-]{12,64})\/events$/.exec(parsedUrl.pathname);
    if (eventsMatch && req.method === "GET") {
        const token = eventsMatch[1];
        const share = getShareByToken(token);
        if (!share || share.status !== "active") {
            res.writeHead(share?.status === "paused" ? 503 : 404, { ...corsHeaders, "Content-Type": "text/plain" });
            res.end("Share inactive");
            return;
        }
        const viewerId = parsedUrl.searchParams.get("viewerId") || "";
        res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "Access-Control-Allow-Origin": "*",
            "X-Accel-Buffering": "no"
        });
        const clients = sseClientsByToken.get(token) ?? new Set();
        sseClientsByToken.set(token, clients);
        const client = { viewerId, res };
        clients.add(client);

        const nowMs = Date.now();
        pruneShareState(token, nowMs);
        res.write(`event: room\ndata: ${JSON.stringify(buildSnapshot(token, viewerId, nowMs))}\n\n`);

        const keepAlive = setInterval(() => {
            if (!res.writableEnded && !res.destroyed) {
                try { res.write(": ping\n\n"); } catch {}
            }
        }, 15_000);

        req.on("close", () => {
            clearInterval(keepAlive);
            clients.delete(client);
            if (clients.size === 0) sseClientsByToken.delete(token);
        });
        return;
    }

    const match = /^\/room\/([A-Za-z0-9_-]{12,64})$/.exec(parsedUrl.pathname);
    if (!match) {
        res.writeHead(404, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Not found" }));
        return;
    }

    const token = match[1];
    const share = getShareByToken(token);
    if (!share || share.status !== "active") {
        res.writeHead(share?.status === "paused" ? 503 : 404, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Share inactive" }));
        return;
    }

    const nowMs = Date.now();
    pruneShareState(token, nowMs);

    if (req.method === "GET") {
        res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(buildSnapshot(token, "", nowMs)));
        return;
    }

    if (req.method !== "POST") {
        res.writeHead(405, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Method Not Allowed" }));
        return;
    }

    let body: RoomActionPayload | null = null;
    try {
        body = await readJsonBody(req);
    } catch {
        res.writeHead(413, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Payload too large" }));
        return;
    }

    if (!body || typeof body.viewerId !== "string" || !VIEWER_ID_RE.test(body.viewerId)) {
        res.writeHead(400, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Invalid viewerId" }));
        return;
    }

    const viewerId = body.viewerId;
    const action = typeof body.action === "string" ? body.action : "heartbeat";
    if (action === "p2p_signal") {
        const toViewerId = typeof body.toViewerId === "string" ? body.toViewerId : "";
        if (body.signal !== undefined) {
            notifyP2pSignalSse(token, viewerId, toViewerId, body.signal);
        }
        res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true }));
        return;
    }
    const viewers = getViewerMap(token);
    const rooms = getRoomMap(token);

    if (action === "leave_viewer") {
        const existing = viewers.get(viewerId);
        if (existing) {
            detachViewerFromRoom(token, existing, nowMs);
            viewers.delete(viewerId);
            if (viewers.size === 0) viewersByToken.delete(token);
            if (rooms.size === 0) roomsByToken.delete(token);
        }
        res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true }));
        return;
    }

    if (!viewers.has(viewerId) && viewers.size >= MAX_VIEWERS_PER_SHARE) {
        res.writeHead(429, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Room viewer limit reached" }));
        return;
    }

    const cleanName = typeof body.viewerName === "string" ? body.viewerName.trim().slice(0, 32) : "";
    let viewer = viewers.get(viewerId);
    if (!viewer) {
        viewer = { viewerId, name: cleanName || undefined, lastSeenMs: nowMs, roomId: null };
        viewers.set(viewerId, viewer);
    } else {
        viewer.lastSeenMs = nowMs;
        if (cleanName) viewer.name = cleanName;
    }

    const reqRoomId = typeof body.roomId === "string" ? body.roomId.trim().toUpperCase() : "";
    if (reqRoomId && !ROOM_ID_RE.test(reqRoomId)) {
        res.writeHead(400, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Invalid roomId" }));
        return;
    }

    if (action === "create") {
        if (rooms.size >= MAX_ROOMS_PER_SHARE) {
            res.writeHead(429, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ error: "Too many active sessions" }));
            return;
        }
        detachViewerFromRoom(token, viewer, nowMs);
        const roomId = generateRoomCode(rooms);
        const room: WatchRoom = {
            roomId,
            shareToken: token,
            hostViewerId: viewerId,
            paused: Boolean(body.paused),
            baseTimeSec: sanitizeTime(body.time, 0),
            playbackRate: sanitizeRate(body.rate, 1),
            updatedAtMs: nowMs,
            lastExplicitSyncAtMs: nowMs,
            revision: 1,
            lastControllerId: viewerId,
            allowAllControl: Boolean(body.allowAllControl),
            privilegedViewers: new Set(),
            createdAtMs: nowMs,
            barrierId: 0,
            barrierWaiting: false,
            barrierUntilMs: 0,
            barrierResumePaused: false,
            barrierReady: new Set()
        };
        rooms.set(roomId, room);
        viewer.roomId = roomId;
    } else if (action === "join") {
        let targetRoom: WatchRoom | undefined = reqRoomId ? rooms.get(reqRoomId) : undefined;
        if (!targetRoom && !reqRoomId && rooms.size > 0) {
            targetRoom = Array.from(rooms.values()).sort((a, b) => b.updatedAtMs - a.updatedAtMs)[0];
        }
        if (!targetRoom) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({
                error: "Sesión no encontrada o finalizada.",
                ...buildSnapshot(token, viewerId, nowMs)
            }));
            return;
        }
        if (viewer.roomId !== targetRoom.roomId) {
            detachViewerFromRoom(token, viewer, nowMs);
            viewer.roomId = targetRoom.roomId;
        }
    } else if (action === "leave") {
        detachViewerFromRoom(token, viewer, nowMs);
    } else if (action === "config" || action === "toggle_control") {
        const room = viewer.roomId ? rooms.get(viewer.roomId) : undefined;
        if (room && room.hostViewerId === viewerId) {
            room.allowAllControl = typeof body.allowAllControl === "boolean" ? body.allowAllControl : !room.allowAllControl;
            room.updatedAtMs = nowMs;
            room.revision++;
            room.lastControllerId = viewerId;
        }
    } else if (action === "set_viewer_control") {
        const room = viewer.roomId ? rooms.get(viewer.roomId) : undefined;
        const target = typeof body.targetViewerId === "string" ? body.targetViewerId.trim() : "";
        if (room && room.hostViewerId === viewerId && VIEWER_ID_RE.test(target) && target !== room.hostViewerId) {
            const grant = typeof body.allowControl === "boolean" ? body.allowControl : !room.privilegedViewers.has(target);
            if (grant) room.privilegedViewers.add(target);
            else room.privilegedViewers.delete(target);
            room.updatedAtMs = nowMs;
            room.revision++;
            room.lastControllerId = viewerId;
        }
    } else if (action === "sync") {
        const room = viewer.roomId ? rooms.get(viewer.roomId) : undefined;
        if (room && (room.hostViewerId === viewerId || room.allowAllControl || room.privilegedViewers.has(viewerId))) {
            const prevExpected = computeRoomExpectedTime(room, nowMs);
            let isSeek = false;
            if (typeof body.time === "number") {
                const cleanT = sanitizeTime(body.time, room.baseTimeSec);
                if (Math.abs(cleanT - prevExpected) > 0.8) isSeek = true;
                room.baseTimeSec = cleanT;
            }
            const targetPaused = typeof body.paused === "boolean" ? body.paused : room.paused;
            if (typeof body.rate === "number") room.playbackRate = sanitizeRate(body.rate, room.playbackRate);
            const members = countRoomMembers(viewers, room.roomId);
            if (isSeek && members > 1 && !targetPaused) {
                room.barrierId++;
                room.barrierWaiting = true;
                room.barrierUntilMs = nowMs + 2500;
                room.barrierResumePaused = false;
                room.barrierReady.clear();
                room.barrierReady.add(viewerId);
                room.paused = true;
                const key = `${token}:${room.roomId}`;
                const oldT = barrierTimersByRoom.get(key);
                if (oldT) clearTimeout(oldT);
                barrierTimersByRoom.set(key, setTimeout(() => {
                    barrierTimersByRoom.delete(key);
                    const nowTick = Date.now();
                    if (resolveBarrierIfReady(room, countRoomMembers(viewers, room.roomId), nowTick)) {
                        notifyRoomSse(token);
                    }
                }, 2550));
            } else {
                room.barrierWaiting = false;
                room.barrierReady.clear();
                room.paused = targetPaused;
            }
            room.updatedAtMs = nowMs;
            room.lastExplicitSyncAtMs = nowMs;
            room.revision++;
            room.lastControllerId = viewerId;
        }
    } else if (action === "ready") {
        const room = viewer.roomId ? rooms.get(viewer.roomId) : undefined;
        if (room && room.barrierWaiting && body.barrierId === room.barrierId) {
            room.barrierReady.add(viewerId);
            resolveBarrierIfReady(room, countRoomMembers(viewers, room.roomId), nowMs);
        }
    } else if (action === "heartbeat") {
        const room = viewer.roomId ? rooms.get(viewer.roomId) : undefined;
        const hostHasLatestRev = typeof body.knownRevision === "number" && body.knownRevision === room?.revision;
        // Host periodic drift sync only when no newer sync from another participant is pending
        if (
            room &&
            room.hostViewerId === viewerId &&
            typeof body.time === "number" &&
            hostHasLatestRev &&
            nowMs - room.lastExplicitSyncAtMs > 1000
        ) {
            room.baseTimeSec = sanitizeTime(body.time, room.baseTimeSec);
            if (typeof body.paused === "boolean") room.paused = body.paused;
            if (typeof body.rate === "number") room.playbackRate = sanitizeRate(body.rate, room.playbackRate);
            room.updatedAtMs = nowMs;
        }
    }

    if (action !== "heartbeat") {
        notifyRoomSse(token);
    }
    res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(buildSnapshot(token, viewerId, nowMs)));
}
