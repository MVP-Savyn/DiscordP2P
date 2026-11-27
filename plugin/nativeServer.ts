import { app } from "electron";
import { ChildProcess, execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as path from "node:path";

import { P2P_RECEIVER_HTML } from "./nativeReceiverHtml";
import { handleSameOriginRpcRoute, RPC_BRIDGE_PORT } from "./nativeRpcBridge";
import { lookupTmdbForFilename } from "./nativeTmdb";
import {
    canCopyAudioForMp4Remux,
    canCopyVideoForMp4Remux,
    clearSubtitleCacheForShare,
    extractSubtitleVtt,
    findMediaBinary,
    getShareMediaSource,
    getVideoMuxArgs,
    probeBestH264Encoder,
    probeMediaMeta,
    probeSubtitleTracks
} from "./nativeSubtitles";
import { renderWatchPlayerHtml, WATCH_PLAYER_JS } from "./nativeWatchHtml";
import { clearWatchRoomsForToken, getShareViewerCount, handleRoomRoute } from "./nativeWatchRooms";
import {
    downloadWithRedirects,
    escapeHtml,
    formatBytes,
    generateToken,
    getDataDir,
    inferMimeType
} from "./nativeUtils";
import type { BridgeReadRequest, ShareRecord, TunnelState } from "./types";

const BRIDGE_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB slices for renderer File IPC bridge
const CRAWLER_UA_RE = /(Discordbot|Slackbot|Twitterbot|facebookexternalhit|WhatsApp|TelegramBot|LinkedInBot)/i;
const QUICK_TUNNEL_URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i;
const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|mkv|ogv|avi|ts|m2ts)$/i;
const OG_VIDEO_MAX_BYTES = 200 * 1024 * 1024; // 200 MB safety cap for Discordbot video embeds
const OG_VIDEO_MAX_DURATION_SEC = 20 * 60; // < 20 minutes

function isVideoFilename(filename: string): boolean {
    return VIDEO_EXT_RE.test(filename);
}

function buildCloudflareShareUrl(baseUrl: string, token: string, filename: string): string {
    const route = isVideoFilename(filename) ? "watch" : "dl";
    return `${baseUrl}/${route}/${token}/${encodeURIComponent(filename)}`;
}

const SHARES_META_FILE = () => path.join(getDataDir(), "shares-meta.json");

let server: http.Server | null = null;
let localPort: number | null = null;
let tunnelProcess: ChildProcess | null = null;
let tunnelStarting = false;
let tunnelMode: "quick" | "named" | "stopped" = "stopped";
let tunnelPublicUrl: string | null = null;
let tunnelVerifiedUrl: string | null = null;
let tunnelLastError: string | null = null;
let startTunnelInFlight: Promise<TunnelState> | null = null;
let hideFilenameInCrawlerPreview = true;

const sharesById = new Map<string, ShareRecord>();
const sharesByToken = new Map<string, ShareRecord>();
const activeFfmpegProcs = new Set<ChildProcess>();

// IPC bridge queue for drag-and-dropped Files without disk path (bypasses Discord CSP)
interface PendingBridgeRead {
    req: BridgeReadRequest;
    resolve: (buf: Buffer) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
}
const pendingBridgeQueue: PendingBridgeRead[] = [];
const inflightBridgeReads = new Map<string, PendingBridgeRead>();
let waitingBridgePoller: {
    resolve: (req: BridgeReadRequest | null) => void;
    timer: NodeJS.Timeout;
} | null = null;

function dispatchNextBridgeRequest() {
    if (!waitingBridgePoller || pendingBridgeQueue.length === 0) return;
    const poller = waitingBridgePoller;
    waitingBridgePoller = null;
    clearTimeout(poller.timer);

    const next = pendingBridgeQueue.shift()!;
    inflightBridgeReads.set(next.req.reqId, next);
    poller.resolve(next.req);
}

export function pollBridgeRead(): Promise<BridgeReadRequest | null> {
    if (waitingBridgePoller) {
        clearTimeout(waitingBridgePoller.timer);
        waitingBridgePoller.resolve(null);
        waitingBridgePoller = null;
    }

    if (pendingBridgeQueue.length > 0) {
        const next = pendingBridgeQueue.shift()!;
        inflightBridgeReads.set(next.req.reqId, next);
        return Promise.resolve(next.req);
    }

    return new Promise(resolve => {
        const timer = setTimeout(() => {
            if (waitingBridgePoller?.resolve === resolve) {
                waitingBridgePoller = null;
                resolve(null);
            }
        }, 15000);
        waitingBridgePoller = { resolve, timer };
    });
}

export function submitBridgeChunk(reqId: string, data: Uint8Array): boolean {
    const pending = inflightBridgeReads.get(reqId);
    if (!pending) return false;
    inflightBridgeReads.delete(reqId);
    clearTimeout(pending.timer);
    pending.resolve(Buffer.from(data));
    return true;
}

export function submitBridgeError(reqId: string, message: string): boolean {
    const pending = inflightBridgeReads.get(reqId);
    if (!pending) return false;
    inflightBridgeReads.delete(reqId);
    clearTimeout(pending.timer);
    pending.reject(new Error(message || "Renderer read failed"));
    return true;
}

