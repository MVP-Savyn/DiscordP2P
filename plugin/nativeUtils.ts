import { app, safeStorage } from "electron";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as https from "node:https";
import * as path from "node:path";

const MIME_MAP: Record<string, string> = {
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mkv": "video/x-matroska",
    ".mov": "video/quicktime",
    ".avi": "video/x-msvideo",
    ".ts": "video/mp2t",
    ".m2ts": "video/mp2t",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".opus": "audio/opus",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".wav": "audio/wav",
    ".flac": "audio/flac",
    ".aiff": "audio/aiff",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".svg": "image/svg+xml",
    ".bmp": "image/bmp",
    ".pdf": "application/pdf",
    ".zip": "application/zip",
    ".7z": "application/x-7z-compressed",
    ".rar": "application/vnd.rar",
    ".tar": "application/x-tar",
    ".gz": "application/gzip",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".log": "text/plain; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".exe": "application/vnd.microsoft.portable-executable",
    ".iso": "application/x-iso9660-image"
};

export function getDataDir(): string {
    const dir = path.join(app.getPath("userData"), "DiscordP2P");
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
}

export function inferMimeType(filename: string): string {
    const ext = path.extname(filename).toLowerCase();
    return MIME_MAP[ext] ?? "application/octet-stream";
}

export function generateToken(bytes = 18): string {
    return crypto.randomBytes(bytes).toString("base64url");
}

export function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let idx = 0;
    let value = bytes;
    while (value >= 1024 && idx < units.length - 1) {
        value /= 1024;
        idx++;
    }
    return `${value.toFixed(idx === 0 ? 0 : 2)} ${units[idx]}`;
}

export function escapeHtml(str: string): string {
    return str
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

export function encryptSecret(plain: string): { encrypted: boolean; value: string; } {
    try {
        if (safeStorage.isEncryptionAvailable()) {
            return {
                encrypted: true,
                value: safeStorage.encryptString(plain).toString("base64")
            };
        }
    } catch {
        // Fallback below when OS keyring is unavailable
    }
    return { encrypted: false, value: plain };
}

export function decryptSecret(stored: { encrypted: boolean; value: string; }): string {
    if (!stored.encrypted) return stored.value;
    return safeStorage.decryptString(Buffer.from(stored.value, "base64"));
}

export function downloadWithRedirects(url: string, destPath: string, maxRedirects = 8): Promise<void> {
    return new Promise((resolve, reject) => {
        if (maxRedirects < 0) {
            reject(new Error("Too many redirects while downloading file"));
            return;
        }

        const req = https.get(url, {
            headers: { "User-Agent": "DiscordP2P-Vencord/1.0" }
        }, res => {
            const status = res.statusCode ?? 0;
            if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
                res.resume();
                const nextUrl = new URL(res.headers.location, url).toString();
                downloadWithRedirects(nextUrl, destPath, maxRedirects - 1).then(resolve, reject);
                return;
            }
            if (status < 200 || status >= 300) {
                res.resume();
                reject(new Error(`HTTP ${status} downloading ${url}`));
                return;
            }

            const tmpPath = `${destPath}.tmp`;
            const out = fs.createWriteStream(tmpPath);
            res.pipe(out);
            out.on("finish", () => {
                out.close(() => {
                    try {
                        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
                        fs.renameSync(tmpPath, destPath);
                        resolve();
                    } catch (err) {
                        reject(err);
                    }
                });
            });
            out.on("error", err => {
                out.destroy();
                try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
                reject(err);
            });
        });
        req.on("error", reject);
    });
}
