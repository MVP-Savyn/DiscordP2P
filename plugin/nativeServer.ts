import { app } from "electron";
import { ChildProcess, execFile, spawn } from "node:child_process";
import * as crypto from "node:crypto";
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
    fetchOpenSubtitlesForShare,
    fetchOpenSubtitleVtt,
    findMediaBinary,
    getShareMediaSource,
    getVideoMuxArgs,
    probeBestH264Encoder,
    probeMediaMeta,
    probeSubtitleTracks
} from "./nativeSubtitles";
import { renderPinPromptHtml, renderWatchPlayerHtml, WATCH_PLAYER_JS } from "./nativeWatchHtml";
import { clearWatchRoomsForToken, getShareViewerCount, handleRoomRoute } from "./nativeWatchRooms";
import {
    downloadWithRedirects,
    escapeHtml,
    formatBytes,
    generateToken,
    getDataDir,
    inferMimeType
} from "./nativeUtils";
import {
    createZipArchiveStream,
    inspectZipDetailed,
    openZipEntryStream,
    scanDirectoryForZip,
    scanFilesForZip,
    type ZipArchiveSummary,
    type ZipDetailedArchive
} from "./nativeZip";
import type { BridgeReadRequest, ShareRecord, TunnelState, ViewerKind, WebFolderEntryMeta } from "./types";

const BRIDGE_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB slices for renderer File IPC bridge
const SERVER_SECRET = crypto.randomBytes(24).toString("hex");
const CRAWLER_UA_RE = /(Discordbot|Slackbot|Twitterbot|facebookexternalhit|WhatsApp|TelegramBot|LinkedInBot)/i;
const QUICK_TUNNEL_URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i;
const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|mkv|ogv|avi|ts|m2ts)$/i;
const AUDIO_EXT_RE = /\.(flac|wav|mp3|ogg|opus|m4a|aac|alac|aiff|wma)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|avif|svg|bmp|ico)$/i;
const RAW_IMAGE_EXT_RE = /\.(cr2|cr3|nef|arw|dng|orf|rw2|raf|pef|srw|heic|heif|tiff?)$/i;
const PDF_EXT_RE = /\.pdf$/i;
const ZIP_EXT_RE = /\.zip$/i;
const CODE_EXT_RE = /\.(txt|md|json|jsx?|tsx?|py|rs|go|c|cpp|h|cs|java|html|css|scss|xml|ya?ml|toml|ini|cfg|conf|log|sh|ps1|bat|sql|csv|srt|vtt)$/i;
const OG_VIDEO_MAX_BYTES = 200 * 1024 * 1024; // 200 MB safety cap for Discordbot video embeds
const OG_VIDEO_MAX_DURATION_SEC = 20 * 60; // < 20 minutes

export function classifyViewerKind(filename: string, isFolderZip = false): ViewerKind {
    if (isFolderZip || ZIP_EXT_RE.test(filename)) return "zip";
    if (VIDEO_EXT_RE.test(filename)) return "video";
    if (AUDIO_EXT_RE.test(filename)) return "audio";
    if (RAW_IMAGE_EXT_RE.test(filename)) return "raw_image";
    if (IMAGE_EXT_RE.test(filename)) return "image";
    if (PDF_EXT_RE.test(filename)) return "pdf";
    if (CODE_EXT_RE.test(filename)) return "code";
    return "binary";
}

function isVideoFilename(filename: string): boolean {
    return VIDEO_EXT_RE.test(filename);
}

function buildCloudflareShareUrl(baseUrl: string, token: string, filename: string, isFolderZip = false): string {
    const kind = classifyViewerKind(filename, isFolderZip);
    const route = kind === "binary" ? "dl" : "watch";
    return `${baseUrl}/${route}/${token}/${encodeURIComponent(filename)}`;
}

function computeShareAuthToken(share: ShareRecord): string {
    return crypto.createHmac("sha256", SERVER_SECRET).update(`${share.id}:${share.pin || ""}`).digest("hex");
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    if (!cookieHeader) return out;
    for (const part of cookieHeader.split(";")) {
        const idx = part.indexOf("=");
        if (idx <= 0) continue;
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        out[k] = decodeURIComponent(v);
    }
    return out;
}

function verifyShareAuth(req: http.IncomingMessage, parsedUrl: URL, share: ShareRecord): boolean {
    if (!share.pin) return true;
    const isProxied = Boolean(req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"]);
    if (!isProxied && parsedUrl.searchParams.get("_internal") === SERVER_SECRET) {
        return true;
    }
    const expected = computeShareAuthToken(share);
    const qAuth = parsedUrl.searchParams.get("auth") || "";
    const cookies = parseCookies(req.headers.cookie);
    const cAuth = cookies[`dp2p_auth_${share.token}`] || "";
    const candidate = qAuth || cAuth;
    if (candidate.length !== expected.length) return false;
    try {
        return crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(expected));
    } catch {
        return false;
    }
}

function checkShareAvailability(share: ShareRecord | undefined): { ok: true; } | { ok: false; code: number; reason: string; } {
    if (!share) {
        return { ok: false, code: 404, reason: "Este archivo ya no está compartido o Discord se ha cerrado." };
    }
    if (share.expiresAt && Date.now() > share.expiresAt) {
        updateShareStatus(share.id, "revoked");
        return { ok: false, code: 410, reason: "Este enlace ha caducado." };
    }
    if (share.status === "paused") {
        return { ok: false, code: 503, reason: "El envío de este archivo está pausado temporalmente por el emisor." };
    }
    if (share.status !== "active") {
        return { ok: false, code: 410, reason: "Este enlace ha sido revocado." };
    }
    if (share.maxDownloads && share.maxDownloads > 0 && share.downloadsCount >= share.maxDownloads && share.activeDownloaders === 0) {
        updateShareStatus(share.id, "revoked");
        return { ok: false, code: 410, reason: "Este enlace alcanzó su límite de descargas." };
    }
    return { ok: true };
}

function isMediaOrSubtitleReq(req: http.IncomingMessage, parsedUrl: URL): boolean {
    return parsedUrl.searchParams.get("inline") === "1" || parsedUrl.searchParams.get("raw") === "1";
}

function sendPinLockedPage(req: http.IncomingMessage, res: http.ServerResponse, share: ShareRecord) {
    const html = renderPinPromptHtml({
        token: share.token,
        filename: share.filename,
        size: share.size
    });
    res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Cache-Control": "no-store"
    });
    res.end(req.method === "HEAD" ? undefined : html);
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