export function requestBridgeChunk(shareId: string, start: number, end: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const reqId = generateToken(12);
        const timer = setTimeout(() => {
            const idx = pendingBridgeQueue.findIndex(p => p.req.reqId === reqId);
            if (idx !== -1) pendingBridgeQueue.splice(idx, 1);
            inflightBridgeReads.delete(reqId);
            reject(new Error("Renderer file bridge timeout"));
        }, 20000);

        const entry: PendingBridgeRead = {
            req: { reqId, shareId, start, end },
            resolve,
            reject,
            timer
        };
        pendingBridgeQueue.push(entry);
        dispatchNextBridgeRequest();
    });
}

function parseByteRange(rangeHeader: string | undefined, totalSize: number): { start: number; end: number; partial: boolean; invalid?: boolean; } {
    if (!rangeHeader) return { start: 0, end: Math.max(0, totalSize - 1), partial: false };
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (!match) return { start: 0, end: 0, partial: false, invalid: true };

    const [, startStr, endStr] = match;
    if (!startStr && !endStr) return { start: 0, end: 0, partial: false, invalid: true };

    let start: number;
    let end: number;
    if (!startStr) {
        const suffix = Number(endStr);
        if (!Number.isFinite(suffix) || suffix <= 0) return { start: 0, end: 0, partial: false, invalid: true };
        start = Math.max(0, totalSize - suffix);
        end = totalSize - 1;
    } else {
        start = Number(startStr);
        end = endStr ? Math.min(Number(endStr), totalSize - 1) : totalSize - 1;
    }

    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= totalSize) {
        return { start: 0, end: 0, partial: false, invalid: true };
    }
    return { start, end, partial: true };
}

