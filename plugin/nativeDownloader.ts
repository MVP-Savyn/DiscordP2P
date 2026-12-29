import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as path from "node:path";

import { generateToken } from "./nativeUtils";
import type { DownloadStartInput, DownloadTask, ShareProviderId } from "./types";

const DEFAULT_THREADS = 6;
const MAX_THREADS = 12;
const MIN_RANGE_SIZE = 2 * 1024 * 1024; // 2 MB
const MAX_REDIRECTS = 6;
const MAX_RANGE_RETRIES = 4;
const USER_AGENT = "DiscordP2P/2.8.0";

interface RangeState {
    id: number;
    start: number;
    end: number; // inclusive
    next: number; // next byte offset to write
    done: boolean;
}

interface PersistedMeta {
    url: string;
    filename: string;
    provider: ShareProviderId | "direct";
    total: number;
    supportsRanges: boolean;
    threads: number;
    headers?: Record<string, string>;
    ranges: RangeState[];
}

interface ActiveDownloadHandle {
    task: DownloadTask;
    partPath: string;
    metaPath: string;
    headers: Record<string, string>;
    ranges: RangeState[];
    fd: fs.promises.FileHandle | null;
    aborted: boolean;
    paused: boolean;
    requests: Set<http.ClientRequest>;
    lastSampleAt: number;
    lastSampleBytes: number;
    metaDirtyAt: number;
    promise: Promise<void> | null;
}

const activeDownloads = new Map<string, ActiveDownloadHandle>();

function sanitizeFilename(raw: string): string {
    const cleaned = (raw || "archivo")
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
        .replace(/\s+/g, " ")
        .trim();
    return cleaned.slice(0, 180) || "archivo";
}

function parseContentDispositionFilename(header?: string): string | null {
    if (!header) return null;
    const utf8 = /filename\*\s*=\s*UTF-8''([^;\r\n]+)/i.exec(header);
    if (utf8?.[1]) {
        try {
            return sanitizeFilename(decodeURIComponent(utf8[1].trim()));
        } catch {
            // fallback
        }
    }
    const plain = /filename\s*=\s*"?([^";\r\n]+)"?/i.exec(header);
    if (plain?.[1]) {
        return sanitizeFilename(plain[1].trim());
    }
    return null;
}

function guessFilenameFromUrl(urlStr: string): string {
    try {
        const u = new URL(urlStr);
        const last = u.pathname.split("/").filter(Boolean).pop() || "";
        if (last) {
            return sanitizeFilename(decodeURIComponent(last));
        }
    } catch {
        // ignore
    }
    return "archivo";
}

function detectProviderFromUrl(urlStr: string): ShareProviderId | "direct" {
    try {
        const u = new URL(urlStr);
        if (u.hostname === "pomf2.lain.la") return "pomf2";
        if (u.hostname === "gofile.io" || u.hostname.endsWith(".gofile.io")) return "gofile";
        if (u.hostname === "vikingfile.com" || u.hostname.endsWith(".vikingfile.com") || u.hostname === "vik1ngf1le.online" || u.hostname.endsWith(".vik1ngf1le.online")) return "vikingfile";
        if (u.hostname === "litter.catbox.moe") return "litterbox";
        if (u.hostname.endsWith(".trycloudflare.com") || u.pathname.startsWith("/dl/")) return "cloudflare";
    } catch {
        // ignore
    }
    return "direct";
}

function buildRequestLib(urlStr: string) {
    const u = new URL(urlStr);
    return { u, lib: u.protocol === "https:" ? https : http };
}

function uniqueSavePath(dir: string, filename: string): string {
    const safe = sanitizeFilename(filename);
    const ext = path.extname(safe);
    const base = ext ? safe.slice(0, -ext.length) : safe;
    let candidate = path.join(dir, safe);
    let idx = 1;
    while (fs.existsSync(candidate) && !fs.existsSync(`${candidate}.dp2p.json`)) {
        candidate = path.join(dir, `${base} (${idx})${ext}`);
        idx++;
        if (idx > 999) break;
    }
    return candidate;
}