export function requestBridgeChunk(shareId: string, start: number, end: number, entryIndex?: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const reqId = generateToken(12);
        const timer = setTimeout(() => {
            const idx = pendingBridgeQueue.findIndex(p => p.req.reqId === reqId);
            if (idx !== -1) pendingBridgeQueue.splice(idx, 1);
            inflightBridgeReads.delete(reqId);
            reject(new Error("Renderer file bridge timeout"));
        }, 20000);

        const entry: PendingBridgeRead = {
            req: { reqId, shareId, start, end, entryIndex },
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
            "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, Content-Disposition"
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

    // Return lightweight OpenGraph preview for chat link crawlers without consuming download quota or streaming files
    const ua = String(req.headers["user-agent"] ?? "");
    if (CRAWLER_UA_RE.test(ua) && share && share.status === "active") {
        await sendCrawlerOpenGraph(req, res, share);
        return;
    }

    const avail = checkShareAvailability(share);
    if (!avail.ok) {
        res.writeHead(avail.code, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(avail.reason);
        return;
    }
    const activeShare = share!;

    if (!verifyShareAuth(req, parsedUrl, activeShare)) {
        const accept = String(req.headers.accept || "");
        if (accept.includes("text/html") && !isMediaOrSubtitleReq(req, parsedUrl)) {
            sendPinLockedPage(req, res, activeShare);
        } else {
            res.writeHead(401, { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" });
            res.end(JSON.stringify({ error: "PIN required", locked: true }));
        }
        return;
    }

    const encodedName = encodeURIComponent(activeShare.filename).replace(/['()]/g, escape).replace(/\*/g, "%2A");
    const asciiFallback = activeShare.filename.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "'");
    const rawMime = activeShare.mimeType || inferMimeType(activeShare.filename);
    const isFolderZip = Boolean(activeShare.folderPath || activeShare.filePaths?.length || activeShare.webFolderEntries?.length);
    const isPreviewInline = parsedUrl.searchParams.get("inline") === "1"
        && /^(video|audio|image|text)\//i.test(rawMime);
    const isPdfInline = parsedUrl.searchParams.get("inline") === "1" && rawMime === "application/pdf";
    const disposition = (isPreviewInline || isPdfInline) ? "inline" : "attachment";
    const baseCsp = isPdfInline
        ? "default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'"
        : "default-src 'none'; media-src 'self'; sandbox";

    const finishTransferCount = (countDownload: boolean) => {
        if (countDownload) {
            activeShare.downloadsCount++;
        }
    };

    const onTransferDone = () => {
        activeShare.activeDownloaders = Math.max(0, activeShare.activeDownloaders - 1);
        if (activeShare.maxDownloads && activeShare.maxDownloads > 0 && activeShare.downloadsCount >= activeShare.maxDownloads && activeShare.activeDownloaders === 0) {
            updateShareStatus(activeShare.id, "revoked");
        }
    };

    if (isFolderZip) {
        let zipEntries: Array<{ relPath: string; size: number; mtimeMs?: number; absPath?: string; shareEntryIndex?: number; }>;
        if (activeShare.folderPath) {
            try {
                const plan = await scanDirectoryForZip(activeShare.folderPath);
                zipEntries = plan.entries;
                activeShare.size = plan.totalZipBytes;
            } catch {
                res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
                res.end("La carpeta original ya no existe en el disco del emisor.");
                return;
            }
        } else if (activeShare.filePaths?.length) {
            try {
                const plan = await scanFilesForZip(activeShare.filePaths);
                zipEntries = plan.entries;
                activeShare.size = plan.totalZipBytes;
            } catch {
                res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
                res.end("Los archivos originales ya no existen en el disco del emisor.");
                return;
            }
        } else {
            zipEntries = (activeShare.webFolderEntries || []).map(e => ({
                relPath: e.relPath,
                size: e.size,
                mtimeMs: e.lastModified,
                shareEntryIndex: e.shareEntryIndex
            }));
        }

        const { stream: zipStream, totalZipBytes } = createZipArchiveStream(
            zipEntries,
            activeShare.webFolderEntries
                ? (entryIdx, start, end) => requestBridgeChunk(activeShare.id, start, end, entryIdx)
                : undefined,
            chunkLen => {
                activeShare.bytesServed += chunkLen;
            }
        );

        res.writeHead(200, {
            "Content-Type": "application/zip",
            "Accept-Ranges": "none",
            "Content-Length": totalZipBytes,
            "Content-Disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Expose-Headers": "Content-Length, Content-Disposition",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff"
        });
        if (req.method === "HEAD") {
            zipStream.destroy();
            res.end();
            return;
        }
        activeShare.activeDownloaders++;
        finishTransferCount(true);
        res.socket?.setNoDelay(true);
        let done = false;
        const finishOnce = () => {
            if (!done) {
                done = true;
                onTransferDone();
            }
        };
        zipStream.on("error", () => {
            finishOnce();
            if (!res.destroyed) res.destroy();
        });
        res.on("close", () => {
            zipStream.destroy();
            finishOnce();
        });
        zipStream.on("end", finishOnce);
        zipStream.pipe(res);
        return;
    }

    let totalSize = activeShare.size;
    if (activeShare.filePath) {
        try {
            const stat = await fs.promises.stat(activeShare.filePath);
            totalSize = stat.size;
            activeShare.size = totalSize;
        } catch {
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("El archivo original ya no existe en el disco del emisor.");
            return;
        }
    }

    const baseHeaders: Record<string, string | number> = {
        "Content-Type": rawMime,
        "Accept-Ranges": "bytes",
        "Content-Disposition": `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
        "Content-Security-Policy": baseCsp,
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, Content-Disposition",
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

    activeShare.activeDownloaders++;
    const isExplicitDownload = parsedUrl.searchParams.get("download") === "1"
        || (!isMediaOrSubtitleReq(req, parsedUrl) && !/^(video|audio)\//i.test(rawMime));
    const shouldCountDownload = range.start === 0 && (isExplicitDownload || parsedUrl.searchParams.get("raw") !== "1");
    if (shouldCountDownload) {
        finishTransferCount(parsedUrl.searchParams.get("inline") !== "1" || parsedUrl.searchParams.get("download") === "1");
    }

    let decremented = false;
    const doneTransfer = () => {
        if (!decremented) {
            decremented = true;
            onTransferDone();
        }
    };

    if (activeShare.filePath) {
        res.socket?.setNoDelay(true);
        const stream = fs.createReadStream(activeShare.filePath, {
            start: range.start,
            end: range.end,
            highWaterMark: 256 * 1024
        });
        stream.on("data", chunk => {
            activeShare.bytesServed += chunk.length;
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
            const isInternalRaw = parsedUrl.searchParams.get("raw") === "1";
            let offset = range.start;
            while (offset <= range.end && !closed && !res.destroyed) {
                const stepSize = isInternalRaw && offset === range.start ? 256 * 1024 : BRIDGE_CHUNK_SIZE;
                const chunkEnd = Math.min(offset + stepSize, range.end + 1);
                const buf = await requestBridgeChunk(activeShare.id, offset, chunkEnd);
                if (closed || res.destroyed) break;
                if (buf.length === 0) break;

                activeShare.bytesServed += buf.length;
                const canContinue = res.write(buf);
                if (!canContinue) {
                    await new Promise<void>(resolve => {
                        const done = () => {
                            res.off("drain", done);
                            res.off("close", done);
                            res.off("error", done);
                            resolve();
                        };
                        res.once("drain", done);
                        res.once("close", done);
                        res.once("error", done);
                    });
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

async function resolveEntryShareView(
    share: ShareRecord,
    entryParam: string | null
): Promise<(ShareRecord & { entryRelPath?: string; }) | null> {
    if (!entryParam) return share;
    const relPath = normalizeRelZipPath(entryParam);
    if (!relPath) return null;
    const fileName = relPath.split("/").pop() || "archivo";

    if (share.folderPath) {
        const absPath = resolveFolderEntryAbsPath(share.folderPath, relPath);
        if (!absPath) return null;
        try {
            const st = await fs.promises.stat(absPath);
            if (!st.isFile()) return null;
            return {
                ...share,
                id: `${share.id}::${relPath}`,
                filename: fileName,
                size: st.size,
                mimeType: inferMimeType(fileName),
                filePath: absPath,
                folderPath: undefined,
                webFolderEntries: undefined,
                entryRelPath: relPath
            };
        } catch {
            return null;
        }
    }

    if (share.filePaths?.length) {
        const plan = await scanFilesForZip(share.filePaths).catch(() => null);
        const match = plan?.entries.find(e => e.relPath === relPath && e.absPath);
        if (!match?.absPath) return null;
        return {
            ...share,
            id: `${share.id}::${relPath}`,
            filename: fileName,
            size: match.size,
            mimeType: inferMimeType(fileName),
            filePath: match.absPath,
            folderPath: undefined,
            filePaths: undefined,
            webFolderEntries: undefined,
            entryRelPath: relPath
        };
    }

    if (share.webFolderEntries?.length) {
        const entry = share.webFolderEntries.find(e => e.relPath === relPath);
        if (!entry) return null;
        return {
            ...share,
            id: `${share.id}::${relPath}`,
            filename: fileName,
            size: entry.size,
            mimeType: inferMimeType(fileName),
            filePath: undefined,
            folderPath: undefined,
            webFolderEntries: undefined,
            entryRelPath: relPath
        };
    }

    if (share.filePath && ZIP_EXT_RE.test(share.filename)) {
        const detailed = await getOrBuildZipDetailed(share);
        const entry = detailed?.entries.find(e => !e.isDir && e.path === relPath);
        if (!entry) return null;
        return {
            ...share,
            id: `${share.id}::${relPath}`,
            filename: fileName,
            size: entry.size,
            mimeType: inferMimeType(fileName),
            filePath: undefined,
            folderPath: undefined,
            webFolderEntries: undefined,
            entryRelPath: relPath
        };
    }

    return null;
}

async function handleWatchRoute(req: http.IncomingMessage, res: http.ServerResponse, parsedUrl: URL) {
    if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "Content-Type": "text/plain" });
        res.end("Method Not Allowed");
        return;
    }

    const match = /^\/watch\/([A-Za-z0-9_-]{12,64})(?:\/.*)?$/.exec(parsedUrl.pathname);
    const share = match ? sharesByToken.get(match[1]) : undefined;

    const ua = String(req.headers["user-agent"] ?? "");
    if (CRAWLER_UA_RE.test(ua) && share && share.status === "active") {
        await sendCrawlerOpenGraph(req, res, share);
        return;
    }

    const avail = checkShareAvailability(share);
    if (!avail.ok) {
        res.writeHead(avail.code, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(avail.reason);
        return;
    }
    const activeShare = share!;

    if (!verifyShareAuth(req, parsedUrl, activeShare)) {
        sendPinLockedPage(req, res, activeShare);
        return;
    }

    const entryParam = parsedUrl.searchParams.get("entry");
    const targetShare = entryParam ? await resolveEntryShareView(activeShare, entryParam) : activeShare;
    if (!targetShare) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Archivo no encontrado dentro del enlace.");
        return;
    }

    const html = renderWatchPlayerHtml({
        token: activeShare.token,
        filename: targetShare.filename,
        size: targetShare.size,
        viewerKind: classifyViewerKind(targetShare.filename, Boolean(targetShare.folderPath || targetShare.filePaths?.length || targetShare.webFolderEntries?.length))
    });
    res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; media-src 'self' blob:; connect-src 'self' http://127.0.0.1:${RPC_BRIDGE_PORT}; img-src 'self' data: blob: https://image.tmdb.org; frame-src 'self' blob:; object-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store"
    });
    res.end(req.method === "HEAD" ? undefined : html);
}

async function handleAuthRoute(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
    const cors = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type"
    };
    if (req.method === "OPTIONS") {
        res.writeHead(204, cors);
        res.end();
        return;
    }
    if (req.method !== "POST") {
        res.writeHead(405, cors);
        res.end("Method Not Allowed");
        return;
    }

    const match = /^\/auth\/([A-Za-z0-9_-]{12,64})$/.exec(pathname);
    const share = match ? sharesByToken.get(match[1]) : undefined;
    const avail = checkShareAvailability(share);
    if (!avail.ok) {
        res.writeHead(avail.code, { ...cors, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: avail.reason }));
        return;
    }
    const activeShare = share!;

    const chunks: Buffer[] = [];
    let total = 0;
    for await (const c of req) {
        const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
        total += b.length;
        if (total > 4096) break;
        chunks.push(b);
    }

    let providedPin = "";
    try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        providedPin = String(body?.pin ?? "").trim();
    } catch {
        // invalid json
    }

    const expectedPin = activeShare.pin || "";
    const a = crypto.createHash("sha256").update(providedPin).digest();
    const b = crypto.createHash("sha256").update(expectedPin).digest();
    if (!expectedPin || !crypto.timingSafeEqual(a, b)) {
        res.writeHead(401, { ...cors, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "PIN incorrecto" }));
        return;
    }

    const authToken = computeShareAuthToken(activeShare);
    res.writeHead(200, {
        ...cors,
        "Content-Type": "application/json; charset=utf-8",
        "Set-Cookie": `dp2p_auth_${activeShare.token}=${encodeURIComponent(authToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`,
        "Cache-Control": "no-store"
    });
    res.end(JSON.stringify({ ok: true, auth: authToken }));
}

function extractLargestEmbeddedJpeg(filePath: string, maxReadBytes = 24 * 1024 * 1024): Promise<Buffer | null> {
    return (async () => {
        try {
            const stat = await fs.promises.stat(filePath);
            const len = Math.min(stat.size, maxReadBytes);
            const fh = await fs.promises.open(filePath, "r");
            try {
                const buf = Buffer.alloc(len);
                await fh.read(buf, 0, len, 0);
                let best: Buffer | null = null;
                let pos = 0;
                while (pos < buf.length - 4) {
                    const start = buf.indexOf(Buffer.from([0xff, 0xd8, 0xff]), pos);
                    if (start < 0) break;
                    const end = buf.indexOf(Buffer.from([0xff, 0xd9]), start + 3);
                    if (end < 0) break;
                    const sliceLen = end + 2 - start;
                    if (sliceLen >= 32 * 1024 && (!best || sliceLen > best.length)) {
                        best = buf.subarray(start, end + 2);
                    }
                    pos = end + 2;
                }
                return best;
            } finally {
                await fh.close();
            }
        } catch {
            return null;
        }
    })();
}

const zipManifestCache = new Map<string, ZipArchiveSummary>();
const zipDetailedCache = new Map<string, ZipDetailedArchive>();
const zipPostersCache = new Map<string, Record<string, { title: string; posterUrl: string | null; epInfo: string | null; }>>();

function getManifestFilePath(shareId: string): string {
    const dir = path.join(getDataDir(), "manifests");
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
    return path.join(dir, `${shareId}.json`);
}

function deleteZipManifest(shareId: string) {
    zipManifestCache.delete(shareId);
    zipDetailedCache.delete(shareId);
    zipPostersCache.delete(shareId);
    try {
        const fp = path.join(getDataDir(), "manifests", `${shareId}.json`);
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
    } catch { /* ignore */ }
}

async function getOrBuildZipDetailed(share: ShareRecord): Promise<ZipDetailedArchive | null> {
    if (!share.filePath) return null;
    const cached = zipDetailedCache.get(share.id);
    if (cached) return cached;
    const detailed = await inspectZipDetailed(share.filePath, 5000).catch(() => null);
    if (detailed) zipDetailedCache.set(share.id, detailed);
    return detailed;
}

async function getOrBuildZipManifest(share: ShareRecord): Promise<ZipArchiveSummary | null> {
    const mem = zipManifestCache.get(share.id);
    if (mem) return mem;

    const manifestPath = getManifestFilePath(share.id);
    try {
        if (fs.existsSync(manifestPath)) {
            const parsed = JSON.parse(await fs.promises.readFile(manifestPath, "utf8")) as ZipArchiveSummary;
            if (parsed && Array.isArray(parsed.entries)) {
                zipManifestCache.set(share.id, parsed);
                return parsed;
            }
        }
    } catch { /* rebuild */ }

    let summary: ZipArchiveSummary | null = null;
    if (share.folderPath) {
        const plan = await scanDirectoryForZip(share.folderPath).catch(() => null);
        if (plan) {
            summary = {
                totalFiles: plan.fileCount,
                totalUncompressed: plan.totalRawBytes,
                entries: plan.entries.slice(0, 5000).map(e => ({
                    path: e.relPath,
                    size: e.size,
                    compressedSize: e.size,
                    isDir: false
                }))
            };
        }
    } else if (share.filePaths?.length) {
        const plan = await scanFilesForZip(share.filePaths).catch(() => null);
        if (plan) {
            summary = {
                totalFiles: plan.fileCount,
                totalUncompressed: plan.totalRawBytes,
                entries: plan.entries.slice(0, 5000).map(e => ({
                    path: e.relPath,
                    size: e.size,
                    compressedSize: e.size,
                    isDir: false
                }))
            };
        }
    } else if (share.webFolderEntries) {
        summary = {
            totalFiles: share.webFolderEntries.length,
            totalUncompressed: share.webFolderEntries.reduce((a, b) => a + b.size, 0),
            entries: share.webFolderEntries.slice(0, 5000).map(e => ({
                path: e.relPath,
                size: e.size,
                compressedSize: e.size,
                isDir: false
            }))
        };
    } else if (share.filePath) {
        const detailed = await getOrBuildZipDetailed(share);
        if (detailed) {
            summary = {
                totalFiles: detailed.totalFiles,
                totalUncompressed: detailed.totalUncompressed,
                entries: detailed.entries.map(e => ({
                    path: e.path,
                    size: e.size,
                    compressedSize: e.compressedSize,
                    isDir: e.isDir
                }))
            };
        }
    }

    if (summary) {
        zipManifestCache.set(share.id, summary);
        try {
            await fs.promises.writeFile(manifestPath, JSON.stringify(summary), "utf8");
        } catch { /* non-fatal */ }
    }
    return summary;
}

async function handlePreviewRoute(req: http.IncomingMessage, res: http.ServerResponse, parsedUrl: URL) {
    const cors = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type"
    };
    if (req.method === "OPTIONS") {
        res.writeHead(204, cors);
        res.end();
        return;
    }

    const match = /^\/preview\/([A-Za-z0-9_-]{12,64})$/.exec(parsedUrl.pathname);
    const share = match ? sharesByToken.get(match[1]) : undefined;
    const avail = checkShareAvailability(share);
    if (!avail.ok) {
        res.writeHead(avail.code, { ...cors, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: avail.reason }));
        return;
    }
    const activeShare = share!;

    if (!verifyShareAuth(req, parsedUrl, activeShare)) {
        res.writeHead(401, { ...cors, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "PIN required", locked: true }));
        return;
    }

    const kind = parsedUrl.searchParams.get("kind") || "";
    const authSuffix = activeShare.pin ? `&auth=${encodeURIComponent(computeShareAuthToken(activeShare))}` : "";

    if (kind === "zip") {
        const summary = await getOrBuildZipManifest(activeShare);
        if (!summary) {
            res.writeHead(404, { ...cors, "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Vista previa ZIP no disponible" }));
            return;
        }
        res.writeHead(200, { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, max-age=300" });
        res.end(JSON.stringify(summary));
        return;
    }

    if (kind === "posters") {
        const cached = zipPostersCache.get(activeShare.id);
        if (cached) {
            res.writeHead(200, { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, max-age=300" });
            res.end(JSON.stringify({ posters: cached }));
            return;
        }
        const summary = await getOrBuildZipManifest(activeShare);
        const videoEntries = (summary?.entries || [])
            .filter(e => !e.isDir && VIDEO_EXT_RE.test(e.path))
            .slice(0, 60);
        const posters: Record<string, { title: string; posterUrl: string | null; epInfo: string | null; }> = {};
        let cursor = 0;
        const worker = async () => {
            while (cursor < videoEntries.length) {
                const idx = cursor++;
                const entry = videoEntries[idx];
                const base = entry.path.split("/").pop() || entry.path;
                const info = await lookupTmdbForFilename(base).catch(() => null);
                posters[entry.path] = {
                    title: info?.title || base,
                    posterUrl: info?.posterUrl || null,
                    epInfo: info?.epInfo || null
                };
            }
        };
        await Promise.all(Array.from({ length: Math.min(4, videoEntries.length) }, () => worker()));
        zipPostersCache.set(activeShare.id, posters);
        res.writeHead(200, { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, max-age=300" });
        res.end(JSON.stringify({ posters }));
        return;
    }

    if (kind === "text") {
        const MAX_TEXT_PREVIEW = 512 * 1024;
        let textBuf: Buffer = Buffer.alloc(0);
        if (activeShare.filePath) {
            const fh = await fs.promises.open(activeShare.filePath, "r").catch(() => null);
            if (fh) {
                try {
                    const toRead = Math.min(MAX_TEXT_PREVIEW, activeShare.size);
                    const b = Buffer.alloc(toRead);
                    const { bytesRead } = await fh.read(b, 0, toRead, 0);
                    textBuf = b.subarray(0, bytesRead);
                } finally {
                    await fh.close();
                }
            }
        } else if (activeShare.size > 0) {
            const toRead = Math.min(MAX_TEXT_PREVIEW, activeShare.size);
            textBuf = await requestBridgeChunk(activeShare.id, 0, toRead).catch(() => Buffer.alloc(0));
        }
        res.writeHead(200, { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({
            content: textBuf.toString("utf8"),
            truncated: activeShare.size > MAX_TEXT_PREVIEW,
            totalBytes: activeShare.size,
            ext: path.extname(activeShare.filename).toLowerCase()
        }));
        return;
    }

    if (kind === "image" || kind === "cover") {
        if (kind === "image" && IMAGE_EXT_RE.test(activeShare.filename)) {
            res.writeHead(302, {
                Location: `/dl/${activeShare.token}/${encodeURIComponent(activeShare.filename)}?inline=1${authSuffix}`
            });
            res.end();
            return;
        }

        if (kind === "image" && activeShare.filePath && RAW_IMAGE_EXT_RE.test(activeShare.filename)) {
            const embedded = await extractLargestEmbeddedJpeg(activeShare.filePath);
            if (embedded) {
                res.writeHead(200, {
                    ...cors,
                    "Content-Type": "image/jpeg",
                    "Content-Length": embedded.length,
                    "Cache-Control": "no-store"
                });
                res.end(req.method === "HEAD" ? undefined : embedded);
                return;
            }
        }

        const ffmpeg = await findMediaBinary("ffmpeg");
        if (!ffmpeg || !localPort) {
            res.writeHead(404, cors);
            res.end();
            return;
        }

        const src = getShareMediaSource(activeShare, localPort, SERVER_SECRET);
        const args = kind === "cover"
            ? ["-hide_banner", "-v", "error", "-i", src, "-an", "-map", "0:v:0", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"]
            : ["-hide_banner", "-v", "error", "-i", src, "-frames:v", "1", "-q:v", "2", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"];

        const imgBuf = await new Promise<Buffer | null>(resolve => {
            execFile(ffmpeg, args, { encoding: "buffer", timeout: 10000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
                if (err || !stdout || stdout.length < 64) resolve(null);
                else resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
            });
        });
        if (!imgBuf) {
            res.writeHead(404, cors);
            res.end();
            return;
        }
        res.writeHead(200, {
            ...cors,
            "Content-Type": "image/jpeg",
            "Content-Length": imgBuf.length,
            "Cache-Control": "no-store"
        });
        res.end(req.method === "HEAD" ? undefined : imgBuf);
        return;
    }

    res.writeHead(400, { ...cors, "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Unsupported preview kind" }));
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
        const avail = checkShareAvailability(share);
        if (!avail.ok || !localPort) {
            res.writeHead(avail.ok ? 404 : avail.code, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: avail.ok ? "Not found" : avail.reason }));
            return;
        }
        const activeShare = share!;
        if (!verifyShareAuth(req, parsed, activeShare)) {
            res.writeHead(401, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "PIN required", locked: true }));
            return;
        }

        const entryParam = parsed.searchParams.get("entry");
        const targetShare = entryParam ? await resolveEntryShareView(activeShare, entryParam) : activeShare;
        if (!targetShare) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Archivo no encontrado" }));
            return;
        }

        const viewerKind = classifyViewerKind(
            targetShare.filename,
            Boolean(targetShare.folderPath || targetShare.filePaths?.length || targetShare.webFolderEntries?.length)
        );
        if (viewerKind !== "video" && viewerKind !== "audio") {
            res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            res.end(JSON.stringify({
                viewerKind,
                duration: 0,
                directPlayable: true,
                audioTracks: [],
                subtitleTracks: [],
                chapters: [],
                tmdb: null
            }));
            return;
        }

        const fastMode = parsed.searchParams.get("fast") === "1";
        const tmdbPromise = fastMode
            ? Promise.resolve(null)
            : Promise.race([
                lookupTmdbForFilename(targetShare.filename).catch(() => null),
                new Promise<null>(resolve => setTimeout(() => resolve(null), 900))
            ]);
        const [meta, tmdb] = await Promise.all([
            probeMediaMeta(targetShare, localPort, SERVER_SECRET),
            tmdbPromise
        ]);
        const subQsParts: string[] = [];
        if (activeShare.pin) subQsParts.push(`auth=${encodeURIComponent(computeShareAuthToken(activeShare))}`);
        if (entryParam) subQsParts.push(`entry=${encodeURIComponent(entryParam)}`);
        const authQs = subQsParts.length ? `?${subQsParts.join("&")}` : "";
        if (!meta) {
            const ext = path.extname(targetShare.filename).toLowerCase();
            const fallbackDirectPlayable = ext === ".mp4" || ext === ".m4v" || ext === ".webm" || ext === ".ogv";
            res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            res.end(JSON.stringify({ viewerKind, duration: 0, directPlayable: fallbackDirectPlayable, audioTracks: [], subtitleTracks: [], chapters: [], tmdb }));
            return;
        }
        res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, max-age=300" });
        res.end(JSON.stringify({
            ...meta,
            viewerKind,
            tmdb,
            subtitleTracks: meta.subtitleTracks.map(t => ({
                ...t,
                url: `/sub/${activeShare.token}/${t.index}.vtt${authQs}`
            }))
        }));
        return;
    }

    const streamMatch = /^\/stream\/([A-Za-z0-9_-]{12,64})$/.exec(parsed.pathname);
    if (streamMatch) {
        const share = sharesByToken.get(streamMatch[1]);
        const avail = checkShareAvailability(share);
        if (!avail.ok || !localPort) {
            res.writeHead(avail.ok ? 404 : avail.code, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end(avail.ok ? "No disponible" : avail.reason);
            return;
        }
        const activeShare = share!;
        if (!verifyShareAuth(req, parsed, activeShare)) {
            res.writeHead(401, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("PIN required");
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
        const qualityRaw = parsed.searchParams.get("q") || "orig";
        const quality = qualityRaw === "1080p" || qualityRaw === "720p" || qualityRaw === "480p" ? qualityRaw : "orig";
        const audioOnly = parsed.searchParams.get("audioOnly") === "1";

        const entryParam = parsed.searchParams.get("entry");
        const targetShare = entryParam ? await resolveEntryShareView(activeShare, entryParam) : activeShare;
        if (!targetShare) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("Archivo no encontrado.");
            return;
        }

        const meta = await probeMediaMeta(targetShare, localPort, SERVER_SECRET).catch(() => null);
        const copyVideo = !compat && quality === "orig" && canCopyVideoForMp4Remux(meta?.videoCodec);
        const selectedAudio = meta?.audioTracks?.find(t => t.index === audioIdx);
        const copyAudio = canCopyAudioForMp4Remux(selectedAudio?.codec);
        const sourceInput = getShareMediaSource(targetShare, localPort, SERVER_SECRET);

        const qPreset = quality === "480p"
            ? { h: 480, br: "1500k", max: "1800k", buf: "3000k", crf: "23" }
            : quality === "720p"
                ? { h: 720, br: "4M", max: "4800k", buf: "8M", crf: "21" }
                : quality === "1080p"
                    ? { h: 1080, br: "8M", max: "9500k", buf: "16M", crf: "19" }
                    : null;

        const buildStreamArgs = (encoder: "h264_nvenc" | "h264_amf" | "h264_qsv" | "libx264") => {
            const args: string[] = [
                "-hide_banner", "-v", "error",
                "-fflags", "+genpts+discardcorrupt",
                "-probesize", "1000000",
                "-analyzeduration", "1000000"
            ];
            if (startSec > 0) {
                if (copyVideo && !audioOnly) {
                    args.push("-noaccurate_seek");
                }
                args.push("-ss", startSec.toFixed(2));
            }
            args.push("-i", sourceInput);

            if (audioOnly) {
                args.push("-vn", "-map", `0:a:${audioIdx}?`, "-sn", "-dn");
                args.push("-c:a", "aac", "-ac", "2", "-ar", "48000", "-b:a", "320k", "-af", "aresample=async=1:first_pts=0");
            } else {
                args.push("-map", "0:v:0", "-map", `0:a:${audioIdx}?`, "-sn", "-dn");
                if (copyVideo) {
                    args.push(...getVideoMuxArgs(meta?.videoCodec));
                } else {
                    if (qPreset) {
                        args.push("-vf", `scale=-2:'trunc(min(${qPreset.h},ih)/2)*2'`);
                    }
                    if (encoder === "h264_nvenc") {
                        args.push("-c:v", "h264_nvenc", "-preset", "p4");
                        if (qPreset) args.push("-rc", "vbr", "-b:v", qPreset.br, "-maxrate", qPreset.max, "-bufsize", qPreset.buf);
                        else args.push("-rc", "vbr", "-cq", "18");
                        args.push("-pix_fmt", "yuv420p");
                    } else if (encoder === "h264_amf") {
                        args.push("-c:v", "h264_amf", "-quality", "balanced");
                        if (qPreset) args.push("-rc", "vbr_peak", "-b:v", qPreset.br, "-maxrate", qPreset.max, "-bufsize", qPreset.buf);
                        else args.push("-rc", "cqp", "-qp_i", "18", "-qp_p", "18");
                        args.push("-pix_fmt", "yuv420p");
                    } else if (encoder === "h264_qsv") {
                        args.push("-c:v", "h264_qsv", "-preset", "faster");
                        if (qPreset) args.push("-b:v", qPreset.br, "-maxrate", qPreset.max, "-bufsize", qPreset.buf);
                        else args.push("-global_quality", "18");
                        args.push("-pix_fmt", "yuv420p");
                    } else {
                        args.push("-c:v", "libx264", "-preset", qPreset ? "veryfast" : "fast", "-crf", qPreset ? qPreset.crf : "17", "-pix_fmt", "yuv420p");
                        if (qPreset) args.push("-maxrate", qPreset.max, "-bufsize", qPreset.buf);
                    }
                }
                if (copyAudio) {
                    args.push("-c:a", "copy");
                } else {
                    args.push("-c:a", "aac", "-ac", "2", "-ar", "48000", "-b:a", "256k", "-af", "aresample=async=1:first_pts=0");
                }
            }
            args.push(
                "-avoid_negative_ts", "make_zero",
                "-muxdelay", "0",
                "-muxpreload", "0",
                "-max_muxing_queue_size", "1024",
                "-flush_packets", "1",
                "-frag_duration", "500000",
                "-movflags", "frag_keyframe+empty_moov+default_base_moof",
                "-f", "mp4",
                "pipe:1"
            );
            return args;
        };

        const initialEncoder = (copyVideo || audioOnly) ? "libx264" : await probeBestH264Encoder();
        let activeProc: ChildProcess | null = null;
        let clientClosed = false;
        const cleanupProc = () => {
            clientClosed = true;
            if (activeProc && !activeProc.killed) {
                activeFfmpegProcs.delete(activeProc);
                try { activeProc.kill("SIGKILL"); } catch { /* ignore */ }
            }
        };
        res.on("close", cleanupProc);

        const spawnStreamAttempt = (encoder: "h264_nvenc" | "h264_amf" | "h264_qsv" | "libx264", allowCpuFallback: boolean) => {
            if (clientClosed || res.destroyed) return;
            const args = buildStreamArgs(encoder);
            const proc = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
            activeProc = proc;
            activeFfmpegProcs.add(proc);

            let sentHeaders = false;
            let stderrText = "";
            let handledEnd = false;

            proc.stderr?.on("data", c => {
                if (stderrText.length < 4096) stderrText += Buffer.from(c).toString("utf8");
            });

            proc.stdout?.on("data", chunk => {
                if (clientClosed || res.destroyed) return;
                if (!sentHeaders) {
                    sentHeaders = true;
                    res.writeHead(200, {
                        ...corsHeaders,
                        "Content-Type": audioOnly ? "audio/mp4" : "video/mp4",
                        "Cache-Control": "no-store",
                        "X-Accel-Buffering": "no"
                    });
                    res.socket?.setNoDelay(true);
                }
                activeShare.bytesServed += chunk.length;
                res.write(chunk);
            });

            proc.stdout?.on("end", () => {
                if (sentHeaders && !res.writableEnded && !res.destroyed) {
                    res.end();
                }
            });

            const onFailureBeforeHeaders = (reason: string) => {
                if (handledEnd || clientClosed || res.destroyed) return;
                handledEnd = true;
                activeFfmpegProcs.delete(proc);
                if (activeProc === proc) activeProc = null;

                if (!sentHeaders) {
                    const detail = stderrText.trim() || reason;
                    console.warn(`[DiscordP2P Stream] ${encoder} fallo (${activeShare.filename}): ${detail}`);
                    if (allowCpuFallback && !copyVideo && !audioOnly && encoder !== "libx264") {
                        spawnStreamAttempt("libx264", false);
                        return;
                    }
                    if (!res.headersSent) {
                        res.writeHead(500, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
                        res.end(`Error de transcodificación: ${detail.slice(0, 300)}`);
                    }
                } else if (!res.writableEnded && !res.destroyed) {
                    res.end();
                }
            };

            proc.once("error", err => onFailureBeforeHeaders(err?.message || "spawn error"));
            proc.once("exit", (code, sig) => {
                activeFfmpegProcs.delete(proc);
                if (activeProc === proc) activeProc = null;
                if (!sentHeaders && (code !== 0 || sig)) {
                    onFailureBeforeHeaders(`exit ${code ?? sig ?? "?"}`);
                } else if (sentHeaders && !res.writableEnded && !res.destroyed) {
                    res.end();
                }
            });
        };

        spawnStreamAttempt(initialEncoder, true);
        return;
    }

    res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain" });
    res.end("Not found");
}

async function handleSubtitleRoute(req: http.IncomingMessage, res: http.ServerResponse, parsedUrl: URL) {
    const pathname = parsedUrl.pathname;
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

    const osMatch = /^\/osubs\/([A-Za-z0-9_-]{12,64})$/.exec(pathname);
    if (osMatch) {
        const share = sharesByToken.get(osMatch[1]);
        const avail = checkShareAvailability(share);
        if (!avail.ok) {
            res.writeHead(avail.code, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ tracks: [] }));
            return;
        }
        const activeShare = share!;
        if (!verifyShareAuth(req, parsedUrl, activeShare)) {
            res.writeHead(401, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "PIN required", locked: true }));
            return;
        }
        const entryParam = parsedUrl.searchParams.get("entry");
        const targetShare = entryParam ? await resolveEntryShareView(activeShare, entryParam) : activeShare;
        if (!targetShare) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ tracks: [] }));
            return;
        }
        const qsParts: string[] = [];
        if (activeShare.pin) qsParts.push(`auth=${encodeURIComponent(computeShareAuthToken(activeShare))}`);
        if (entryParam) qsParts.push(`entry=${encodeURIComponent(entryParam)}`);
        const authQs = qsParts.length ? `?${qsParts.join("&")}` : "";
        const tracks = await fetchOpenSubtitlesForShare(targetShare).catch(() => []);
        res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, max-age=600" });
        res.end(JSON.stringify({
            tracks: tracks.map(t => ({
                ...t,
                url: `${t.url}${authQs}`
            }))
        }));
        return;
    }

    const listMatch = /^\/subs\/([A-Za-z0-9_-]{12,64})$/.exec(pathname);
    if (listMatch) {
        const share = sharesByToken.get(listMatch[1]);
        const avail = checkShareAvailability(share);
        if (!avail.ok || !localPort) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ tracks: [] }));
            return;
        }
        const activeShare = share!;
        if (!verifyShareAuth(req, parsedUrl, activeShare)) {
            res.writeHead(401, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "PIN required", locked: true }));
            return;
        }
        const authQs = activeShare.pin ? `?auth=${encodeURIComponent(computeShareAuthToken(activeShare))}` : "";
        const tracks = await probeSubtitleTracks(activeShare, localPort, SERVER_SECRET);
        res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({
            tracks: tracks.map(t => ({
                ...t,
                url: `/sub/${activeShare.token}/${t.index}.vtt${authQs}`
            }))
        }));
        return;
    }

    const osVttMatch = /^\/sub\/([A-Za-z0-9_-]{12,64})\/(os_[A-Za-z0-9_-]+)\.vtt$/.exec(pathname);
    if (osVttMatch) {
        const token = osVttMatch[1];
        const subId = osVttMatch[2];
        const share = sharesByToken.get(token);
        const avail = checkShareAvailability(share);
        if (!avail.ok) {
            res.writeHead(avail.code, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end(avail.reason);
            return;
        }
        const activeShare = share!;
        if (!verifyShareAuth(req, parsedUrl, activeShare)) {
            res.writeHead(401, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("PIN required");
            return;
        }
        const entryParam = parsedUrl.searchParams.get("entry");
        const targetShare = entryParam ? await resolveEntryShareView(activeShare, entryParam) : activeShare;
        const vtt = targetShare ? await fetchOpenSubtitleVtt(targetShare, subId).catch(() => null) : null;
        if (!vtt) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("No se pudo descargar el subtítulo de OpenSubtitles.");
            return;
        }
        res.writeHead(200, {
            ...corsHeaders,
            "Content-Type": "text/vtt; charset=utf-8",
            "Content-Length": vtt.length,
            "Cache-Control": "private, max-age=600"
        });
        res.end(req.method === "HEAD" ? undefined : vtt);
        return;
    }

    const trackMatch = /^\/sub\/([A-Za-z0-9_-]{12,64})\/(\d+)\.vtt$/.exec(pathname);
    if (trackMatch) {
        const token = trackMatch[1];
        const subIndex = Number(trackMatch[2]);
        const share = sharesByToken.get(token);
        const avail = checkShareAvailability(share);
        if (!avail.ok || !localPort) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("Subtítulo no encontrado.");
            return;
        }
        const activeShare = share!;
        if (!verifyShareAuth(req, parsedUrl, activeShare)) {
            res.writeHead(401, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("PIN required");
            return;
        }

        const entryParam = parsedUrl.searchParams.get("entry");
        const targetShare = entryParam ? await resolveEntryShareView(activeShare, entryParam) : activeShare;
        const vtt = targetShare ? await extractSubtitleVtt(targetShare, subIndex, localPort, SERVER_SECRET).catch(() => null) : null;
        if (!vtt) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("No se pudo extraer la pista de subtítulos.");
            return;
        }

        res.writeHead(200, {
            ...corsHeaders,
            "Content-Type": "text/vtt; charset=utf-8",
            "Content-Length": vtt.length,
            "Cache-Control": "private, max-age=600"
        });
        res.end(req.method === "HEAD" ? undefined : vtt);
        return;
    }

    res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain" });
    res.end("Not found");
}

function normalizeRelZipPath(raw: string): string | null {
    const cleaned = String(raw || "").replace(/\\/g, "/").replace(/^\/+/, "").trim();
    if (!cleaned || cleaned.includes("\0")) return null;
    const parts = cleaned.split("/");
    if (parts.some(p => !p || p === "." || p === "..")) return null;
    return parts.join("/");
}

function resolveFolderEntryAbsPath(folderPath: string, relPath: string): string | null {
    const resolvedRoot = path.resolve(folderPath);
    const rootName = path.basename(resolvedRoot) || "carpeta";
    const prefix = `${rootName}/`;
    const subRel = relPath.startsWith(prefix) ? relPath.slice(prefix.length) : relPath;
    if (!subRel) return null;
    const abs = path.resolve(resolvedRoot, ...subRel.split("/"));
    const rootWithSep = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;
    if (!abs.startsWith(rootWithSep)) return null;
    return abs;
}

async function handleDownloadEntryRoute(req: http.IncomingMessage, res: http.ServerResponse, parsedUrl: URL) {
    const corsHeaders = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Range, Content-Type",
        "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, Content-Disposition"
    };
    if (req.method === "OPTIONS") {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { ...corsHeaders, "Content-Type": "text/plain" });
        res.end("Method Not Allowed");
        return;
    }

    const match = /^\/dl-entry\/([A-Za-z0-9_-]{12,64})$/.exec(parsedUrl.pathname);
    const share = match ? sharesByToken.get(match[1]) : undefined;
    const avail = checkShareAvailability(share);
    if (!avail.ok) {
        res.writeHead(avail.code, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
        res.end(avail.reason);
        return;
    }
    const activeShare = share!;

    if (!verifyShareAuth(req, parsedUrl, activeShare)) {
        res.writeHead(401, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
        res.end("PIN required");
        return;
    }

    const relPath = normalizeRelZipPath(parsedUrl.searchParams.get("path") || "");
    if (!relPath) {
        res.writeHead(400, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
        res.end("Ruta de archivo inválida.");
        return;
    }

    const fileName = relPath.split("/").pop() || "archivo";
    const rawMime = inferMimeType(fileName);
    const encodedName = encodeURIComponent(fileName).replace(/['()]/g, escape).replace(/\*/g, "%2A");
    const asciiFallback = fileName.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "'");
    const isInline = parsedUrl.searchParams.get("inline") === "1"
        && /^(video|audio|image|text)\/|application\/pdf/i.test(rawMime);
    const baseHeaders: Record<string, string | number> = {
        ...corsHeaders,
        "Content-Type": rawMime,
        "Content-Disposition": `${isInline ? "inline" : "attachment"}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
    };

    const onEntryDone = () => {
        activeShare.activeDownloaders = Math.max(0, activeShare.activeDownloaders - 1);
    };

    if (activeShare.folderPath) {
        const absPath = resolveFolderEntryAbsPath(activeShare.folderPath, relPath);
        if (!absPath) {
            res.writeHead(403, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("Ruta no permitida.");
            return;
        }
        let stat: fs.Stats;
        try {
            stat = await fs.promises.stat(absPath);
            if (!stat.isFile()) throw new Error("Not a file");
        } catch {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("Archivo no encontrado.");
            return;
        }
        const totalSize = stat.size;
        if (totalSize === 0) {
            res.writeHead(200, { ...baseHeaders, "Accept-Ranges": "bytes", "Content-Length": 0 });
            res.end();
            return;
        }
        const range = parseByteRange(req.headers.range, totalSize);
        if (range.invalid) {
            res.writeHead(416, { "Content-Range": `bytes */${totalSize}` });
            res.end();
            return;
        }
        const headers: Record<string, string | number> = {
            ...baseHeaders,
            "Accept-Ranges": "bytes",
            "Content-Length": range.end - range.start + 1
        };
        if (range.partial) headers["Content-Range"] = `bytes ${range.start}-${range.end}/${totalSize}`;
        res.writeHead(range.partial ? 206 : 200, headers);
        if (req.method === "HEAD") { res.end(); return; }

        activeShare.activeDownloaders++;
        let done = false;
        const finishOnce = () => { if (!done) { done = true; onEntryDone(); } };
        res.socket?.setNoDelay(true);
        const stream = fs.createReadStream(absPath, { start: range.start, end: range.end, highWaterMark: 256 * 1024 });
        stream.on("data", c => { activeShare.bytesServed += c.length; });
        stream.on("error", () => { finishOnce(); if (!res.headersSent) res.writeHead(500); res.destroy(); });
        res.on("close", () => { stream.destroy(); finishOnce(); });
        stream.on("end", finishOnce);
        stream.pipe(res);
        return;
    }

    if (activeShare.filePaths?.length) {
        const plan = await scanFilesForZip(activeShare.filePaths).catch(() => null);
        const match = plan?.entries.find(e => e.relPath === relPath && e.absPath);
        if (!match?.absPath) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("Archivo no encontrado.");
            return;
        }
        const absPath = match.absPath;
        const totalSize = match.size;
        if (totalSize === 0) {
            res.writeHead(200, { ...baseHeaders, "Accept-Ranges": "bytes", "Content-Length": 0 });
            res.end();
            return;
        }
        const range = parseByteRange(req.headers.range, totalSize);
        if (range.invalid) {
            res.writeHead(416, { "Content-Range": `bytes */${totalSize}` });
            res.end();
            return;
        }
        const headers: Record<string, string | number> = {
            ...baseHeaders,
            "Accept-Ranges": "bytes",
            "Content-Length": range.end - range.start + 1
        };
        if (range.partial) headers["Content-Range"] = `bytes ${range.start}-${range.end}/${totalSize}`;
        res.writeHead(range.partial ? 206 : 200, headers);
        if (req.method === "HEAD") { res.end(); return; }

        activeShare.activeDownloaders++;
        let done = false;
        const finishOnce = () => { if (!done) { done = true; onEntryDone(); } };
        res.socket?.setNoDelay(true);
        const stream = fs.createReadStream(absPath, { start: range.start, end: range.end, highWaterMark: 256 * 1024 });
        stream.on("data", c => { activeShare.bytesServed += c.length; });
        stream.on("error", () => { finishOnce(); if (!res.headersSent) res.writeHead(500); res.destroy(); });
        res.on("close", () => { stream.destroy(); finishOnce(); });
        stream.on("end", finishOnce);
        stream.pipe(res);
        return;
    }

    if (activeShare.webFolderEntries?.length) {
        const entry = activeShare.webFolderEntries.find(e => e.relPath === relPath);
        if (!entry) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("Archivo no encontrado.");
            return;
        }
        const totalSize = entry.size;
        if (totalSize === 0) {
            res.writeHead(200, { ...baseHeaders, "Accept-Ranges": "bytes", "Content-Length": 0 });
            res.end();
            return;
        }
        const range = parseByteRange(req.headers.range, totalSize);
        if (range.invalid) {
            res.writeHead(416, { "Content-Range": `bytes */${totalSize}` });
            res.end();
            return;
        }
        const headers: Record<string, string | number> = {
            ...baseHeaders,
            "Accept-Ranges": "bytes",
            "Content-Length": range.end - range.start + 1
        };
        if (range.partial) headers["Content-Range"] = `bytes ${range.start}-${range.end}/${totalSize}`;
        res.writeHead(range.partial ? 206 : 200, headers);
        if (req.method === "HEAD") { res.end(); return; }

        activeShare.activeDownloaders++;
        let done = false;
        let closed = false;
        const finishOnce = () => { if (!done) { done = true; onEntryDone(); } };
        res.on("close", () => { closed = true; finishOnce(); });

        try {
            let offset = range.start;
            while (offset <= range.end && !closed && !res.destroyed) {
                const chunkEnd = Math.min(offset + BRIDGE_CHUNK_SIZE, range.end + 1);
                const buf = await requestBridgeChunk(activeShare.id, offset, chunkEnd, entry.shareEntryIndex);
                if (closed || res.destroyed || buf.length === 0) break;
                activeShare.bytesServed += buf.length;
                if (!res.write(buf)) {
                    await new Promise<void>(resolve => {
                        const onReady = () => {
                            res.off("drain", onReady);
                            res.off("close", onReady);
                            res.off("error", onReady);
                            resolve();
                        };
                        res.once("drain", onReady);
                        res.once("close", onReady);
                        res.once("error", onReady);
                    });
                }
                offset += buf.length;
            }
            if (!closed && !res.destroyed) res.end();
        } catch {
            if (!res.destroyed) res.destroy();
        } finally {
            finishOnce();
        }
        return;
    }

    if (activeShare.filePath) {
        const detailed = await getOrBuildZipDetailed(activeShare);
        const entry = detailed?.entries.find(e => !e.isDir && e.path === relPath);
        if (!entry) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("Archivo no encontrado dentro del ZIP.");
            return;
        }
        let rangeReq: { start: number; end: number; } | undefined;
        let isPartial = false;
        if (entry.method === 0 && entry.size > 0 && req.headers.range) {
            const parsedRange = parseByteRange(req.headers.range, entry.size);
            if (parsedRange.invalid) {
                res.writeHead(416, { "Content-Range": `bytes */${entry.size}` });
                res.end();
                return;
            }
            rangeReq = { start: parsedRange.start, end: parsedRange.end };
            isPartial = parsedRange.partial;
        }
        const opened = await openZipEntryStream(activeShare.filePath, entry, rangeReq);
        if (!opened) {
            res.writeHead(415, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("Método de compresión ZIP no soportado para extracción directa.");
            return;
        }
        const headers: Record<string, string | number> = {
            ...baseHeaders,
            "Accept-Ranges": opened.supportsRange ? "bytes" : "none",
            "Content-Length": opened.contentLength
        };
        if (isPartial && opened.supportsRange) {
            headers["Content-Range"] = `bytes ${opened.rangeStart}-${opened.rangeEnd}/${entry.size}`;
        }
        res.writeHead(isPartial && opened.supportsRange ? 206 : 200, headers);
        if (req.method === "HEAD") {
            opened.stream.destroy();
            res.end();
            return;
        }
        activeShare.activeDownloaders++;
        let done = false;
        const finishOnce = () => { if (!done) { done = true; onEntryDone(); } };
        res.socket?.setNoDelay(true);
        opened.stream.on("data", c => { activeShare.bytesServed += c.length; });
        opened.stream.on("error", () => { finishOnce(); res.destroy(); });
        res.on("close", () => { opened.stream.destroy(); finishOnce(); });
        opened.stream.on("end", finishOnce);
        opened.stream.pipe(res);
        return;
    }

    res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
    res.end("Archivo no disponible.");
}

async function handleDownloadSelectiveZipRoute(req: http.IncomingMessage, res: http.ServerResponse, parsedUrl: URL) {
    const corsHeaders = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Expose-Headers": "Content-Disposition, Content-Length"
    };
    if (req.method === "OPTIONS") {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
    }
    if (req.method !== "POST") {
        res.writeHead(405, { ...corsHeaders, "Content-Type": "text/plain" });
        res.end("Method Not Allowed");
        return;
    }

    const match = /^\/dl-zip\/([A-Za-z0-9_-]{12,64})$/.exec(parsedUrl.pathname);
    const share = match ? sharesByToken.get(match[1]) : undefined;
    const avail = checkShareAvailability(share);
    if (!avail.ok) {
        res.writeHead(avail.code, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
        res.end(avail.reason);
        return;
    }
    const activeShare = share!;

    if (!verifyShareAuth(req, parsedUrl, activeShare)) {
        res.writeHead(401, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
        res.end("PIN required");
        return;
    }

    const bodyChunks: Buffer[] = [];
    let bodyBytes = 0;
    for await (const chunk of req) {
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bodyBytes += b.length;
        if (bodyBytes > 2 * 1024 * 1024) {
            res.writeHead(413, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("Selección demasiado grande.");
            return;
        }
        bodyChunks.push(b);
    }
    const rawBody = Buffer.concat(bodyChunks).toString("utf8");
    let rawPaths: unknown = [];
    const ct = String(req.headers["content-type"] || "").toLowerCase();
    try {
        if (ct.includes("application/json")) {
            const parsed = JSON.parse(rawBody);
            rawPaths = parsed?.paths;
        } else {
            const params = new URLSearchParams(rawBody);
            const pVal = params.get("paths");
            if (pVal) rawPaths = JSON.parse(pVal);
        }
    } catch {
        rawPaths = [];
    }

    const selectedSet = new Set<string>();
    if (Array.isArray(rawPaths)) {
        for (const p of rawPaths) {
            const norm = normalizeRelZipPath(String(p || ""));
            if (norm) selectedSet.add(norm);
        }
    }
    if (selectedSet.size === 0) {
        res.writeHead(400, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
        res.end("Selecciona al menos un archivo.");
        return;
    }

    const baseZipName = activeShare.filename.replace(/\.zip$/i, "") || "archivos";
    const dlName = `${baseZipName}-seleccion.zip`;
    const encodedName = encodeURIComponent(dlName).replace(/['()]/g, escape).replace(/\*/g, "%2A");
    const asciiFallback = dlName.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "'");

    let zipResult: { stream: NodeJS.ReadableStream; totalZipBytes: number; } | null = null;
    if (activeShare.folderPath) {
        const plan = await scanDirectoryForZip(activeShare.folderPath).catch(() => null);
        if (!plan) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("Carpeta no disponible.");
            return;
        }
        const filtered = plan.entries.filter(e => selectedSet.has(e.relPath));
        if (filtered.length === 0) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("Ningún archivo seleccionado coincide.");
            return;
        }
        zipResult = createZipArchiveStream(filtered, undefined, n => { activeShare.bytesServed += n; });
    } else if (activeShare.filePaths?.length) {
        const plan = await scanFilesForZip(activeShare.filePaths).catch(() => null);
        if (!plan) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("Archivos no disponibles.");
            return;
        }
        const filtered = plan.entries.filter(e => selectedSet.has(e.relPath));
        if (filtered.length === 0) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("Ningún archivo seleccionado coincide.");
            return;
        }
        zipResult = createZipArchiveStream(filtered, undefined, n => { activeShare.bytesServed += n; });
    } else if (activeShare.webFolderEntries?.length) {
        const filtered = activeShare.webFolderEntries.filter(e => selectedSet.has(e.relPath));
        if (filtered.length === 0) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("Ningún archivo seleccionado coincide.");
            return;
        }
        zipResult = createZipArchiveStream(
            filtered,
            (entryIdx, start, end) => requestBridgeChunk(activeShare.id, start, end, entryIdx),
            n => { activeShare.bytesServed += n; }
        );
    } else if (activeShare.filePath) {
        const detailed = await getOrBuildZipDetailed(activeShare);
        const filtered = detailed?.entries.filter(e => !e.isDir && selectedSet.has(e.path)) || [];
        if (filtered.length === 0) {
            res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
            res.end("Ningún archivo seleccionado coincide.");
            return;
        }
        const byPath = new Map(filtered.map(e => [e.path, e]));
        const fp = activeShare.filePath;
        zipResult = createZipArchiveStream(
            filtered.map(e => ({ relPath: e.path, size: e.size, mtimeMs: Date.now() })),
            undefined,
            n => { activeShare.bytesServed += n; },
            async srcEntry => {
                const detail = byPath.get(srcEntry.relPath);
                if (!detail) return null;
                const opened = await openZipEntryStream(fp, detail);
                return opened ? opened.stream : null;
            }
        );
    }

    if (!zipResult) {
        res.writeHead(404, { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" });
        res.end("No se pudo generar el archivo ZIP.");
        return;
    }

    res.writeHead(200, {
        ...corsHeaders,
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
        "Content-Length": zipResult.totalZipBytes,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
    });
    activeShare.activeDownloaders++;
    let done = false;
    const finishOnce = () => {
        if (!done) {
            done = true;
            activeShare.activeDownloaders = Math.max(0, activeShare.activeDownloaders - 1);
        }
    };
    res.socket?.setNoDelay(true);
    zipResult.stream.on("error", () => { finishOnce(); res.destroy(); });
    res.on("close", () => { (zipResult!.stream as { destroy?: () => void }).destroy?.(); finishOnce(); });
    zipResult.stream.on("end", finishOnce);
    zipResult.stream.pipe(res);
}

export async function ensureHttpServer(): Promise<{ port: number; }> {
    if (server && localPort) {
        return { port: localPort };
    }

    server = http.createServer((req, res) => {
        const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
        const isLoopbackPrivate =
            parsed.pathname === "/remote-stream" ||
            parsed.pathname === "/remote-probe" ||
            parsed.pathname.startsWith("/rpc-local/") ||
            parsed.pathname.startsWith("/p2p-proxy/") ||
            parsed.pathname.startsWith("/p2p-proxy-poll/") ||
            parsed.pathname.startsWith("/p2p-proxy-data/") ||
            parsed.pathname.startsWith("/p2p-proxy-end/") ||
            parsed.pathname.startsWith("/p2p-proxy-error/") ||
            parsed.pathname.startsWith("/p2p-proxy-close/");

        if (!isLoopbackPrivate) {
            res.setHeader("Access-Control-Allow-Origin", "*");
            res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS");
            res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type, Accept, If-Range, If-None-Match, If-Modified-Since");
            res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, Content-Disposition, Content-Type, Content-Security-Policy, ETag, Last-Modified, Vary, X-Content-Type-Options");
            res.setHeader("Access-Control-Allow-Private-Network", "true");
            if (req.method === "OPTIONS") {
                res.writeHead(204);
                res.end();
                return;
            }
        }

        if (parsed.pathname === "/health") {
            res.writeHead(200, {
                "Content-Type": "application/json",
                "Access-Control-Allow-Origin": "*",
                "Cache-Control": "no-store"
            });
            res.end(JSON.stringify({ ok: true }));
            return;
        }

        if (parsed.pathname === "/p2p" || parsed.pathname === "/p2p/") {
            res.writeHead(200, {
                "Content-Type": "text/html; charset=utf-8",
                "Cache-Control": "no-store"
            });
            res.end(req.method === "HEAD" ? undefined : P2P_RECEIVER_HTML);
            return;
        }

        if (parsed.pathname === "/remote-stream") {
            void handleRemoteStreamRoute(req, res, parsed);
            return;
        }

        if (parsed.pathname === "/remote-probe") {
            void handleRemoteProbeRoute(req, res, parsed);
            return;
        }

        if (
            parsed.pathname.startsWith("/p2p-proxy/") ||
            parsed.pathname.startsWith("/p2p-proxy-poll/") ||
            parsed.pathname.startsWith("/p2p-proxy-data/") ||
            parsed.pathname.startsWith("/p2p-proxy-end/") ||
            parsed.pathname.startsWith("/p2p-proxy-error/") ||
            parsed.pathname.startsWith("/p2p-proxy-close/")
        ) {
            void handleP2pProxyRoute(req, res, parsed);
            return;
        }

        if (parsed.pathname === "/watch.js") {
            const hasVer = Boolean(parsed.searchParams.get("v"));
            res.writeHead(200, {
                "Content-Type": "application/javascript; charset=utf-8",
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": hasVer ? "public, max-age=86400, immutable" : "public, max-age=300"
            });
            res.end(req.method === "HEAD" ? undefined : WATCH_PLAYER_JS);
            return;
        }

        if (parsed.pathname.startsWith("/watch/")) {
            void handleWatchRoute(req, res, parsed);
            return;
        }

        if (parsed.pathname.startsWith("/auth/")) {
            void handleAuthRoute(req, res, parsed.pathname);
            return;
        }

        if (parsed.pathname.startsWith("/preview/")) {
            void handlePreviewRoute(req, res, parsed);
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
            void handleRoomRoute(req, res, parsed, token => {
                const s = sharesByToken.get(token);
                if (!s) return undefined;
                const avail = checkShareAvailability(s);
                return avail.ok ? s : undefined;
            });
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
                res.writeHead(404, {
                    "Content-Type": "application/json",
                    "Access-Control-Allow-Origin": "*",
                    "Cache-Control": "no-store"
                });
                res.end(JSON.stringify({ error: "Not found", revoked: true }));
                return;
            }
            res.writeHead(200, {
                "Content-Type": "application/json; charset=utf-8",
                "Access-Control-Allow-Origin": "*",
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

        if (parsed.pathname.startsWith("/osubs/") || parsed.pathname.startsWith("/subs/") || parsed.pathname.startsWith("/sub/")) {
            void handleSubtitleRoute(req, res, parsed);
            return;
        }

        if (parsed.pathname.startsWith("/dl-entry/")) {
            void handleDownloadEntryRoute(req, res, parsed);
            return;
        }

        if (parsed.pathname.startsWith("/dl-zip/")) {
            void handleDownloadSelectiveZipRoute(req, res, parsed);
            return;
        }

        void handleDownloadRoute(req, res, parsed);
    });

    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;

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
    const isRunning = Boolean(tunnelProcess && !tunnelProcess.killed && tunnelPublicUrl);
    return {
        running: isRunning,
        verified: Boolean(isRunning && tunnelVerifiedUrl === tunnelPublicUrl),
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
            const ok = await waitForUrlReady(`${tunnelPublicUrl}/health`, 20000);
            if (ok) {
                tunnelVerifiedUrl = tunnelPublicUrl;
            } else {
                const modeFailed = options.mode;
                await stopTunnel();
                tunnelLastError = modeFailed === "quick"
                    ? "Cloudflare Quick Tunnel no publicó DNS (incidencia temporal de trycloudflare.com). Usa WebRTC P2P, Gofile o Pomf2."
                    : "El dominio del Named Tunnel no respondió en /health.";
            }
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
            const maxQuickAttempts = 2;
            let quickReady = false;
            for (let attempt = 1; attempt <= maxQuickAttempts; attempt++) {
                if (attempt > 1) {
                    await stopTunnel();
                    tunnelStarting = true;
                    tunnelLastError = null;
                    tunnelMode = "quick";
                }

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
                            tunnelLastError = "Tiempo agotado esperando la URL de Quick Tunnel.";
                            void stopTunnel().then(() => resolve());
                        }
                    }, 22000);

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
                            tunnelLastError = `cloudflared cerró antes de conectar (${code ?? "?"}): ${logs.join(" ").slice(-220)}`;
                            resolve();
                        }
                    });
                });

                if (tunnelPublicUrl) {
                    const ok = await waitForUrlReady(`${tunnelPublicUrl}/health`, 20000);
                    if (ok) {
                        tunnelVerifiedUrl = tunnelPublicUrl;
                        quickReady = true;
                        break;
                    }
                    await stopTunnel();
                    tunnelStarting = true;
                    tunnelMode = "quick";
                }
            }

            if (!quickReady) {
                tunnelMode = "stopped";
                tunnelPublicUrl = null;
                tunnelVerifiedUrl = null;
                tunnelLastError = tunnelLastError || "Cloudflare Quick Tunnel no publicó DNS (incidencia temporal de trycloudflare.com). Usa WebRTC P2P, Gofile o Pomf2.";
            }
            refreshCloudflareShareUrls();
            tunnelStarting = false;
            return getTunnelState();
        }

        refreshCloudflareShareUrls();
        if (tunnelPublicUrl) {
            const ok = await waitForUrlReady(`${tunnelPublicUrl}/health`, 25000);
            if (ok) {
                tunnelVerifiedUrl = tunnelPublicUrl;
            } else {
                await stopTunnel();
                tunnelLastError = "El dominio del Named Tunnel no respondió en /health.";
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

type DohQueryResult =
    | { status: "ready"; ip: string; }
    | { status: "pending"; }
    | { status: "net_error"; };

const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

function queryDohJson(url: string): Promise<DohQueryResult> {
    return new Promise<DohQueryResult>(resolve => {
        const req = https.get(
            url,
            {
                timeout: 2800,
                headers: { Accept: "application/dns-json" }
            },
            res => {
                const chunks: Buffer[] = [];
                res.on("data", (c: Buffer) => chunks.push(c));
                res.on("end", () => {
                    if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) {
                        resolve({ status: "net_error" });
                        return;
                    }
                    try {
                        const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                        if (data?.Status === 0 && Array.isArray(data?.Answer)) {
                            const aRec = data.Answer.find(
                                (r: any) => r?.type === 1 && typeof r?.data === "string" && IPV4_RE.test(r.data)
                            );
                            if (aRec?.data) {
                                resolve({ status: "ready", ip: aRec.data });
                                return;
                            }
                        }
                        resolve({ status: "pending" });
                    } catch {
                        resolve({ status: "net_error" });
                    }
                });
            }
        );
        req.on("error", () => resolve({ status: "net_error" }));
        req.on("timeout", () => {
            req.destroy();
            resolve({ status: "net_error" });
        });
    });
}

async function waitForDnsViaDoh(hostname: string, maxWaitMs = 14000): Promise<string | null> {
    if (!hostname || hostname === "127.0.0.1" || hostname === "localhost" || IPV4_RE.test(hostname)) {
        return null;
    }

    const deadline = Date.now() + maxWaitMs;
    const encoded = encodeURIComponent(hostname);
    const primaryUrl = `https://dns.google/resolve?name=${encoded}&type=A`;
    const fallbackUrl = `https://1.1.1.1/dns-query?name=${encoded}&type=A`;

    // Initial delay so cloudflared has time to publish the A record before querying
    // (prevents caching a negative NXDOMAIN on recursive resolvers).
    const initialDelay = Math.min(2500, Math.max(0, deadline - Date.now() - 1000));
    if (initialDelay > 0) {
        await new Promise(r => setTimeout(r, initialDelay));
    }

    let googleNetErrors = 0;
    let consecutiveNetErrors = 0;

    while (Date.now() < deadline) {
        let result: DohQueryResult;
        if (googleNetErrors < 2) {
            result = await queryDohJson(primaryUrl);
            if (result.status === "net_error") {
                googleNetErrors++;
                result = await queryDohJson(fallbackUrl);
            }
        } else {
            result = await queryDohJson(fallbackUrl);
        }

        if (result.status === "ready") return result.ip;
        if (result.status === "net_error") {
            consecutiveNetErrors++;
            if (consecutiveNetErrors >= 2) return null;
        } else {
            consecutiveNetErrors = 0;
        }

        const waitMs = Math.min(900, Math.max(0, deadline - Date.now()));
        if (waitMs <= 0) break;
        await new Promise(r => setTimeout(r, waitMs));
    }

    return null;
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

    // Resolve via independent DoH (dns.google, fallback 1.1.1.1) and pin TCP to the returned IP
    // with normal TLS SNI to avoid local NXDOMAIN negative cache.
    let pinnedIp: string | null = null;
    if (isHttps && !isLocalHost && (!tunnelVerifiedUrl || !targetUrl.startsWith(tunnelVerifiedUrl))) {
        pinnedIp = await waitForDnsViaDoh(parsed.hostname, Math.min(16000, Math.floor(maxWaitMs * 0.72)));
    }

    const transport = isHttps ? https : http;

    while (Date.now() < deadline) {
        const remaining = Math.max(800, Math.min(3000, deadline - Date.now()));
        const ok = await new Promise<boolean>(resolve => {
            const reqOpts: https.RequestOptions = {
                protocol: parsed.protocol,
                hostname: parsed.hostname,
                port: parsed.port || undefined,
                path: parsed.pathname + parsed.search,
                method: "HEAD",
                timeout: remaining,
                headers: {
                    "User-Agent": "Mozilla/5.0 DiscordP2P-ReadyCheck",
                    "Cache-Control": "no-cache"
                }
            };
            if (isHttps) {
                reqOpts.servername = parsed.hostname;
            }
            if (pinnedIp) {
                const ip = pinnedIp;
                reqOpts.family = 4;
                reqOpts.lookup = (_hostname, opts, cb) => {
                    if (opts && typeof opts === "object" && (opts as { all?: boolean; }).all) {
                        cb(null, [{ address: ip, family: 4 }] as any);
                    } else {
                        cb(null, ip, 4);
                    }
                };
            }

            const req = transport.request(reqOpts, res => {
                res.resume();
                const code = res.statusCode ?? 0;
                resolve(code >= 200 && code < 400);
            });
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
            const isFolderZip = Boolean(share.folderPath || share.filePaths?.length || share.webFolderEntries?.length);
            share.url = buildCloudflareShareUrl(tunnelPublicUrl, share.token, share.filename, isFolderZip);
        }
    }
    saveSharesMeta();
}

function saveSharesMeta() {
    try {
        // Never persist ephemeral Cloudflare Quick Tunnel shares across restarts so old links die automatically
        const persistable = Array.from(sharesById.values())
            .filter(s => Boolean(s.filePath || s.filePaths?.length) && s.status !== "revoked" && s.provider !== "cloudflare")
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
            const hasDiskFile = Boolean(item.filePath && fs.existsSync(item.filePath));
            const hasDiskFiles = Boolean(item.filePaths?.length && item.filePaths.some(p => fs.existsSync(p)));
            if (hasDiskFile || hasDiskFiles) {
                item.activeDownloaders = 0;
                item.hasPin = Boolean(item.pin);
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
    folderPath?: string;
    filePaths?: string[];
    fileCount?: number;
    sampleFiles?: string[];
    webFolderEntries?: WebFolderEntryMeta[];
    provider: ShareRecord["provider"];
    url: string;
    expiresAt?: number;
    pin?: string;
    maxDownloads?: number;
    cloudDeleteToken?: string;
    cloudContentId?: string;
}): ShareRecord {
    const id = input.id ?? generateToken(10);
    const token = input.token ?? generateToken(18);
    const isFolderZip = Boolean(input.folderPath || input.filePaths?.length || input.webFolderEntries?.length);
    const url = input.provider === "cloudflare" && tunnelPublicUrl
        ? buildCloudflareShareUrl(tunnelPublicUrl, token, input.filename, isFolderZip)
        : input.url;

    const cleanPin = typeof input.pin === "string" && input.pin.trim() ? input.pin.trim() : undefined;
    const maxDl = typeof input.maxDownloads === "number" && input.maxDownloads > 0 ? Math.floor(input.maxDownloads) : undefined;

    const record: ShareRecord = {
        id,
        token,
        filename: input.filename,
        size: input.size,
        mimeType: input.mimeType || inferMimeType(input.filename),
        lastModified: input.lastModified,
        filePath: input.filePath,
        folderPath: input.folderPath,
        filePaths: input.filePaths,
        fileCount: input.fileCount,
        sampleFiles: input.sampleFiles,
        webFolderEntries: input.webFolderEntries,
        hasRendererHandle: !input.filePath && !input.folderPath && !input.filePaths?.length,
        provider: input.provider,
        url,
        createdAt: Date.now(),
        expiresAt: input.expiresAt,
        pin: cleanPin,
        hasPin: Boolean(cleanPin),
        maxDownloads: maxDl,
        bytesServed: 0,
        downloadsCount: 0,
        activeDownloaders: 0,
        cloudDeleteToken: input.cloudDeleteToken,
        cloudContentId: input.cloudContentId,
        status: "active"
    };

    sharesById.set(record.id, record);
    sharesByToken.set(record.token, record);
    saveSharesMeta();

    // Pre-warm ffprobe metadata & OpenSubtitles in background so /meta/ & /osubs/ respond immediately
    if (record.provider === "cloudflare" && localPort && isVideoFilename(record.filename)) {
        if (record.filePath) {
            void probeMediaMeta(record, localPort, SERVER_SECRET).catch(() => { /* optional warmup */ });
        }
        void fetchOpenSubtitlesForShare(record).catch(() => { /* optional warmup */ });
    }
    if (record.folderPath || record.filePaths?.length || record.webFolderEntries?.length || ZIP_EXT_RE.test(record.filename)) {
        void getOrBuildZipManifest(record).catch(() => { /* optional manifest pre-build */ });
    }
    return { ...record, pin: undefined };
}

export function getShareById(id: string): ShareRecord | undefined {
    return sharesById.get(id);
}

export function getAllShares(): ShareRecord[] {
    const now = Date.now();
    for (const s of sharesById.values()) {
        if (s.expiresAt && now > s.expiresAt && s.status !== "revoked") {
            updateShareStatus(s.id, "revoked");
        }
    }
    return Array.from(sharesById.values())
        .map(s => ({
            ...s,
            hasPin: Boolean(s.pin),
            pin: undefined,
            viewersCount: s.status === "active" ? getShareViewerCount(s.token) : 0
        }))
        .sort((a, b) => b.createdAt - a.createdAt);
}

export function updateSharePolicy(
    id: string,
    policy: {
        expiresAt?: number | null;
        maxDownloads?: number | null;
        pin?: string | null;
    }
): ShareRecord | null {
    const share = sharesById.get(id);
    if (!share) return null;
    if (policy.expiresAt !== undefined) {
        share.expiresAt = policy.expiresAt && policy.expiresAt > Date.now() ? policy.expiresAt : undefined;
    }
    if (policy.maxDownloads !== undefined) {
        share.maxDownloads = policy.maxDownloads && policy.maxDownloads > 0 ? Math.floor(policy.maxDownloads) : undefined;
    }
    if (policy.pin !== undefined) {
        const clean = policy.pin && policy.pin.trim() ? policy.pin.trim() : undefined;
        share.pin = clean;
        share.hasPin = Boolean(clean);
    }
    saveSharesMeta();
    return { ...share, hasPin: Boolean(share.pin), pin: undefined };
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
        deleteZipManifest(id);
    }
    saveSharesMeta();
    return { ...share, hasPin: Boolean(share.pin), pin: undefined };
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
        const isFolderZip = Boolean(share.folderPath || share.filePaths?.length || share.webFolderEntries?.length);
        share.url = buildCloudflareShareUrl(tunnelPublicUrl, share.token, share.filename, isFolderZip);
    }
    saveSharesMeta();
    return { ...share, hasPin: Boolean(share.pin), pin: undefined };
}

export function setHidePreviewNames(hide: boolean) {
    hideFilenameInCrawlerPreview = hide;
}

// ============================================================================
// Loopback-only ffmpeg remux/transcode proxy for inline MKV/AVI/TS playback
// inside Discord chat (Pomf2, VikingFile direct, Litterbox, and WebRTC proxy)
// ============================================================================

function isAllowedRemoteStreamUrl(rawUrl: string): boolean {
    try {
        const u = new URL(rawUrl);
        if (u.protocol === "http:" && u.hostname === "127.0.0.1" && u.pathname.startsWith("/p2p-proxy/")) {
            return true;
        }
        if (u.protocol !== "https:") return false;
        const h = u.hostname.toLowerCase();
        return (
            h === "pomf2.lain.la" ||
            h === "litter.catbox.moe" ||
            h === "vikingfile.com" ||
            h.endsWith(".vikingfile.com") ||
            h === "vik1ngf1le.online" ||
            h.endsWith(".vik1ngf1le.online")
        );
    } catch {
        return false;
    }
}

async function handleRemoteProbeRoute(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parsed: URL
) {
    const corsHeaders = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Cache-Control": "no-store"
    };
    if (!isLoopbackOnlyReq(req)) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ duration: 0 }));
        return;
    }
    if (req.method === "OPTIONS") {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
    }
    const targetUrl = parsed.searchParams.get("u") || "";
    if (!isAllowedRemoteStreamUrl(targetUrl)) {
        res.writeHead(400, { ...corsHeaders, "Content-Type": "application/json" });
        res.end(JSON.stringify({ duration: 0 }));
        return;
    }
    const ffprobe = await findMediaBinary("ffprobe");
    if (!ffprobe) {
        res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json" });
        res.end(JSON.stringify({ duration: 0 }));
        return;
    }
    const duration = await new Promise<number>(resolve => {
        const proc = spawn(
            ffprobe,
            ["-v", "error", "-user_agent", "Mozilla/5.0 DiscordP2P", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", targetUrl],
            { stdio: ["ignore", "pipe", "ignore"], windowsHide: true }
        );
        let out = "";
        const timer = setTimeout(() => {
            try { proc.kill("SIGKILL"); } catch { /* ignore */ }
            resolve(0);
        }, 12000);
        proc.stdout?.on("data", c => { out += Buffer.from(c).toString("utf8"); });
        proc.once("close", () => {
            clearTimeout(timer);
            const n = Number(out.trim());
            resolve(Number.isFinite(n) && n > 0 ? n : 0);
        });
        proc.once("error", () => {
            clearTimeout(timer);
            resolve(0);
        });
    });
    res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json" });
    res.end(JSON.stringify({ duration }));
}