async function handleDownloadRoute(req: http.IncomingMessage, res: http.ServerResponse, parsedUrl: URL) {
    const pathname = parsedUrl.pathname;
    if (req.method === "OPTIONS") {
        res.writeHead(204, {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "Range, Content-Type",
            "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges"
        });
        res.end();
        return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "Content-Type": "text/plain" });
        res.end("Method Not Allowed");
        return;
    }

    const match = /^\/dl\/([A-Za-z0-9_-]{12,64})(?:\/.*)?$/.exec(pathname);
    if (!match) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Enlace no encontrado o expirado.");
        return;
    }

    const token = match[1];
    const share = sharesByToken.get(token);
    if (!share) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Este archivo ya no está compartido o Discord se ha cerrado.");
        return;
    }

    if (share.status === "paused") {
        res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("El envío de este archivo está pausado temporalmente por el emisor.");
        return;
    }

    if (share.status !== "active") {
        res.writeHead(410, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Este enlace ha sido revocado.");
        return;
    }

    // Return lightweight OpenGraph preview for chat link crawlers without streaming multi-GB files
    const ua = String(req.headers["user-agent"] ?? "");
    if (CRAWLER_UA_RE.test(ua)) {
        await sendCrawlerOpenGraph(req, res, share);
        return;
    }

    let totalSize = share.size;
    if (share.filePath) {
        try {
            const stat = await fs.promises.stat(share.filePath);
            totalSize = stat.size;
            share.size = totalSize;
        } catch {
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("El archivo original ya no existe en el disco del emisor.");
            return;
        }
    }

    const encodedName = encodeURIComponent(share.filename).replace(/['()]/g, escape).replace(/\*/g, "%2A");
    const asciiFallback = share.filename.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "'");
    const rawMime = share.mimeType || inferMimeType(share.filename);
    const allowInline = parsedUrl.searchParams.get("inline") === "1" && /^(video|audio)\//i.test(rawMime);
    const disposition = allowInline ? "inline" : "attachment";
    const baseHeaders: Record<string, string | number> = {
        "Content-Type": rawMime,
        "Accept-Ranges": "bytes",
        "Content-Disposition": `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
        "Content-Security-Policy": "default-src 'none'; media-src 'self'; sandbox",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
    };

    if (totalSize === 0) {
        res.writeHead(200, { ...baseHeaders, "Content-Length": 0 });
        res.end();
        return;
    }

    const range = parseByteRange(req.headers.range, totalSize);
    if (range.invalid) {
        res.writeHead(416, { "Content-Range": `bytes */${totalSize}` });
        res.end();
        return;
    }

    const contentLength = range.end - range.start + 1;
    const headers: Record<string, string | number> = {
        ...baseHeaders,
        "Content-Length": contentLength
    };
    if (range.partial) {
        headers["Content-Range"] = `bytes ${range.start}-${range.end}/${totalSize}`;
    }

    res.writeHead(range.partial ? 206 : 200, headers);
    if (req.method === "HEAD") {
        res.end();
        return;
    }

    share.activeDownloaders++;
    if (range.start === 0) {
        share.downloadsCount++;
    }

    let decremented = false;
    const doneTransfer = () => {
        if (!decremented) {
            decremented = true;
            share.activeDownloaders = Math.max(0, share.activeDownloaders - 1);
        }
    };

    if (share.filePath) {
        res.socket?.setNoDelay(true);
        const stream = fs.createReadStream(share.filePath, {
            start: range.start,
            end: range.end,
            highWaterMark: 256 * 1024
        });
        stream.on("data", chunk => {
            share.bytesServed += chunk.length;
        });
        stream.on("error", () => {
            doneTransfer();
            if (!res.headersSent) res.writeHead(500);
            res.destroy();
        });
        res.on("close", () => {
            stream.destroy();
            doneTransfer();
        });
        stream.on("end", doneTransfer);
        stream.pipe(res);
    } else {
        // Stream lazily from renderer's dropped File handle via loopback bridge
        let closed = false;
        res.on("close", () => {
            closed = true;
            doneTransfer();
        });

        try {
            let offset = range.start;
            while (offset <= range.end && !closed && !res.destroyed) {
                const chunkEnd = Math.min(offset + BRIDGE_CHUNK_SIZE, range.end + 1);
                const buf = await requestBridgeChunk(share.id, offset, chunkEnd);
                if (closed || res.destroyed) break;
                if (buf.length === 0) break;

                share.bytesServed += buf.length;
                const canContinue = res.write(buf);
                if (!canContinue) {
                    await new Promise<void>(resolve => res.once("drain", resolve));
                }
                offset += buf.length;
            }
            if (!closed && !res.destroyed) res.end();
        } catch {
            if (!res.destroyed) res.destroy();
        } finally {
            doneTransfer();
        }
    }
}

function resolveRequestOrigin(req: http.IncomingMessage): string {
    const host = String(req.headers.host || "").trim();
    const proto = String(req.headers["x-forwarded-proto"] || "").includes("https") || host.endsWith(".trycloudflare.com")
        ? "https"
        : "http";
    if (host && !host.startsWith("127.0.0.1") && !host.startsWith("localhost")) {
        return `${proto}://${host}`;
    }
    return tunnelPublicUrl || (host ? `${proto}://${host}` : "");
}

async function handleM3uRoute(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
    if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "Content-Type": "text/plain" });
        res.end("Method Not Allowed");
        return;
    }

    const match = /^\/m3u\/([A-Za-z0-9_-]{12,64})(?:\/.*)?$/.exec(pathname);
    const share = match ? sharesByToken.get(match[1]) : undefined;
    if (!share || share.status !== "active") {
        res.writeHead(share?.status === "paused" ? 503 : 404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Enlace no disponible.");
        return;
    }

    const origin = resolveRequestOrigin(req);
    const streamUrl = `${origin}/dl/${share.token}/${encodeURIComponent(share.filename)}?inline=1`;
    const safeM3uTitle = share.filename.replace(/[\r\n]+/g, " ").trim() || "video";
    const m3uBody = `#EXTM3U\n#EXTINF:-1,${safeM3uTitle}\n${streamUrl}\n`;

    const baseName = share.filename.replace(/\.[^.]+$/, "") || "video";
    const asciiM3u = `${baseName.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "'")}.m3u`;
    const encodedM3u = encodeURIComponent(`${baseName}.m3u`).replace(/['()]/g, escape).replace(/\*/g, "%2A");

    res.writeHead(200, {
        "Content-Type": "audio/x-mpegurl; charset=utf-8",
        "Content-Disposition": `attachment; filename="${asciiM3u}"; filename*=UTF-8''${encodedM3u}`,
        "Content-Length": Buffer.byteLength(m3uBody, "utf8"),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
    });
    res.end(req.method === "HEAD" ? undefined : m3uBody);
}

async function sendCrawlerOpenGraph(req: http.IncomingMessage, res: http.ServerResponse, share: ShareRecord) {
    const title = hideFilenameInCrawlerPreview ? "Archivo compartido (DiscordP2P)" : share.filename;
    const desc = `Tamaño: ${formatBytes(share.size)} • DiscordP2P`;
    let videoTags = "";

    const ext = path.extname(share.filename).toLowerCase();
    const origin = resolveRequestOrigin(req);

    if (ext === ".mp4" && share.size <= OG_VIDEO_MAX_BYTES && origin && localPort) {
        const meta = await probeMediaMeta(share, localPort).catch(() => null);
        if (meta && meta.duration > 0 && meta.duration < OG_VIDEO_MAX_DURATION_SEC) {
            const rawUrl = `${origin}/dl/${share.token}/${encodeURIComponent(share.filename)}?raw=1`;
            videoTags =
                `<meta property="og:type" content="video.other">` +
                `<meta property="og:video" content="${escapeHtml(rawUrl)}">` +
                `<meta property="og:video:secure_url" content="${escapeHtml(rawUrl)}">` +
                `<meta property="og:video:type" content="video/mp4">` +
                (meta.width ? `<meta property="og:video:width" content="${meta.width}">` : "") +
                (meta.height ? `<meta property="og:video:height" content="${meta.height}">` : "");
        }
    }

    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
        `<meta property="og:title" content="${escapeHtml(title)}">` +
        `<meta property="og:description" content="${escapeHtml(desc)}">` +
        videoTags +
        `<meta name="theme-color" content="#5865F2"></head><body>${escapeHtml(title)}</body></html>`;
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : html);
}

async function handleWatchRoute(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
    if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "Content-Type": "text/plain" });
        res.end("Method Not Allowed");
        return;
    }

    const match = /^\/watch\/([A-Za-z0-9_-]{12,64})(?:\/.*)?$/.exec(pathname);
    const share = match ? sharesByToken.get(match[1]) : undefined;
    if (!share) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Enlace no encontrado o expirado.");
        return;
    }
    if (share.status !== "active") {
        res.writeHead(share.status === "paused" ? 503 : 410, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(share.status === "paused" ? "Este archivo está pausado por el emisor." : "Este enlace ha sido revocado.");
        return;
    }

    const ua = String(req.headers["user-agent"] ?? "");
    if (CRAWLER_UA_RE.test(ua)) {
        await sendCrawlerOpenGraph(req, res, share);
        return;
    }

    const html = renderWatchPlayerHtml({
        token: share.token,
        filename: share.filename,
        size: share.size
    });
    res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; media-src 'self' blob:; connect-src 'self' http://127.0.0.1:${RPC_BRIDGE_PORT}; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store"
    });
    res.end(req.method === "HEAD" ? undefined : html);
}