async function probeUrl(
    urlStr: string,
    extraHeaders: Record<string, string>,
    redirectsLeft = MAX_REDIRECTS
): Promise<{
    finalUrl: string;
    total: number;
    supportsRanges: boolean;
    filename: string;
    contentType: string;
}> {
    const { u, lib } = buildRequestLib(urlStr);
    const headers: Record<string, string> = {
        "User-Agent": USER_AGENT,
        ...extraHeaders,
        Range: "bytes=0-0"
    };

    return new Promise((resolve, reject) => {
        const req = lib.request({
            hostname: u.hostname,
            port: u.port || (u.protocol === "https:" ? 443 : 80),
            path: u.pathname + u.search,
            method: "GET",
            timeout: 20_000,
            headers
        }, res => {
            const status = res.statusCode ?? 0;
            const loc = res.headers.location;
            if (status >= 300 && status < 400 && loc && redirectsLeft > 0) {
                res.resume();
                const nextUrl = new URL(loc, urlStr).toString();
                probeUrl(nextUrl, extraHeaders, redirectsLeft - 1).then(resolve, reject);
                return;
            }
            if (status !== 200 && status !== 206) {
                res.resume();
                reject(new Error(`Servidor respondió HTTP ${status} al inspeccionar el archivo.`));
                return;
            }

            const disp = parseContentDispositionFilename(
                Array.isArray(res.headers["content-disposition"])
                    ? res.headers["content-disposition"][0]
                    : res.headers["content-disposition"]
            );
            const contentRange = String(res.headers["content-range"] || "");
            const contentLen = Number(res.headers["content-length"] || 0);
            const acceptRanges = String(res.headers["accept-ranges"] || "").toLowerCase();
            const contentType = String(res.headers["content-type"] || "application/octet-stream");

            let total = 0;
            let supportsRanges = false;
            if (status === 206) {
                supportsRanges = true;
                const m = /bytes\s+\d+-\d+\/(\d+)/i.exec(contentRange);
                if (m?.[1]) total = Number(m[1]);
            } else {
                total = Number.isFinite(contentLen) && contentLen > 0 ? contentLen : 0;
                supportsRanges = acceptRanges.includes("bytes");
            }

            res.destroy();
            resolve({
                finalUrl: urlStr,
                total,
                supportsRanges,
                filename: disp || guessFilenameFromUrl(urlStr),
                contentType
            });
        });

        req.on("timeout", () => req.destroy(new Error("Tiempo de espera agotado al conectar.")));
        req.on("error", reject);
        req.end();
    });
}

function buildRanges(total: number, supportsRanges: boolean, desiredThreads: number): RangeState[] {
    if (!supportsRanges || total < MIN_RANGE_SIZE || desiredThreads <= 1) {
        return [{ id: 0, start: 0, end: total > 0 ? total - 1 : -1, next: 0, done: false }];
    }
    const count = Math.max(1, Math.min(desiredThreads, MAX_THREADS, Math.floor(total / (512 * 1024))));
    const chunkSize = Math.ceil(total / count);
    const ranges: RangeState[] = [];
    for (let i = 0; i < count; i++) {
        const start = i * chunkSize;
        if (start >= total) break;
        const end = Math.min(total - 1, start + chunkSize - 1);
        ranges.push({ id: i, start, end, next: start, done: false });
    }
    return ranges;
}

function sumLoaded(ranges: RangeState[]): number {
    let total = 0;
    for (const r of ranges) {
        total += Math.max(0, r.next - r.start);
    }
    return total;
}