async function handleRemoteStreamRoute(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parsed: URL
) {
    const corsHeaders = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Cache-Control": "no-store"
    };
    if (!isLoopbackOnlyReq(req)) {
        res.writeHead(403, { "Content-Type": "text/plain" });
        res.end("Forbidden");
        return;
    }
    if (req.method === "OPTIONS") {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
    }
    const targetUrl = parsed.searchParams.get("u") || "";
    if (!isAllowedRemoteStreamUrl(targetUrl)) {
        res.writeHead(400, { ...corsHeaders, "Content-Type": "text/plain" });
        res.end("URL no permitida");
        return;
    }
    const ffmpeg = await findMediaBinary("ffmpeg");
    if (!ffmpeg) {
        res.writeHead(501, { ...corsHeaders, "Content-Type": "text/plain" });
        res.end("ffmpeg no disponible");
        return;
    }
    const startSec = Math.max(0, Number(parsed.searchParams.get("t") || 0) || 0);
    const forceCompat = parsed.searchParams.get("compat") === "1";

    const buildArgs = (encoder: "h264_nvenc" | "h264_amf" | "h264_qsv" | "libx264", copyVideo: boolean): string[] => {
        const args: string[] = [
            "-hide_banner", "-loglevel", "error",
            "-user_agent", "Mozilla/5.0 DiscordP2P",
            "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "2"
        ];
        if (startSec > 0) args.push("-ss", String(startSec));
        args.push("-i", targetUrl, "-map", "0:v:0", "-map", "0:a:0?");
        if (copyVideo) {
            args.push("-c:v", "copy");
        } else if (encoder === "h264_nvenc") {
            args.push("-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "20", "-pix_fmt", "yuv420p");
        } else if (encoder === "h264_amf") {
            args.push("-c:v", "h264_amf", "-quality", "balanced", "-rc", "cqp", "-qp_i", "20", "-qp_p", "20", "-pix_fmt", "yuv420p");
        } else if (encoder === "h264_qsv") {
            args.push("-c:v", "h264_qsv", "-preset", "faster", "-global_quality", "20", "-pix_fmt", "yuv420p");
        } else {
            args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p");
        }
        args.push(
            "-c:a", "aac", "-ac", "2", "-ar", "48000", "-b:a", "192k", "-af", "aresample=async=1:first_pts=0",
            "-avoid_negative_ts", "make_zero",
            "-muxdelay", "0", "-muxpreload", "0",
            "-max_muxing_queue_size", "1024",
            "-flush_packets", "1",
            "-frag_duration", "500000",
            "-movflags", "frag_keyframe+empty_moov+default_base_moof",
            "-f", "mp4",
            "pipe:1"
        );
        return args;
    };

    const encoder = forceCompat ? await probeBestH264Encoder() : "libx264";
    let activeProc: ChildProcess | null = null;
    let clientClosed = false;
    const cleanup = () => {
        clientClosed = true;
        if (activeProc && !activeProc.killed) {
            activeFfmpegProcs.delete(activeProc);
            try { activeProc.kill("SIGKILL"); } catch { /* ignore */ }
        }
    };
    res.on("close", cleanup);

    const runAttempt = (enc: "h264_nvenc" | "h264_amf" | "h264_qsv" | "libx264", copyVideo: boolean, allowFallback: boolean) => {
        if (clientClosed || res.destroyed) return;
        const proc = spawn(ffmpeg, buildArgs(enc, copyVideo), { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
        activeProc = proc;
        activeFfmpegProcs.add(proc);
        let sentHeaders = false;
        let ended = false;

        proc.stdout?.on("data", chunk => {
            if (clientClosed || res.destroyed) return;
            if (!sentHeaders) {
                sentHeaders = true;
                res.writeHead(200, {
                    ...corsHeaders,
                    "Content-Type": "video/mp4",
                    "X-Accel-Buffering": "no"
                });
            }
            if (!res.writableEnded) res.write(chunk);
        });
        proc.once("close", code => {
            if (ended) return;
            ended = true;
            activeFfmpegProcs.delete(proc);
            if (clientClosed || res.destroyed) return;
            if (!sentHeaders && allowFallback) {
                if (copyVideo) {
                    void probeBestH264Encoder().then(best => runAttempt(best, false, true));
                    return;
                }
                if (enc !== "libx264") {
                    runAttempt("libx264", false, false);
                    return;
                }
            }
            if (!sentHeaders) {
                res.writeHead(502, { ...corsHeaders, "Content-Type": "text/plain" });
                res.end(`ffmpeg error (${code ?? "?"})`);
            } else if (!res.writableEnded) {
                res.end();
            }
        });
        proc.once("error", () => {
            if (ended) return;
            ended = true;
            activeFfmpegProcs.delete(proc);
            if (!clientClosed && !sentHeaders && !res.destroyed) {
                res.writeHead(502, { ...corsHeaders, "Content-Type": "text/plain" });
                res.end("No se pudo ejecutar ffmpeg");
            }
        });
    };

    runAttempt(encoder, !forceCompat, true);
}

// ============================================================================
// Loopback-only HTTP Range proxy for inline WebRTC P2P video playback in chat
// (Never accessible via Cloudflare tunnel; zero full-file RAM buffering)
// ============================================================================

interface P2pProxyRangeReq {
    reqId: string;
    start: number;
    end: number;
    res: http.ServerResponse;
    headersSent: boolean;
    closed: boolean;
}

interface P2pProxySession {
    streamId: string;
    filename: string;
    size: number;
    mimeType: string;
    createdAt: number;
    lastAccessAt: number;
    queue: Array<{ reqId: string; start: number; end: number; }>;
    abortedIds: string[];
    waiter: ((payload: { req?: { reqId: string; start: number; end: number; }; abortedIds: string[]; closed?: boolean; }) => void) | null;
    waiterTimer: NodeJS.Timeout | null;
    ranges: Map<string, P2pProxyRangeReq>;
}

const p2pProxySessions = new Map<string, P2pProxySession>();

function isLoopbackOnlyReq(req: http.IncomingMessage): boolean {
    const remote = req.socket.remoteAddress || "";
    const isLoopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
    if (!isLoopback) return false;
    if (req.headers["cf-ray"] || req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"]) {
        return false;
    }
    return true;
}

function guessP2pVideoMime(filename: string, fallback?: string): string {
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

function flushP2pProxyWaiter(session: P2pProxySession) {
    if (!session.waiter) return;
    if (!session.queue.length && !session.abortedIds.length) return;
    const w = session.waiter;
    session.waiter = null;
    if (session.waiterTimer) {
        clearTimeout(session.waiterTimer);
        session.waiterTimer = null;
    }
    const req = session.queue.shift();
    const abortedIds = session.abortedIds.splice(0);
    w({ req, abortedIds });
}

export async function createP2pStreamProxy(input: {
    filename: string;
    size: number;
    mimeType?: string;
}): Promise<{ streamId: string; port: number; url: string; baseUrl: string; }> {
    const { port } = await ensureHttpServer();
    // Prune stale sessions older than 30 min
    const now = Date.now();
    for (const [id, sess] of p2pProxySessions.entries()) {
        if (now - sess.lastAccessAt > 30 * 60 * 1000) {
            closeP2pStreamProxy(id);
        }
    }
    const streamId = generateToken(14);
    const filename = (input.filename || "video.mp4").replace(/[\\/]/g, "_");
    const size = Math.max(0, Number(input.size) || 0);
    const mimeType = guessP2pVideoMime(filename, input.mimeType);
    p2pProxySessions.set(streamId, {
        streamId,
        filename,
        size,
        mimeType,
        createdAt: now,
        lastAccessAt: now,
        queue: [],
        abortedIds: [],
        waiter: null,
        waiterTimer: null,
        ranges: new Map()
    });
    const baseUrl = `http://127.0.0.1:${port}`;
    return {
        streamId,
        port,
        baseUrl,
        url: `${baseUrl}/p2p-proxy/${streamId}/${encodeURIComponent(filename)}`
    };
}

export function closeP2pStreamProxy(streamId: string): boolean {
    const session = p2pProxySessions.get(streamId);
    if (!session) return false;
    p2pProxySessions.delete(streamId);
    if (session.waiter) {
        const w = session.waiter;
        session.waiter = null;
        if (session.waiterTimer) {
            clearTimeout(session.waiterTimer);
            session.waiterTimer = null;
        }
        w({ abortedIds: [], closed: true });
    }
    for (const r of session.ranges.values()) {
        r.closed = true;
        try { r.res.destroy(); } catch { /* ignore */ }
    }
    session.ranges.clear();
    return true;
}

async function handleP2pProxyRoute(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parsed: URL
) {
    if (!isLoopbackOnlyReq(req)) {
        res.writeHead(403, { "Content-Type": "text/plain" });
        res.end("Forbidden");
        return;
    }

    const corsHeaders = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Range, X-DP2P-Done",
        "Cache-Control": "no-store"
    };
    if (req.method === "OPTIONS") {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
    }

    const pollM = /^\/p2p-proxy-poll\/([A-Za-z0-9_-]{8,64})$/.exec(parsed.pathname);
    if (pollM) {
        const session = p2pProxySessions.get(pollM[1]);
        if (!session) {
            res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ closed: true, abortedIds: [] }));
            return;
        }
        session.lastAccessAt = Date.now();
        if (session.queue.length || session.abortedIds.length) {
            const nextReq = session.queue.shift();
            const abortedIds = session.abortedIds.splice(0);
            res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ req: nextReq, abortedIds }));
            return;
        }
        if (session.waiter) {
            const prev = session.waiter;
            if (session.waiterTimer) clearTimeout(session.waiterTimer);
            session.waiter = null;
            session.waiterTimer = null;
            prev({ abortedIds: [] });
        }
        await new Promise<void>(resolve => {
            session.waiter = payload => {
                if (!res.writableEnded) {
                    res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json" });
                    res.end(JSON.stringify(payload));
                }
                resolve();
            };
            session.waiterTimer = setTimeout(() => {
                if (session.waiter) {
                    const w = session.waiter;
                    session.waiter = null;
                    session.waiterTimer = null;
                    w({ abortedIds: [] });
                }
            }, 20000);
            res.once("close", () => {
                if (session.waiterTimer) {
                    clearTimeout(session.waiterTimer);
                    session.waiterTimer = null;
                }
                session.waiter = null;
                resolve();
            });
        });
        return;
    }

    const dataM = /^\/p2p-proxy-data\/([A-Za-z0-9_-]{8,64})\/([A-Za-z0-9_-]{4,64})$/.exec(parsed.pathname);
    if (dataM && req.method === "POST") {
        const session = p2pProxySessions.get(dataM[1]);
        const rangeReq = session?.ranges.get(dataM[2]);
        if (!session || !rangeReq || rangeReq.closed) {
            req.resume();
            res.writeHead(404, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false }));
            return;
        }
        session.lastAccessAt = Date.now();
        if (!rangeReq.headersSent) {
            rangeReq.headersSent = true;
            rangeReq.res.writeHead(206, {
                "Accept-Ranges": "bytes",
                "Content-Type": session.mimeType,
                "Content-Length": String(rangeReq.end - rangeReq.start + 1),
                "Content-Range": `bytes ${rangeReq.start}-${rangeReq.end}/${session.size}`,
                "Cache-Control": "no-store",
                "Access-Control-Allow-Origin": "*",
                "X-Content-Type-Options": "nosniff"
            });
        }
        req.on("data", (chunk: Buffer) => {
            if (!rangeReq.closed && !rangeReq.res.writableEnded) {
                rangeReq.res.write(chunk);
            }
        });
        req.once("end", () => {
            if (req.headers["x-dp2p-done"] === "1" && !rangeReq.closed && !rangeReq.res.writableEnded) {
                rangeReq.closed = true;
                session.ranges.delete(rangeReq.reqId);
                rangeReq.res.end();
            }
            res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true }));
        });
        return;
    }

    const endM = /^\/p2p-proxy-end\/([A-Za-z0-9_-]{8,64})\/([A-Za-z0-9_-]{4,64})$/.exec(parsed.pathname);
    if (endM && req.method === "POST") {
        const session = p2pProxySessions.get(endM[1]);
        const rangeReq = session?.ranges.get(endM[2]);
        if (session && rangeReq && !rangeReq.closed) {
            rangeReq.closed = true;
            session.ranges.delete(rangeReq.reqId);
            if (!rangeReq.res.writableEnded) rangeReq.res.end();
        }
        res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
    }

    const errM = /^\/p2p-proxy-error\/([A-Za-z0-9_-]{8,64})\/([A-Za-z0-9_-]{4,64})$/.exec(parsed.pathname);
    if (errM && req.method === "POST") {
        const session = p2pProxySessions.get(errM[1]);
        const rangeReq = session?.ranges.get(errM[2]);
        if (session && rangeReq && !rangeReq.closed) {
            rangeReq.closed = true;
            session.ranges.delete(rangeReq.reqId);
            try {
                if (!rangeReq.headersSent) {
                    rangeReq.res.writeHead(502, { "Content-Type": "text/plain" });
                    rangeReq.res.end("WebRTC range error");
                } else {
                    rangeReq.res.destroy();
                }
            } catch { /* ignore */ }
        }
        res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
    }

    const closeM = /^\/p2p-proxy-close\/([A-Za-z0-9_-]{8,64})$/.exec(parsed.pathname);
    if (closeM && req.method === "POST") {
        closeP2pStreamProxy(closeM[1]);
        res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
    }

    const streamM = /^\/p2p-proxy\/([A-Za-z0-9_-]{8,64})(?:\/.*)?$/.exec(parsed.pathname);
    if (!streamM) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not found");
        return;
    }
    const session = p2pProxySessions.get(streamM[1]);
    if (!session || session.size <= 0) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Stream no disponible");
        return;
    }
    session.lastAccessAt = Date.now();

    const rangeHeader = req.headers.range || "";
    let start = 0;
    let end = Math.min(session.size - 1, 2 * 1024 * 1024 - 1);
    const rm = /bytes=(\d*)-(\d*)/i.exec(rangeHeader);
    if (rm) {
        start = rm[1] ? Math.max(0, Math.min(session.size - 1, parseInt(rm[1], 10))) : 0;
        if (rm[2]) {
            end = Math.max(start, Math.min(session.size - 1, parseInt(rm[2], 10)));
        } else {
            const win = start === 0 ? 2 * 1024 * 1024 : 4 * 1024 * 1024;
            end = Math.min(session.size - 1, start + win - 1);
        }
    }

    if (req.method === "HEAD") {
        res.writeHead(206, {
            "Accept-Ranges": "bytes",
            "Content-Type": session.mimeType,
            "Content-Length": String(end - start + 1),
            "Content-Range": `bytes ${start}-${end}/${session.size}`,
            "Cache-Control": "no-store",
            "Access-Control-Allow-Origin": "*"
        });
        res.end();
        return;
    }

    const reqId = generateToken(10);
    const rangeReq: P2pProxyRangeReq = { reqId, start, end, res, headersSent: false, closed: false };
    session.ranges.set(reqId, rangeReq);
    session.queue.push({ reqId, start, end });
    flushP2pProxyWaiter(session);

    res.once("close", () => {
        if (!rangeReq.closed) {
            rangeReq.closed = true;
            session.ranges.delete(reqId);
            session.queue = session.queue.filter(q => q.reqId !== reqId);
            session.abortedIds.push(reqId);
            flushP2pProxyWaiter(session);
        }
    });
}

app.once("before-quit", () => {
    for (const id of Array.from(p2pProxySessions.keys())) {
        closeP2pStreamProxy(id);
    }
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