async function handleMediaApiRoute(req: http.IncomingMessage, res: http.ServerResponse, parsed: URL) {
    const corsHeaders = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type"
    };

    if (req.method === "OPTIONS") {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
    }

    const metaMatch = /^\/meta\/([A-Za-z0-9_-]{12,64})$/.exec(parsed.pathname);
    if (metaMatch) {
        const share = sharesByToken.get(metaMatch[1]);
        if (!share || share.status !== "active" || !localPort) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Not found" }));
            return;
        }
        const fastMode = parsed.searchParams.get("fast") === "1";
        const tmdbPromise = fastMode
            ? Promise.resolve(null)
            : Promise.race([
                lookupTmdbForFilename(share.filename).catch(() => null),
                new Promise<null>(resolve => setTimeout(() => resolve(null), 900))
            ]);
        const [meta, tmdb] = await Promise.all([
            probeMediaMeta(share, localPort),
            tmdbPromise
        ]);
        if (!meta) {
            res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            res.end(JSON.stringify({ duration: 0, directPlayable: true, audioTracks: [], subtitleTracks: [], chapters: [], tmdb }));
            return;
        }
        res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({
            ...meta,
            tmdb,
            subtitleTracks: meta.subtitleTracks.map(t => ({
                ...t,
                url: `/sub/${share.token}/${t.index}.vtt`
            }))
        }));
        return;
    }

    const streamMatch = /^\/stream\/([A-Za-z0-9_-]{12,64})$/.exec(parsed.pathname);
    if (streamMatch) {
        const share = sharesByToken.get(streamMatch[1]);
        if (!share || share.status !== "active" || !localPort) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("No disponible");
            return;
        }

        const ffmpeg = await findMediaBinary("ffmpeg");
        if (!ffmpeg) {
            res.writeHead(501, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("ffmpeg no disponible en el equipo emisor.");
            return;
        }

        const audioIdx = Math.max(0, Number(parsed.searchParams.get("a") || 0) || 0);
        const startSec = Math.max(0, Number(parsed.searchParams.get("t") || 0) || 0);
        const compat = parsed.searchParams.get("compat") === "1";

        const meta = await probeMediaMeta(share, localPort).catch(() => null);
        const copyVideo = !compat && canCopyVideoForMp4Remux(meta?.videoCodec);
        const selectedAudio = meta?.audioTracks?.find(t => t.index === audioIdx);
        const copyAudio = canCopyAudioForMp4Remux(selectedAudio?.codec);

        const args: string[] = ["-hide_banner", "-v", "error", "-fflags", "+genpts+discardcorrupt"];
        if (startSec > 0) {
            args.push("-ss", startSec.toFixed(2));
        }
        args.push("-i", getShareMediaSource(share, localPort));
        args.push("-map", "0:v:0", "-map", `0:a:${audioIdx}?`, "-sn", "-dn");
        if (copyVideo) {
            args.push(...getVideoMuxArgs(meta?.videoCodec));
        } else {
            const encoder = await probeBestH264Encoder();
            if (encoder === "h264_nvenc") {
                args.push("-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "18", "-pix_fmt", "yuv420p");
            } else if (encoder === "h264_amf") {
                args.push("-c:v", "h264_amf", "-quality", "quality", "-rc", "cqp", "-qp_i", "18", "-qp_p", "18", "-pix_fmt", "yuv420p");
            } else if (encoder === "h264_qsv") {
                args.push("-c:v", "h264_qsv", "-preset", "medium", "-global_quality", "18", "-pix_fmt", "yuv420p");
            } else {
                args.push("-c:v", "libx264", "-preset", "fast", "-crf", "17", "-pix_fmt", "yuv420p");
            }
        }
        if (copyAudio) {
            args.push("-c:a", "copy");
        } else {
            args.push("-c:a", "aac", "-ac", "2", "-ar", "48000", "-b:a", "256k", "-af", "aresample=async=1:first_pts=0");
        }
        args.push(
            "-avoid_negative_ts", "make_zero",
            "-max_muxing_queue_size", "1024",
            "-movflags", "frag_keyframe+empty_moov+default_base_moof",
            "-f", "mp4",
            "pipe:1"
        );

        res.writeHead(200, {
            ...corsHeaders,
            "Content-Type": "video/mp4",
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no"
        });
        res.socket?.setNoDelay(true);
        res.flushHeaders();

        const proc = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
        activeFfmpegProcs.add(proc);
        const cleanupProc = () => {
            activeFfmpegProcs.delete(proc);
            if (!proc.killed) {
                try { proc.kill("SIGKILL"); } catch { /* ignore */ }
            }
        };
        res.on("close", cleanupProc);
        proc.stdout?.on("data", chunk => {
            share.bytesServed += chunk.length;
        });
        proc.stdout?.pipe(res);
        proc.once("error", () => {
            activeFfmpegProcs.delete(proc);
            if (!res.destroyed) res.destroy();
        });
        proc.once("exit", () => {
            activeFfmpegProcs.delete(proc);
            if (!res.writableEnded && !res.destroyed) res.end();
        });
        return;
    }

    res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain" });
    res.end("Not found");
}

