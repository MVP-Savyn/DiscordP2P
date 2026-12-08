import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";

import type { LitterboxExpiry, ShareRecord, UploadProgress } from "./types";

const RUST_API_PORT = 17842;
const RUST_API_HOST = "127.0.0.1";

let rustAvailableCache: { checkedAt: number; available: boolean; } = { checkedAt: 0, available: false };

function findRustCoreBinary(): string | null {
    const candidates: string[] = [];
    if (process.platform === "win32") {
        const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
        candidates.push(
            path.join(localAppData, "DiscordP2P", "DiscordP2P-Standalone.exe"),
            path.join(localAppData, "DiscordP2P", "discordp2p-core.exe"),
            path.join(__dirname, "DiscordP2P-Standalone.exe"),
            path.join(__dirname, "..", "DiscordP2P-Standalone.exe")
        );
    } else if (process.platform === "darwin") {
        candidates.push(
            "/Library/Application Support/DiscordP2P/discordp2p-core",
            path.join(os.homedir(), "Library", "Application Support", "DiscordP2P", "discordp2p-core")
        );
    } else {
        candidates.push(
            "/usr/bin/discordp2p-core",
            "/usr/share/discordp2p/discordp2p-core",
            path.join(os.homedir(), ".local", "share", "DiscordP2P", "discordp2p-core")
        );
    }
    for (const c of candidates) {
        try {
            if (fs.existsSync(c)) return c;
        } catch {
            // ignore
        }
    }
    return null;
}

function httpJsonRequest<T = any>(
    method: "GET" | "POST",
    reqPath: string,
    body?: any,
    timeoutMs = 5000
): Promise<T> {
    return new Promise((resolve, reject) => {
        const payload = body !== undefined ? Buffer.from(JSON.stringify(body), "utf8") : null;
        const req = http.request(
            {
                hostname: RUST_API_HOST,
                port: RUST_API_PORT,
                path: reqPath,
                method,
                timeout: timeoutMs,
                headers: payload
                    ? {
                        "Content-Type": "application/json",
                        "Content-Length": payload.length
                    }
                    : undefined
            },
            res => {
                const chunks: Buffer[] = [];
                res.on("data", c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
                res.on("end", () => {
                    const text = Buffer.concat(chunks).toString("utf8");
                    const status = res.statusCode ?? 0;
                    let parsed: any = null;
                    try {
                        parsed = text ? JSON.parse(text) : {};
                    } catch {
                        parsed = { raw: text };
                    }
                    if (status < 200 || status >= 300) {
                        reject(new Error(parsed?.error || `Rust core HTTP ${status}`));
                        return;
                    }
                    resolve(parsed as T);
                });
            }
        );
        req.on("timeout", () => {
            req.destroy(new Error("Timeout esperando al motor Rust"));
        });
        req.on("error", reject);
        if (payload) req.write(payload);
        req.end();
    });
}

async function pingRustCore(): Promise<boolean> {
    try {
        const res = await httpJsonRequest<{ ok?: boolean; }>("GET", "/api/ping", undefined, 800);
        return Boolean(res?.ok);
    } catch {
        return false;
    }
}

export async function ensureRustCoreRunning(): Promise<boolean> {
    const now = Date.now();
    if (rustAvailableCache.available && now - rustAvailableCache.checkedAt < 8000) {
        return true;
    }
    if (await pingRustCore()) {
        rustAvailableCache = { checkedAt: now, available: true };
        return true;
    }

    const bin = findRustCoreBinary();
    if (!bin) {
        rustAvailableCache = { checkedAt: now, available: false };
        return false;
    }

    try {
        const child = spawn(bin, ["--daemon"], {
            detached: true,
            stdio: "ignore",
            windowsHide: true
        });
        child.unref();
    } catch {
        rustAvailableCache = { checkedAt: now, available: false };
        return false;
    }

    for (let i = 0; i < 12; i++) {
        await new Promise(r => setTimeout(r, 150));
        if (await pingRustCore()) {
            rustAvailableCache = { checkedAt: Date.now(), available: true };
            return true;
        }
    }

    rustAvailableCache = { checkedAt: Date.now(), available: false };
    return false;
}

export async function uploadViaRustCore(
    input: {
        taskId: string;
        provider: "litterbox" | "gofile";
        filename: string;
        filePath?: string;
        folderPath?: string;
        expiry?: LitterboxExpiry;
    },
    onProgress: (p: UploadProgress) => void
): Promise<{ url: string; expiresAt?: number; } | null> {
    if (!input.filePath && !input.folderPath) return null;
    const ready = await ensureRustCoreRunning();
    if (!ready) return null;

    let stopped = false;
    const pollTimer = setInterval(async () => {
        if (stopped) return;
        try {
            const p = await httpJsonRequest<UploadProgress>(
                "GET",
                `/api/upload/${encodeURIComponent(input.taskId)}`,
                undefined,
                1500
            );
            if (p && p.taskId && !stopped) {
                onProgress(p);
            }
        } catch {
            // ignore transient poll errors
        }
    }, 180);

    try {
        const res = await httpJsonRequest<{ ok?: boolean; record?: ShareRecord; url?: string; expiresAt?: number; }>(
            "POST",
            "/api/upload",
            {
                taskId: input.taskId,
                provider: input.provider,
                filename: input.filename,
                filePath: input.filePath,
                folderPath: input.folderPath,
                expiry: input.expiry || "24h"
            },
            30 * 60 * 1000
        );
        const url = res.url || res.record?.url;
        if (!url) throw new Error("El motor Rust no devolvió la URL de subida.");
        return { url, expiresAt: res.expiresAt ?? res.record?.expiresAt };
    } finally {
        stopped = true;
        clearInterval(pollTimer);
    }
}

export async function cancelRustUpload(taskId: string): Promise<boolean> {
    try {
        const res = await httpJsonRequest<{ ok?: boolean; }>(
            "POST",
            `/api/upload/${encodeURIComponent(taskId)}/cancel`,
            {},
            1500
        );
        return Boolean(res?.ok);
    } catch {
        return false;
    }
}
