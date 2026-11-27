import * as http from "node:http";

import type { BrowserRpcState } from "./types";

export const RPC_BRIDGE_PORT = 6489;
const MAX_BODY_BYTES = 4096;
const RPC_TTL_MS = 22_000;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{8,48}$/;

let rpcServer: http.Server | null = null;
let rpcListeningPort: number | null = null;
let currentRpcState: BrowserRpcState | null = null;
let currentRpcSource: "loopback" | "same-origin" | null = null;
let cachedHostPublicIp: Promise<string | null> | null = null;

function sanitizePosterUrl(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed.startsWith("https://image.tmdb.org/")) return null;
    return trimmed.slice(0, 300);
}

function sanitizeTmdbUrl(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed.startsWith("https://www.themoviedb.org/")) return null;
    return trimmed.slice(0, 220);
}

function readBodyText(req: http.IncomingMessage): Promise<string> {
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
        req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        req.on("error", reject);
    });
}

export async function getHostPublicIp(): Promise<string | null> {
    if (cachedHostPublicIp) return cachedHostPublicIp;
    cachedHostPublicIp = (async () => {
        try {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 3500);
            const resp = await fetch("https://1.1.1.1/cdn-cgi/trace", { signal: ctrl.signal });
            clearTimeout(timer);
            if (!resp.ok) return null;
            const text = await resp.text();
            const match = /^ip=(.+)$/m.exec(text);
            return match ? match[1].trim() : null;
        } catch {
            return null;
        }
    })();
    const ip = await cachedHostPublicIp;
    if (!ip) cachedHostPublicIp = null;
    return ip;
}

export async function isHttpRequestFromHostMachine(req: http.IncomingMessage): Promise<boolean> {
    const cfIp = String(req.headers["cf-connecting-ip"] || "").trim();
    const xff = String(req.headers["x-forwarded-for"] || "").split(",")[0]?.trim() || "";
    const clientPublicIp = cfIp || xff;

    if (!clientPublicIp) {
        const remote = req.socket.remoteAddress || "";
        return remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
    }

    const hostIp = await getHostPublicIp();
    return Boolean(hostIp && hostIp === clientPublicIp);
}

export function ingestRpcPayload(
    body: Record<string, any> | null,
    source: "loopback" | "same-origin"
): { ok: boolean; error?: string; } {
    if (!body || typeof body.sessionId !== "string" || !SESSION_ID_RE.test(body.sessionId)) {
        return { ok: false, error: "Invalid sessionId" };
    }

    // Never let same-origin fallback clobber a live direct loopback bridge session
    if (
        source === "same-origin" &&
        currentRpcSource === "loopback" &&
        currentRpcState &&
        Date.now() - currentRpcState.updatedAtMs < RPC_TTL_MS
    ) {
        return { ok: true };
    }

    const action = typeof body.action === "string" ? body.action : "update";
    if (action === "clear") {
        if (currentRpcState?.sessionId === body.sessionId) {
            currentRpcState = null;
            currentRpcSource = null;
        }
        return { ok: true };
    }

    const title = typeof body.title === "string" ? body.title.trim().slice(0, 128) : "";
    if (!title) {
        return { ok: false, error: "Missing title" };
    }

    const epInfo = typeof body.epInfo === "string" && body.epInfo.trim()
        ? body.epInfo.trim().slice(0, 96)
        : null;
    const currentTime = Number.isFinite(Number(body.currentTime)) ? Math.max(0, Number(body.currentTime)) : 0;
    const duration = Number.isFinite(Number(body.duration)) ? Math.max(0, Number(body.duration)) : 0;
    const viewers = Number.isFinite(Number(body.viewers)) ? Math.max(1, Math.min(999, Math.floor(Number(body.viewers)))) : 1;
    const partyMembers = Number.isFinite(Number(body.partyMembers)) ? Math.max(0, Math.min(999, Math.floor(Number(body.partyMembers)))) : 0;

    currentRpcState = {
        sessionId: body.sessionId,
        title,
        epInfo,
        posterUrl: sanitizePosterUrl(body.posterUrl),
        tmdbUrl: sanitizeTmdbUrl(body.tmdbUrl),
        currentTime,
        duration,
        paused: Boolean(body.paused),
        partyActive: Boolean(body.partyActive),
        partyMembers,
        viewers,
        updatedAtMs: Date.now()
    };
    currentRpcSource = source;
    return { ok: true };
}