async function handleSubtitleRoute(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
    const corsHeaders = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type"
    };

    if (req.method === "OPTIONS") {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
    }

    const listMatch = /^\/subs\/([A-Za-z0-9_-]{12,64})$/.exec(pathname);
    if (listMatch) {
        const share = sharesByToken.get(listMatch[1]);
        if (!share || share.status !== "active" || !localPort) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ tracks: [] }));
            return;
        }

        const tracks = await probeSubtitleTracks(share, localPort);
        res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({
            tracks: tracks.map(t => ({
                ...t,
                url: `/sub/${share.token}/${t.index}.vtt`
            }))
        }));
        return;
    }

    const trackMatch = /^\/sub\/([A-Za-z0-9_-]{12,64})\/(\d+)\.vtt$/.exec(pathname);
    if (trackMatch) {
        const token = trackMatch[1];
        const subIndex = Number(trackMatch[2]);
        const share = sharesByToken.get(token);
        if (!share || share.status !== "active" || !localPort) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("Subtítulo no encontrado.");
            return;
        }

        const vtt = await extractSubtitleVtt(share, subIndex, localPort).catch(() => null);
        if (!vtt) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("No se pudo extraer la pista de subtítulos.");
            return;
        }

        res.writeHead(200, {
            ...corsHeaders,
            "Content-Type": "text/vtt; charset=utf-8",
            "Content-Length": vtt.length,
            "Cache-Control": "no-store"
        });
        res.end(req.method === "HEAD" ? undefined : vtt);
        return;
    }

    res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain" });
    res.end("Not found");
}

export async function ensureHttpServer(): Promise<{ port: number; }> {
    if (server && localPort) {
        return { port: localPort };
    }

    server = http.createServer((req, res) => {
        const parsed = new URL(req.url ?? "/", "http://127.0.0.1");

        if (parsed.pathname === "/health") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true }));
            return;
        }

        if (parsed.pathname === "/p2p") {
            res.writeHead(200, {
                "Content-Type": "text/html; charset=utf-8",
                "Cache-Control": "no-store"
            });
            res.end(P2P_RECEIVER_HTML);
            return;
        }

        if (parsed.pathname === "/watch.js") {
            res.writeHead(200, {
                "Content-Type": "application/javascript; charset=utf-8",
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "no-store"
            });
            res.end(req.method === "HEAD" ? undefined : WATCH_PLAYER_JS);
            return;
        }

        if (parsed.pathname.startsWith("/watch/")) {
            void handleWatchRoute(req, res, parsed.pathname);
            return;
        }

        if (parsed.pathname.startsWith("/m3u/")) {
            void handleM3uRoute(req, res, parsed.pathname);
            return;
        }

        if (parsed.pathname.startsWith("/meta/") || parsed.pathname.startsWith("/stream/")) {
            void handleMediaApiRoute(req, res, parsed);
            return;
        }

        if (parsed.pathname.startsWith("/room/")) {
            void handleRoomRoute(req, res, parsed, token => sharesByToken.get(token));
            return;
        }

        if (parsed.pathname.startsWith("/rpc-local/")) {
            const m = /^\/rpc-local\/([A-Za-z0-9_-]{12,64})$/.exec(parsed.pathname);
            const share = m ? sharesByToken.get(m[1]) : undefined;
            if (!share || share.status !== "active") {
                res.writeHead(404, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Not found" }));
                return;
            }
            void handleSameOriginRpcRoute(req, res);
            return;
        }

        if (parsed.pathname.startsWith("/stats/")) {
            const m = /^\/stats\/([A-Za-z0-9_-]{12,64})$/.exec(parsed.pathname);
            const share = m ? sharesByToken.get(m[1]) : undefined;
            if (!share || share.status !== "active") {
                res.writeHead(404, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Not found" }));
                return;
            }
            res.writeHead(200, {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff"
            });
            res.end(JSON.stringify({
                size: share.size,
                bytesServed: share.bytesServed,
                activeDownloaders: share.activeDownloaders,
                viewers: Math.max(1, getShareViewerCount(share.token)),
                serverNowMs: Date.now()
            }));
            return;
        }

        if (parsed.pathname.startsWith("/subs/") || parsed.pathname.startsWith("/sub/")) {
            void handleSubtitleRoute(req, res, parsed.pathname);
            return;
        }

        void handleDownloadRoute(req, res, parsed);
    });

    await new Promise<void>((resolve, reject) => {
        server!.once("error", reject);
        server!.listen(0, "127.0.0.1", () => {
            const addr = server!.address();
            if (addr && typeof addr !== "string") {
                localPort = addr.port;
            }
            resolve();
        });
    });

    return { port: localPort! };
}

function getBundledCloudflaredPath(): string {
    const exe = process.platform === "win32" ? "cloudflared.exe" : "cloudflared";
    return path.join(getDataDir(), exe);
}

export async function findCloudflaredPath(): Promise<string | null> {
    const bundled = getBundledCloudflaredPath();
    if (fs.existsSync(bundled)) return bundled;

    const cmd = process.platform === "win32" ? "where" : "which";
    return new Promise(resolve => {
        execFile(cmd, ["cloudflared"], (err, stdout) => {
            if (err || !stdout) {
                resolve(null);
                return;
            }
            const first = stdout.split(/\r?\n/).map(s => s.trim()).find(Boolean);
            resolve(first || null);
        });
    });
}

