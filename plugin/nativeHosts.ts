import * as fs from "node:fs";
import * as https from "node:https";

import { requestBridgeChunk } from "./nativeServer";
import { generateToken } from "./nativeUtils";
import { createZipArchiveStream, scanDirectoryForZip } from "./nativeZip";
import type { LitterboxExpiry, ShareProviderId, UploadProgress, WebFolderEntryMeta } from "./types";

const BRIDGE_STREAM_CHUNK = 1024 * 1024;
const LITTERBOX_MAX_BYTES = 1024 * 1024 * 1024; // 1 GB

interface MultipartUploadInput {
    taskId: string;
    provider: ShareProviderId;
    url: string;
    fields: Record<string, string>;
    fileFieldName: string;
    filename: string;
    size: number;
    mimeType: string;
    filePath?: string;
    folderPath?: string;
    webFolderEntries?: WebFolderEntryMeta[];
    bridgeShareId?: string;
    signal?: AbortSignal;
    onProgress: (p: UploadProgress) => void;
}

function getJson(urlStr: string): Promise<any> {
    return new Promise((resolve, reject) => {
        https.get(urlStr, { headers: { "User-Agent": "DiscordP2P-Vencord/1.0" } }, res => {
            const chunks: Buffer[] = [];
            res.on("data", c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
            res.on("end", () => {
                const txt = Buffer.concat(chunks).toString("utf8");
                try {
                    resolve(JSON.parse(txt));
                } catch {
                    reject(new Error(`Respuesta inválida de ${urlStr}: ${txt.slice(0, 150)}`));
                }
            });
        }).on("error", reject);
    });
}

async function streamMultipartUpload(opts: MultipartUploadInput): Promise<string> {
    let resolvedSize = opts.size;
    let folderEntries: Array<{
        relPath: string;
        size: number;
        mtimeMs?: number;
        absPath?: string;
        shareEntryIndex?: number;
    }> | null = null;

    if (opts.folderPath) {
        const plan = await scanDirectoryForZip(opts.folderPath);
        resolvedSize = plan.totalZipBytes;
        folderEntries = plan.entries;
    } else if (opts.filePath) {
        const stat = await fs.promises.stat(opts.filePath);
        resolvedSize = stat.size;
    } else if (opts.webFolderEntries && opts.webFolderEntries.length > 0 && opts.bridgeShareId) {
        folderEntries = opts.webFolderEntries.map(e => ({
            relPath: e.relPath,
            size: e.size,
            mtimeMs: e.lastModified,
            shareEntryIndex: e.shareEntryIndex
        }));
    }

    const boundary = `----DiscordP2PBoundary${generateToken(12)}`;
    const safeFilename = opts.filename.replace(/[\r\n"]/g, "_");

    let preambleStr = "";
    for (const [k, v] of Object.entries(opts.fields)) {
        preambleStr += `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
    }
    preambleStr += `--${boundary}\r\nContent-Disposition: form-data; name="${opts.fileFieldName}"; filename="${safeFilename}"\r\nContent-Type: ${opts.mimeType || "application/octet-stream"}\r\n\r\n`;

    const preamble = Buffer.from(preambleStr, "utf8");
    const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
    let precomputedZip: { stream: NodeJS.ReadableStream; totalZipBytes: number; } | null = null;
    if (folderEntries) {
        precomputedZip = createZipArchiveStream(
            folderEntries,
            opts.bridgeShareId
                ? (entryIdx, start, end) => requestBridgeChunk(opts.bridgeShareId!, start, end, entryIdx)
                : undefined
        );
        resolvedSize = precomputedZip.totalZipBytes;
    }
    const contentLength = preamble.length + resolvedSize + epilogue.length;

    const u = new URL(opts.url);

    return new Promise<string>((resolve, reject) => {
        const req = https.request({
            hostname: u.hostname,
            port: u.port || 443,
            path: u.pathname + u.search,
            method: "POST",
            timeout: 180_000,
            headers: {
                "Content-Type": `multipart/form-data; boundary=${boundary}`,
                "Content-Length": contentLength,
                "User-Agent": "DiscordP2P/2.7.0",
                Accept: "*/*"
            }
        }, res => {
            const chunks: Buffer[] = [];
            res.on("data", c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
            res.on("end", () => {
                const body = Buffer.concat(chunks).toString("utf8");
                const status = res.statusCode ?? 0;
                if (status < 200 || status >= 300) {
                    reject(new Error(`HTTP ${status}: ${body.slice(0, 220)}`));
                    return;
                }
                resolve(body);
            });
        });

        const onAbort = () => {
            req.destroy(new Error("Subida cancelada por el usuario."));
        };
        if (opts.signal) {
            if (opts.signal.aborted) {
                onAbort();
                return;
            }
            opts.signal.addEventListener("abort", onAbort, { once: true });
        }

        req.on("timeout", () => {
            req.destroy(new Error("Tiempo de espera agotado esperando respuesta del servidor."));
        });
        req.on("error", err => {
            if (opts.signal) opts.signal.removeEventListener("abort", onAbort);
            reject(err);
        });
        req.on("close", () => {
            if (opts.signal) opts.signal.removeEventListener("abort", onAbort);
        });

        const writeBuffer = async (buf: Buffer) => {
            if (!req.write(buf)) {
                await new Promise<void>(r => req.once("drain", r));
            }
        };

        void (async () => {
            try {
                await writeBuffer(preamble);
                let loaded = 0;

                if (precomputedZip) {
                    await new Promise<void>((resStream, rejStream) => {
                        const rs = precomputedZip!.stream;
                        let lastProgressAt = 0;
                        rs.on("data", chunk => {
                            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                            loaded += buf.length;
                            const now = Date.now();
                            if (now - lastProgressAt >= 120 || loaded >= resolvedSize) {
                                lastProgressAt = now;
                                opts.onProgress({
                                    taskId: opts.taskId,
                                    provider: opts.provider,
                                    filename: opts.filename,
                                    loaded,
                                    total: resolvedSize,
                                    stage: "uploading"
                                });
                            }
                            if (!req.write(buf)) {
                                rs.pause();
                                req.once("drain", () => rs.resume());
                            }
                        });
                        rs.on("end", resStream);
                        rs.on("error", rejStream);
                    });
                } else if (opts.filePath) {
                    await new Promise<void>((resStream, rejStream) => {
                        const rs = fs.createReadStream(opts.filePath!, { highWaterMark: 512 * 1024 });
                        let lastProgressAt = 0;
                        rs.on("data", chunk => {
                            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                            loaded += buf.length;
                            const now = Date.now();
                            if (now - lastProgressAt >= 120 || loaded >= resolvedSize) {
                                lastProgressAt = now;
                                opts.onProgress({
                                    taskId: opts.taskId,
                                    provider: opts.provider,
                                    filename: opts.filename,
                                    loaded,
                                    total: resolvedSize,
                                    stage: "uploading"
                                });
                            }
                            if (!req.write(buf)) {
                                rs.pause();
                                req.once("drain", () => rs.resume());
                            }
                        });
                        rs.on("end", resStream);
                        rs.on("error", rejStream);
                    });
                } else if (opts.bridgeShareId) {
                    let offset = 0;
                    while (offset < resolvedSize) {
                        const end = Math.min(offset + BRIDGE_STREAM_CHUNK, resolvedSize);
                        const buf = await requestBridgeChunk(opts.bridgeShareId, offset, end);
                        if (buf.length === 0) break;
                        await writeBuffer(buf);
                        offset += buf.length;
                        opts.onProgress({
                            taskId: opts.taskId,
                            provider: opts.provider,
                            filename: opts.filename,
                            loaded: offset,
                            total: resolvedSize,
                            stage: "uploading"
                        });
                    }
                } else {
                    throw new Error("No hay archivo ni puente de lectura disponible.");
                }

                opts.onProgress({
                    taskId: opts.taskId,
                    provider: opts.provider,
                    filename: opts.filename,
                    loaded: resolvedSize,
                    total: resolvedSize,
                    stage: "finalizing"
                });

                await writeBuffer(epilogue);
                req.end();
            } catch (err) {
                req.destroy();
                reject(err);
            }
        })();
    });
}

export async function uploadToLitterbox(
    input: {
        taskId: string;
        filename: string;
        size: number;
        mimeType: string;
        filePath?: string;
        folderPath?: string;
        webFolderEntries?: WebFolderEntryMeta[];
        bridgeShareId?: string;
        expiry: LitterboxExpiry;
        signal?: AbortSignal;
    },
    onProgress: (p: UploadProgress) => void
): Promise<{ url: string; expiresAt: number; }> {
    if (input.size > LITTERBOX_MAX_BYTES) {
        throw new Error("Litterbox admite un máximo de 1 GB por archivo. Usa Túnel Cloudflare, Gofile o WebRTC.");
    }

    onProgress({
        taskId: input.taskId,
        provider: "litterbox",
        filename: input.filename,
        loaded: 0,
        total: input.size,
        stage: "preparing"
    });

    const resp = await streamMultipartUpload({
        taskId: input.taskId,
        provider: "litterbox",
        url: "https://litterbox.catbox.moe/resources/internals/api.php",
        fields: {
            reqtype: "fileupload",
            time: input.expiry
        },
        fileFieldName: "fileToUpload",
        filename: input.filename,
        size: input.size,
        mimeType: input.mimeType,
        filePath: input.filePath,
        folderPath: input.folderPath,
        webFolderEntries: input.webFolderEntries,
        bridgeShareId: input.bridgeShareId,
        signal: input.signal,
        onProgress
    });

    const rawTrimmed = resp.trim();
    const urlMatch = rawTrimmed.match(/https?:\/\/[^\s"'<>]+/i);
    const cleanUrl = urlMatch ? urlMatch[0].replace(/^http:\/\//i, "https://") : "";
    if (!cleanUrl.startsWith("https://")) {
        throw new Error(`Respuesta inesperada de Litterbox: ${rawTrimmed.slice(0, 180) || "(vacía)"}`);
    }

    const hours = parseInt(input.expiry, 10) || 24;
    const expiresAt = Date.now() + hours * 3600 * 1000;

    onProgress({
        taskId: input.taskId,
        provider: "litterbox",
        filename: input.filename,
        loaded: input.size,
        total: input.size,
        stage: "done",
        url: cleanUrl
    });

    return { url: cleanUrl, expiresAt };
}

export async function uploadToGofile(
    input: {
        taskId: string;
        filename: string;
        size: number;
        mimeType: string;
        filePath?: string;
        folderPath?: string;
        webFolderEntries?: WebFolderEntryMeta[];
        bridgeShareId?: string;
        signal?: AbortSignal;
    },
    onProgress: (p: UploadProgress) => void
): Promise<{ url: string; }> {
    onProgress({
        taskId: input.taskId,
        provider: "gofile",
        filename: input.filename,
        loaded: 0,
        total: input.size,
        stage: "preparing"
    });

    const serverInfo = await getJson("https://api.gofile.io/servers");
    const servers = serverInfo?.data?.servers || serverInfo?.data?.serversAllZone;
    const serverName = servers?.[0]?.name || "upload";
    const uploadEndpoint = `https://${serverName}.gofile.io/contents/uploadfile`;

    const rawResp = await streamMultipartUpload({
        taskId: input.taskId,
        provider: "gofile",
        url: uploadEndpoint,
        fields: {},
        fileFieldName: "file",
        filename: input.filename,
        size: input.size,
        mimeType: input.mimeType,
        filePath: input.filePath,
        folderPath: input.folderPath,
        webFolderEntries: input.webFolderEntries,
        bridgeShareId: input.bridgeShareId,
        signal: input.signal,
        onProgress
    });

    const json = JSON.parse(rawResp);
    const downloadPage = json?.data?.downloadPage;
    if (json?.status !== "ok" || !downloadPage) {
        throw new Error(`Error en Gofile: ${rawResp.slice(0, 200)}`);
    }

    onProgress({
        taskId: input.taskId,
        provider: "gofile",
        filename: input.filename,
        loaded: input.size,
        total: input.size,
        stage: "done",
        url: downloadPage
    });

    return { url: downloadPage };
}