async function saveMeta(handle: ActiveDownloadHandle, force = false) {
    const now = Date.now();
    if (!force && now - handle.metaDirtyAt < 1000) return;
    handle.metaDirtyAt = now;
    const meta: PersistedMeta = {
        url: handle.task.url,
        filename: handle.task.filename,
        provider: handle.task.provider,
        total: handle.task.total,
        supportsRanges: handle.task.supportsRanges,
        threads: handle.task.threads,
        headers: handle.headers,
        ranges: handle.ranges
    };
    try {
        await fs.promises.writeFile(handle.metaPath, JSON.stringify(meta), "utf8");
    } catch {
        // ignore transient meta write errors
    }
}

function updateSpeed(handle: ActiveDownloadHandle) {
    const now = Date.now();
    const loaded = sumLoaded(handle.ranges);
    handle.task.loaded = loaded;
    handle.task.updatedAt = now;
    const dt = now - handle.lastSampleAt;
    if (dt >= 250) {
        const delta = Math.max(0, loaded - handle.lastSampleBytes);
        const inst = (delta / dt) * 1000;
        handle.task.speedBps = handle.task.speedBps > 0
            ? Math.round(handle.task.speedBps * 0.65 + inst * 0.35)
            : Math.round(inst);
        handle.lastSampleAt = now;
        handle.lastSampleBytes = loaded;
    }
}

function sleep(ms: number): Promise<void> {
    return new Promise(r => setTimeout(r, ms));
}

async function downloadRangeOnce(
    handle: ActiveDownloadHandle,
    range: RangeState,
    urlStr: string,
    redirectsLeft = MAX_REDIRECTS
): Promise<void> {
    if (handle.aborted || handle.paused || range.done) return;
    const { u, lib } = buildRequestLib(urlStr);
    const reqHeaders: Record<string, string> = {
        "User-Agent": USER_AGENT,
        ...handle.headers
    };
    if (range.end >= 0 && handle.task.supportsRanges) {
        reqHeaders.Range = `bytes=${range.next}-${range.end}`;
    }

    await new Promise<void>((resolve, reject) => {
        const req = lib.request({
            hostname: u.hostname,
            port: u.port || (u.protocol === "https:" ? 443 : 80),
            path: u.pathname + u.search,
            method: "GET",
            timeout: 30_000,
            headers: reqHeaders
        }, res => {
            const status = res.statusCode ?? 0;
            const loc = res.headers.location;
            if (status >= 300 && status < 400 && loc && redirectsLeft > 0) {
                res.resume();
                handle.requests.delete(req);
                const nextUrl = new URL(loc, urlStr).toString();
                downloadRangeOnce(handle, range, nextUrl, redirectsLeft - 1).then(resolve, reject);
                return;
            }

            if (handle.task.supportsRanges && range.end >= 0 && status === 200 && range.start > 0) {
                res.destroy();
                reject(new Error("El servidor dejó de aceptar descargas por rangos (HTTP 200)."));
                return;
            }
            if (status !== 200 && status !== 206) {
                res.resume();
                reject(new Error(`HTTP ${status}`));
                return;
            }

            if (status === 200 && handle.task.total <= 0) {
                const len = Number(res.headers["content-length"] || 0);
                if (Number.isFinite(len) && len > 0) {
                    handle.task.total = len;
                }
            }

            let pendingWrite = Promise.resolve();
            let streamErr: Error | null = null;

            res.on("data", chunk => {
                if (handle.aborted || handle.paused) {
                    res.destroy();
                    return;
                }
                const raw = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                let slice = raw;
                if (range.end >= 0) {
                    const remaining = range.end - range.next + 1;
                    if (remaining <= 0) {
                        res.destroy();
                        return;
                    }
                    if (slice.length > remaining) {
                        slice = slice.subarray(0, remaining);
                    }
                }
                const writeOffset = range.next;
                range.next += slice.length;
                res.pause();
                pendingWrite = pendingWrite
                    .then(async () => {
                        if (!handle.fd || handle.aborted) return;
                        await handle.fd.write(slice, 0, slice.length, writeOffset);
                        updateSpeed(handle);
                        void saveMeta(handle);
                    })
                    .then(() => {
                        if (!handle.aborted && !handle.paused) res.resume();
                    })
                    .catch(err => {
                        streamErr = err instanceof Error ? err : new Error(String(err));
                        res.destroy(streamErr);
                    });
            });

            res.on("end", () => {
                pendingWrite.then(() => {
                    if (streamErr) {
                        reject(streamErr);
                        return;
                    }
                    if (handle.aborted || handle.paused) {
                        resolve();
                        return;
                    }
                    if (range.end < 0 || range.next > range.end) {
                        range.done = true;
                        resolve();
                    } else {
                        reject(new Error("Conexión cerrada antes de completar el segmento."));
                    }
                }, reject);
            });

            res.on("error", err => {
                pendingWrite.finally(() => {
                    if (handle.aborted || handle.paused) resolve();
                    else reject(err);
                });
            });

            res.on("close", () => {
                if ((handle.aborted || handle.paused) && !streamErr) {
                    pendingWrite.finally(resolve);
                }
            });
        });

        handle.requests.add(req);
        req.on("timeout", () => req.destroy(new Error("Tiempo de espera agotado.")));
        req.on("error", err => {
            handle.requests.delete(req);
            if (handle.aborted || handle.paused) resolve();
            else reject(err);
        });
        req.on("close", () => {
            handle.requests.delete(req);
        });
        req.end();
    });
}