function getCloudflaredDownloadUrl(): string {
    const { platform, arch } = process;
    if (platform === "win32") {
        return arch === "ia32"
            ? "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-386.exe"
            : "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe";
    }
    if (platform === "darwin") {
        return arch === "arm64"
            ? "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-arm64.tgz"
            : "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-amd64.tgz";
    }
    return arch === "arm64"
        ? "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64"
        : "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64";
}

export async function installCloudflared(): Promise<string> {
    const dest = getBundledCloudflaredPath();
    const url = getCloudflaredDownloadUrl();
    if (url.endsWith(".tgz")) {
        const tgzPath = `${dest}.tgz`;
        await downloadWithRedirects(url, tgzPath);
        await new Promise<void>((resolve, reject) => {
            execFile("tar", ["-xzf", tgzPath, "-C", path.dirname(dest)], err => err ? reject(err) : resolve());
        });
        try { fs.unlinkSync(tgzPath); } catch { /* ignore */ }
    } else {
        await downloadWithRedirects(url, dest);
    }
    if (process.platform !== "win32") {
        fs.chmodSync(dest, 0o755);
    }
    return dest;
}

export async function getTunnelState(): Promise<TunnelState> {
    const cfPath = await findCloudflaredPath();
    return {
        running: Boolean(tunnelProcess && !tunnelProcess.killed && tunnelPublicUrl),
        mode: tunnelMode,
        publicUrl: tunnelPublicUrl,
        localPort,
        cloudflaredPath: cfPath,
        cloudflaredInstalled: Boolean(cfPath),
        starting: tunnelStarting,
        lastError: tunnelLastError
    };
}

export async function stopTunnel(): Promise<TunnelState> {
    if (tunnelProcess) {
        try {
            tunnelProcess.kill();
        } catch {
            // ignore
        }
        tunnelProcess = null;
    }
    tunnelMode = "stopped";
    tunnelPublicUrl = null;
    tunnelVerifiedUrl = null;
    tunnelStarting = false;
    return getTunnelState();
}

export async function startTunnel(options: {
    mode: "quick" | "named";
    namedToken?: string;
    namedHostname?: string;
}): Promise<TunnelState> {
    if (startTunnelInFlight && tunnelMode === options.mode) {
        return startTunnelInFlight;
    }

    const { port } = await ensureHttpServer();
    let cfPath = await findCloudflaredPath();
    if (!cfPath) {
        tunnelLastError = "cloudflared no está instalado todavía.";
        return getTunnelState();
    }

    if (tunnelProcess && !tunnelProcess.killed && tunnelPublicUrl && tunnelMode === options.mode) {
        if (tunnelVerifiedUrl !== tunnelPublicUrl) {
            const ok = await waitForUrlReady(`${tunnelPublicUrl}/health`, 25000);
            if (ok) tunnelVerifiedUrl = tunnelPublicUrl;
        }
        return getTunnelState();
    }

    const task = (async (): Promise<TunnelState> => {
        await stopTunnel();
        tunnelStarting = true;
        tunnelLastError = null;
        tunnelMode = options.mode;

        if (options.mode === "named") {
            const token = options.namedToken?.trim();
            const host = options.namedHostname?.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
            if (!token || !host) {
                tunnelStarting = false;
                tunnelMode = "stopped";
                tunnelLastError = "Falta el token o el dominio del Named Tunnel.";
                return getTunnelState();
            }

            const proc = spawn(cfPath, ["tunnel", "--no-autoupdate", "run", "--token", token], {
                stdio: ["ignore", "pipe", "pipe"],
                windowsHide: true
            });
            tunnelProcess = proc;

            await new Promise<void>(resolve => {
                let settled = false;
                const finish = (err?: string) => {
                    if (settled) return;
                    settled = true;
                    if (err) {
                        tunnelStarting = false;
                        tunnelLastError = err;
                        tunnelMode = "stopped";
                        tunnelPublicUrl = null;
                        tunnelVerifiedUrl = null;
                    } else {
                        tunnelPublicUrl = `https://${host}`;
                    }
                    resolve();
                };

                const onLog = (buf: Buffer) => {
                    const txt = buf.toString("utf8");
                    if (/Registered tunnel connection/i.test(txt)) {
                        finish();
                    } else if (/ERR.*(?:unauthorized|invalid|failed)/i.test(txt)) {
                        finish(txt.trim().slice(0, 220));
                    }
                };
                proc.stdout?.on("data", onLog);
                proc.stderr?.on("data", onLog);
                proc.once("exit", code => {
                    if (tunnelProcess === proc) {
                        tunnelProcess = null;
                        tunnelMode = "stopped";
                        tunnelPublicUrl = null;
                        tunnelVerifiedUrl = null;
                    }
                    finish(`cloudflared terminó inesperadamente (código ${code ?? "?"})`);
                });
                setTimeout(() => finish(), 8000);
            });
        } else {
            const proc = spawn(cfPath, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], {
                stdio: ["ignore", "pipe", "pipe"],
                windowsHide: true
            });
            tunnelProcess = proc;

            await new Promise<void>(resolve => {
                let settled = false;
                let foundUrl: string | null = null;
                let registered = false;
                let urlFallbackTimer: NodeJS.Timeout | null = null;
                const logs: string[] = [];

                const finishSuccess = () => {
                    if (settled || !foundUrl) return;
                    settled = true;
                    clearTimeout(timer);
                    if (urlFallbackTimer) clearTimeout(urlFallbackTimer);
                    tunnelPublicUrl = foundUrl;
                    resolve();
                };

                const timer = setTimeout(() => {
                    if (!settled) {
                        settled = true;
                        if (urlFallbackTimer) clearTimeout(urlFallbackTimer);
                        tunnelStarting = false;
                        tunnelLastError = "Tiempo agotado esperando la URL de Quick Tunnel.";
                        void stopTunnel().then(() => resolve());
                    }
                }, 25000);

                const onLog = (buf: Buffer) => {
                    const txt = buf.toString("utf8");
                    logs.push(txt);
                    const match = QUICK_TUNNEL_URL_RE.exec(txt);
                    if (match && !foundUrl) {
                        foundUrl = match[0];
                        if (registered) {
                            finishSuccess();
                        } else {
                            // Give cloudflared up to 4s after printing URL to finish edge registration
                            urlFallbackTimer = setTimeout(finishSuccess, 4000);
                        }
                    }
                    if (/Registered tunnel connection/i.test(txt)) {
                        registered = true;
                        if (foundUrl) finishSuccess();
                    }
                };
                proc.stdout?.on("data", onLog);
                proc.stderr?.on("data", onLog);
                proc.once("exit", code => {
                    if (tunnelProcess === proc) {
                        tunnelProcess = null;
                        tunnelMode = "stopped";
                        tunnelPublicUrl = null;
                        tunnelVerifiedUrl = null;
                    }
                    if (!settled) {
                        settled = true;
                        clearTimeout(timer);
                        if (urlFallbackTimer) clearTimeout(urlFallbackTimer);
                        tunnelStarting = false;
                        tunnelLastError = `cloudflared cerró antes de conectar (${code ?? "?"}): ${logs.join(" ").slice(-220)}`;
                        resolve();
                    }
                });
            });
        }

        refreshCloudflareShareUrls();
        if (tunnelPublicUrl) {
            const ok = await waitForUrlReady(`${tunnelPublicUrl}/health`, 25000);
            if (ok) {
                tunnelVerifiedUrl = tunnelPublicUrl;
            }
        }
        tunnelStarting = false;
        return getTunnelState();
    })();

    startTunnelInFlight = task;
    try {
        return await task;
    } finally {
        if (startTunnelInFlight === task) {
            startTunnelInFlight = null;
        }
    }
}

