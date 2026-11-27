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
    createdAtMs: number;
}

interface RoomActionPayload {
    action?: string;
    viewerId?: string;
    roomId?: string;
    time?: number;
    paused?: boolean;
    rate?: number;
    knownRevision?: number;
    allowAllControl?: boolean;
}

const viewersByToken = new Map<string, Map<string, ViewerEntry>>();
const roomsByToken = new Map<string, Map<string, WatchRoom>>();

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

        if (!hostPresent && firstMemberId) {
            room.hostViewerId = firstMemberId;
        }
    }

    if (viewers.size === 0) viewersByToken.delete(token);
    if (rooms.size === 0) roomsByToken.delete(token);
}

function serializeRoom(room: WatchRoom, viewers: Map<string, ViewerEntry>, viewerId: string, nowMs: number) {
    return {
        roomId: room.roomId,
        expectedTime: Number(computeRoomExpectedTime(room, nowMs).toFixed(3)),
        paused: room.paused,
        playbackRate: room.playbackRate,
        revision: room.revision,
        lastControllerId: room.lastControllerId,
        allowAllControl: room.allowAllControl,
        isHost: room.hostViewerId === viewerId,
        members: countRoomMembers(viewers, room.roomId)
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

    let viewer = viewers.get(viewerId);
    if (!viewer) {
        viewer = { viewerId, lastSeenMs: nowMs, roomId: null };
        viewers.set(viewerId, viewer);
    } else {
        viewer.lastSeenMs = nowMs;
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
            createdAtMs: nowMs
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
    } else if (action === "config") {
        const room = viewer.roomId ? rooms.get(viewer.roomId) : undefined;
        if (room && room.hostViewerId === viewerId && typeof body.allowAllControl === "boolean") {
            room.allowAllControl = body.allowAllControl;
            room.revision++;
        }
    } else if (action === "sync") {
        const room = viewer.roomId ? rooms.get(viewer.roomId) : undefined;
        if (room && (room.hostViewerId === viewerId || room.allowAllControl)) {
            if (typeof body.time === "number") room.baseTimeSec = sanitizeTime(body.time, room.baseTimeSec);
            if (typeof body.paused === "boolean") room.paused = body.paused;
            if (typeof body.rate === "number") room.playbackRate = sanitizeRate(body.rate, room.playbackRate);
            room.updatedAtMs = nowMs;
            room.lastExplicitSyncAtMs = nowMs;
            room.revision++;
            room.lastControllerId = viewerId;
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

    res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(buildSnapshot(token, viewerId, nowMs)));
}