async function runRangeWorker(handle: ActiveDownloadHandle, range: RangeState) {
    let attempt = 0;
    while (!handle.aborted && !handle.paused && !range.done) {
        try {
            await downloadRangeOnce(handle, range, handle.task.url);
            if (range.done || handle.aborted || handle.paused) return;
        } catch (err) {
            if (handle.aborted || handle.paused) return;
            attempt++;
            if (attempt > MAX_RANGE_RETRIES) {
                throw err;
            }
            const delay = Math.min(6000, 500 * Math.pow(2, attempt - 1));
            await sleep(delay);
        }
    }
}

async function runDownloadHandle(handle: ActiveDownloadHandle): Promise<void> {
    handle.paused = false;
    handle.aborted = false;
    handle.task.stage = "downloading";
    handle.task.error = undefined;
    handle.lastSampleAt = Date.now();
    handle.lastSampleBytes = sumLoaded(handle.ranges);

    try {
        await fs.promises.mkdir(path.dirname(handle.task.savePath), { recursive: true });
        const exists = fs.existsSync(handle.partPath);
        handle.fd = await fs.promises.open(handle.partPath, exists ? "r+" : "w+");
        await saveMeta(handle, true);

        const pending = handle.ranges.filter(r => !r.done);
        await Promise.all(pending.map(r => runRangeWorker(handle, r)));

        if (handle.aborted) {
            await handle.fd.close().catch(() => {});
            handle.fd = null;
            await fs.promises.unlink(handle.partPath).catch(() => {});
            await fs.promises.unlink(handle.metaPath).catch(() => {});
            handle.task.stage = "cancelled";
            handle.task.speedBps = 0;
            return;
        }

        if (handle.paused) {
            await handle.fd.close().catch(() => {});
            handle.fd = null;
            await saveMeta(handle, true);
            handle.task.stage = "paused";
            handle.task.speedBps = 0;
            return;
        }

        await handle.fd.close();
        handle.fd = null;
        await fs.promises.rename(handle.partPath, handle.task.savePath);
        await fs.promises.unlink(handle.metaPath).catch(() => {});

        const finalSize = sumLoaded(handle.ranges);
        handle.task.loaded = finalSize;
        if (handle.task.total <= 0) handle.task.total = finalSize;
        handle.task.speedBps = 0;
        handle.task.stage = "done";
        handle.task.updatedAt = Date.now();
    } catch (err: any) {
        if (handle.fd) {
            await handle.fd.close().catch(() => {});
            handle.fd = null;
        }
        await saveMeta(handle, true);
        if (!handle.aborted && !handle.paused) {
            handle.task.stage = "error";
            handle.task.speedBps = 0;
            handle.task.error = err?.message || String(err);
            handle.task.updatedAt = Date.now();
        }
    } finally {
        handle.promise = null;
    }
}