async function waitForDnsViaDoh(hostname: string, maxWaitMs = 12000): Promise<void> {
    if (!hostname || hostname === "127.0.0.1" || hostname === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(hostname)) {
        return;
    }

    const deadline = Date.now() + maxWaitMs;
    let consecutiveNetErrors = 0;

    while (Date.now() < deadline) {
        const result = await new Promise<"ready" | "pending" | "net_error">(resolve => {
            const req = https.get(
                `https://1.1.1.1/dns-query?name=${encodeURIComponent(hostname)}&type=A`,
                {
                    timeout: 2200,
                    headers: { Accept: "application/dns-json" }
                },
                res => {
                    const chunks: Buffer[] = [];
                    res.on("data", (c: Buffer) => chunks.push(c));
                    res.on("end", () => {
                        try {
                            const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                            if (data?.Status === 0 && Array.isArray(data?.Answer) && data.Answer.length > 0) {
                                resolve("ready");
                                return;
                            }
                            resolve("pending");
                        } catch {
                            resolve("net_error");
                        }
                    });
                }
            );
            req.on("error", () => resolve("net_error"));
            req.on("timeout", () => {
                req.destroy();
                resolve("net_error");
            });
        });

        if (result === "ready") return;
        if (result === "net_error") {
            consecutiveNetErrors++;
            if (consecutiveNetErrors >= 2) return;
        } else {
            consecutiveNetErrors = 0;
        }

        await new Promise(r => setTimeout(r, 400));
    }
}

export async function waitForUrlReady(targetUrl: string, maxWaitMs = 25000): Promise<boolean> {
    let parsed: URL;
    try {
        parsed = new URL(targetUrl);
    } catch {
        return false;
    }

    const deadline = Date.now() + maxWaitMs;
    const isHttps = parsed.protocol === "https:";
    const isLocalHost = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";

    // Wait for global DNS via Cloudflare DoH first so Windows doesn't cache a negative NXDOMAIN
    if (isHttps && !isLocalHost && (!tunnelVerifiedUrl || !targetUrl.startsWith(tunnelVerifiedUrl))) {
        await waitForDnsViaDoh(parsed.hostname, Math.min(12000, Math.floor(maxWaitMs * 0.55)));
    }

    const transport = isHttps ? https : http;

    while (Date.now() < deadline) {
        const remaining = Math.max(800, Math.min(3000, deadline - Date.now()));
        const ok = await new Promise<boolean>(resolve => {
            const req = transport.request(
                parsed,
                {
                    method: "HEAD",
                    timeout: remaining,
                    headers: {
                        "User-Agent": "Mozilla/5.0 DiscordP2P-ReadyCheck",
                        "Cache-Control": "no-cache"
                    }
                },
                res => {
                    res.resume();
                    const code = res.statusCode ?? 0;
                    resolve(code >= 200 && code < 400);
                }
            );
            req.on("error", () => resolve(false));
            req.on("timeout", () => {
                req.destroy();
                resolve(false);
            });
            req.end();
        });

        if (ok) {
            if (tunnelPublicUrl && targetUrl.startsWith(tunnelPublicUrl)) {
                tunnelVerifiedUrl = tunnelPublicUrl;
            }
            return true;
        }

        await new Promise(r => setTimeout(r, 450));
    }

    return false;
}