export async function handleSameOriginRpcRoute(req: http.IncomingMessage, res: http.ServerResponse) {
    const headers: Record<string, string> = {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
    };

    if (req.method !== "POST") {
        res.writeHead(405, headers);
        res.end(JSON.stringify({ error: "Method Not Allowed" }));
        return;
    }

    const fromHost = await isHttpRequestFromHostMachine(req);
    if (!fromHost) {
        // Silently ignore remote viewers so their browser never overwrites the host's Discord profile
        res.writeHead(200, headers);
        res.end(JSON.stringify({ ok: true, accepted: false }));
        return;
    }

    let body: Record<string, any> | null = null;
    try {
        const text = await readBodyText(req);
        body = text ? JSON.parse(text) : null;
    } catch {
        res.writeHead(400, headers);
        res.end(JSON.stringify({ error: "Invalid JSON" }));
        return;
    }

    const result = ingestRpcPayload(body, "same-origin");
    res.writeHead(result.ok ? 200 : 400, headers);
    res.end(JSON.stringify(result.ok ? { ok: true, accepted: true } : { error: result.error }));
}

export async function ensureRpcBridgeServer(port = RPC_BRIDGE_PORT): Promise<number | null> {
    if (rpcServer && rpcListeningPort) return rpcListeningPort;

    // Warm up host public IP lookup in background for same-origin Cloudflare fallback
    void getHostPublicIp();

    const srv = http.createServer(async (req, res) => {
        const origin = typeof req.headers.origin === "string" && req.headers.origin ? req.headers.origin : "*";
        const corsHeaders: Record<string, string> = {
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
            "Access-Control-Allow-Private-Network": "true",
            "Vary": "Origin",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff"
        };

        if (req.method === "OPTIONS") {
            res.writeHead(204, corsHeaders);
            res.end();
            return;
        }

        const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
        if (parsedUrl.pathname !== "/rpc") {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Not found" }));
            return;
        }

        if (req.method === "GET") {
            const active = getActiveRpcState();
            res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, active: Boolean(active), source: currentRpcSource, state: active }));
            return;
        }

        if (req.method !== "POST") {
            res.writeHead(405, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Method Not Allowed" }));
            return;
        }

        let body: Record<string, any> | null = null;
        try {
            const text = await readBodyText(req);
            body = text ? JSON.parse(text) : null;
        } catch {
            res.writeHead(400, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Invalid JSON" }));
            return;
        }

        const result = ingestRpcPayload(body, "loopback");
        res.writeHead(result.ok ? 200 : 400, { ...corsHeaders, "Content-Type": "application/json" });
        res.end(JSON.stringify(result.ok ? { ok: true } : { error: result.error }));
    });

    const boundPort = await new Promise<number | null>(resolve => {
        srv.once("error", () => {
            try { srv.close(); } catch { /* ignore */ }
            resolve(null);
        });
        srv.listen(port, "127.0.0.1", () => {
            const addr = srv.address();
            const actual = addr && typeof addr !== "string" ? addr.port : port;
            rpcServer = srv;
            rpcListeningPort = actual;
            resolve(actual);
        });
    });

    return boundPort;
}

export function getActiveRpcState(): BrowserRpcState | null {
    if (!currentRpcState) return null;
    if (Date.now() - currentRpcState.updatedAtMs > RPC_TTL_MS) {
        currentRpcState = null;
        currentRpcSource = null;
        return null;
    }
    return currentRpcState;
}

export function closeRpcBridgeServer() {
    currentRpcState = null;
    currentRpcSource = null;
    if (rpcServer) {
        try { rpcServer.close(); } catch { /* ignore */ }
        rpcServer = null;
        rpcListeningPort = null;
    }
}