export async function startNativeDownload(
    input: DownloadStartInput,
    defaultDir: string
): Promise<DownloadTask> {
    const cleanUrl = String(input.url || "").trim();
    if (!/^https?:\/\//i.test(cleanUrl)) {
        throw new Error("URL de descarga no válida.");
    }
    const headers: Record<string, string> = { ...(input.headers || {}) };
    const provider = input.provider || detectProviderFromUrl(cleanUrl);
    const taskId = generateToken(12);

    const probed = await probeUrl(cleanUrl, headers);
    const filename = sanitizeFilename(input.filename || probed.filename);
    const savePath = input.savePath
        ? input.savePath
        : uniqueSavePath(defaultDir, filename);
    const partPath = `${savePath}.dp2p.part`;
    const metaPath = `${savePath}.dp2p.json`;
    const desiredThreads = Math.max(1, Math.min(MAX_THREADS, input.threads || DEFAULT_THREADS));
    const ranges = buildRanges(probed.total, probed.supportsRanges, desiredThreads);

    const now = Date.now();
    const task: DownloadTask = {
        taskId,
        provider,
        url: probed.finalUrl,
        filename: path.basename(savePath),
        savePath,
        loaded: 0,
        total: probed.total,
        speedBps: 0,
        threads: ranges.length,
        supportsRanges: probed.supportsRanges,
        stage: "probing",
        createdAt: now,
        updatedAt: now
    };

    const handle: ActiveDownloadHandle = {
        task,
        partPath,
        metaPath,
        headers,
        ranges,
        fd: null,
        aborted: false,
        paused: false,
        requests: new Set(),
        lastSampleAt: now,
        lastSampleBytes: 0,
        metaDirtyAt: 0,
        promise: null
    };

    activeDownloads.set(taskId, handle);
    handle.promise = runDownloadHandle(handle);
    return { ...task };
}

export function listNativeDownloads(): DownloadTask[] {
    return Array.from(activeDownloads.values())
        .map(h => ({ ...h.task }))
        .sort((a, b) => b.createdAt - a.createdAt);
}

export async function pauseNativeDownload(taskId: string): Promise<boolean> {
    const handle = activeDownloads.get(taskId);
    if (!handle) return false;
    if (handle.task.stage !== "downloading" && handle.task.stage !== "probing") return false;
    handle.paused = true;
    for (const req of handle.requests) {
        try { req.destroy(); } catch {}
    }
    handle.requests.clear();
    if (handle.promise) await handle.promise.catch(() => {});
    return true;
}

export async function resumeNativeDownload(taskId: string): Promise<DownloadTask | null> {
    const handle = activeDownloads.get(taskId);
    if (!handle) return null;
    if (handle.task.stage === "downloading" || handle.task.stage === "done") return { ...handle.task };
    handle.promise = runDownloadHandle(handle);
    return { ...handle.task };
}

export async function cancelNativeDownload(taskId: string): Promise<boolean> {
    const handle = activeDownloads.get(taskId);
    if (!handle) return false;
    handle.aborted = true;
    for (const req of handle.requests) {
        try { req.destroy(); } catch {}
    }
    handle.requests.clear();
    if (handle.promise) await handle.promise.catch(() => {});
    await fs.promises.unlink(handle.partPath).catch(() => {});
    await fs.promises.unlink(handle.metaPath).catch(() => {});
    activeDownloads.delete(taskId);
    return true;
}

export function dismissNativeDownload(taskId: string): boolean {
    const handle = activeDownloads.get(taskId);
    if (!handle) return false;
    if (handle.task.stage === "downloading" || handle.task.stage === "probing") return false;
    activeDownloads.delete(taskId);
    return true;
}