export async function regenerateQuickTunnel(): Promise<{ tunnel: TunnelState; shares: ShareRecord[]; }> {
    await stopTunnel();
    const tunnel = await startTunnel({ mode: "quick" });
    return { tunnel, shares: getAllShares() };
}

function refreshCloudflareShareUrls() {
    if (!tunnelPublicUrl) return;
    for (const share of sharesById.values()) {
        if (share.provider === "cloudflare" && share.status !== "revoked") {
            share.url = buildCloudflareShareUrl(tunnelPublicUrl, share.token, share.filename);
        }
    }
    saveSharesMeta();
}

function saveSharesMeta() {
    try {
        // Never persist ephemeral Cloudflare Quick Tunnel shares across restarts so old links die automatically
        const persistable = Array.from(sharesById.values())
            .filter(s => Boolean(s.filePath) && s.status !== "revoked" && s.provider !== "cloudflare")
            .map(s => ({ ...s, activeDownloaders: 0 }));
        fs.writeFileSync(SHARES_META_FILE(), JSON.stringify(persistable, null, 2), "utf8");
    } catch {
        // ignore persistence write error
    }
}

export function loadPersistedShares(): ShareRecord[] {
    try {
        const file = SHARES_META_FILE();
        if (!fs.existsSync(file)) return [];
        const raw = JSON.parse(fs.readFileSync(file, "utf8")) as ShareRecord[];
        for (const item of raw) {
            if (item.provider === "cloudflare") continue;
            if (item.filePath && fs.existsSync(item.filePath)) {
                item.activeDownloaders = 0;
                sharesById.set(item.id, item);
                sharesByToken.set(item.token, item);
            }
        }
    } catch {
        // ignore corrupt file
    }
    return getAllShares();
}

export function registerShare(input: {
    id?: string;
    token?: string;
    filename: string;
    size: number;
    mimeType?: string;
    lastModified?: number;
    filePath?: string;
    provider: ShareRecord["provider"];
    url: string;
    expiresAt?: number;
}): ShareRecord {
    const id = input.id ?? generateToken(10);
    const token = input.token ?? generateToken(18);
    const url = input.provider === "cloudflare" && tunnelPublicUrl
        ? buildCloudflareShareUrl(tunnelPublicUrl, token, input.filename)
        : input.url;

    const record: ShareRecord = {
        id,
        token,
        filename: input.filename,
        size: input.size,
        mimeType: input.mimeType || inferMimeType(input.filename),
        lastModified: input.lastModified,
        filePath: input.filePath,
        hasRendererHandle: !input.filePath,
        provider: input.provider,
        url,
        createdAt: Date.now(),
        expiresAt: input.expiresAt,
        bytesServed: 0,
        downloadsCount: 0,
        activeDownloaders: 0,
        status: "active"
    };

    sharesById.set(record.id, record);
    sharesByToken.set(record.token, record);
    saveSharesMeta();

    // Pre-warm ffprobe metadata in background so /meta/ responds in <1ms when someone hits Play
    if (record.provider === "cloudflare" && record.filePath && localPort && isVideoFilename(record.filename)) {
        void probeMediaMeta(record, localPort).catch(() => { /* optional warmup */ });
    }
    return record;
}

export function getShareById(id: string): ShareRecord | undefined {
    return sharesById.get(id);
}

export function getAllShares(): ShareRecord[] {
    return Array.from(sharesById.values()).sort((a, b) => b.createdAt - a.createdAt);
}

export function updateShareStatus(id: string, status: ShareRecord["status"]): ShareRecord | null {
    const share = sharesById.get(id);
    if (!share) return null;
    share.status = status;
    if (status === "revoked") {
        sharesByToken.delete(share.token);
        sharesById.delete(id);
        clearSubtitleCacheForShare(id);
        clearWatchRoomsForToken(share.token);
    }
    saveSharesMeta();
    return share;
}

export function regenerateShareToken(id: string): ShareRecord | null {
    const share = sharesById.get(id);
    if (!share) return null;
    const oldToken = share.token;
    sharesByToken.delete(oldToken);
    clearWatchRoomsForToken(oldToken);
    share.token = generateToken(18);
    sharesByToken.set(share.token, share);
    if (share.provider === "cloudflare" && tunnelPublicUrl) {
        share.url = buildCloudflareShareUrl(tunnelPublicUrl, share.token, share.filename);
    }
    saveSharesMeta();
    return share;
}

export function setHidePreviewNames(hide: boolean) {
    hideFilenameInCrawlerPreview = hide;
}

app.once("before-quit", () => {
    for (const proc of activeFfmpegProcs) {
        try { proc.kill("SIGKILL"); } catch { /* ignore */ }
    }
    activeFfmpegProcs.clear();
    if (tunnelProcess) {
        try { tunnelProcess.kill(); } catch { /* ignore */ }
        tunnelProcess = null;
    }
    if (server) {
        try { server.close(); } catch { /* ignore */ }
        server = null;
    }
});
