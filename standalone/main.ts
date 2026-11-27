import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";

import { uploadToGofile, uploadToLitterbox } from "../plugin/nativeHosts";
import { closeRpcBridgeServer, ensureRpcBridgeServer } from "../plugin/nativeRpcBridge";
import {
    ensureHttpServer,
    getAllShares,
    getTunnelState,
    installCloudflared,
    loadPersistedShares,
    regenerateQuickTunnel,
    registerShare,
    startTunnel,
    updateShareStatus,
    waitForUrlReady
} from "../plugin/nativeServer";
import { generateToken, inferMimeType } from "../plugin/nativeUtils";
import { checkLatestRelease, downloadAndLaunchUpdater, type UpdateCheckResult } from "../plugin/nativeUpdater";
import type { LitterboxExpiry, ShareProviderId, ShareRecord } from "../plugin/types";
import { DASHBOARD_HTML } from "./dashboardHtml";
import { getDiscordIpcStatus, startDiscordIpcLoop, stopDiscordIpcLoop } from "./discordIpc";
import { app, runBeforeQuitHandlers } from "./electronShim";

const UI_PORT = 17842;

interface StandaloneConfig {
    litterboxExpiry: LitterboxExpiry;
}

function normalizeExpiry(val: unknown, fallback: LitterboxExpiry = "24h"): LitterboxExpiry {
    return val === "1h" || val === "12h" || val === "24h" || val === "72h" ? val : fallback;
}

function getConfigPath(): string {
    return path.join(app.getPath("userData"), "config.json");
}

function loadConfig(): StandaloneConfig {
    try {
        const raw = JSON.parse(fs.readFileSync(getConfigPath(), "utf8"));
        return { litterboxExpiry: normalizeExpiry(raw?.litterboxExpiry, "24h") };
    } catch {
        return { litterboxExpiry: "24h" };
    }
}

let standaloneConfig: StandaloneConfig = loadConfig();
let latestUpdateInfo: UpdateCheckResult | null = null;

function saveConfig(patch: Partial<StandaloneConfig>): StandaloneConfig {
    standaloneConfig = {
        litterboxExpiry: normalizeExpiry(patch.litterboxExpiry, standaloneConfig.litterboxExpiry)
    };
    try {
        fs.writeFileSync(getConfigPath(), JSON.stringify(standaloneConfig, null, 2), "utf8");
    } catch {
        // ignore write errors
    }
    return standaloneConfig;
}

function openBrowser(url: string) {
    if (process.platform === "win32") {
        spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    } else if (process.platform === "darwin") {
        spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
        spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
}

function copyToClipboard(text: string): Promise<void> {
    if (!text) return Promise.resolve();
    if (process.platform === "win32") {
        return new Promise(resolve => {
            const p = spawn("clip", [], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
            p.once("error", () => resolve());
            p.once("close", () => resolve());
            p.stdin.end(text, "utf8");
        });
    }
    return Promise.resolve();
}

function pickFilesNativeWindows(): Promise<string[]> {
    if (process.platform !== "win32") return Promise.resolve([]);
    const script = [
        "Add-Type -AssemblyName System.Windows.Forms",
        "$d = New-Object System.Windows.Forms.OpenFileDialog",
        "$d.Title = 'Seleccionar archivo(s) para DiscordP2P'",
        "$d.Multiselect = $true",
        "if ($d.ShowDialog() -eq 'OK') { $d.FileNames | ForEach-Object { Write-Output $_ } }"
    ].join("; ");

    return new Promise(resolve => {
        execFile(
            "powershell.exe",
            ["-NoProfile", "-STA", "-Command", script],
            { windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
            (err, stdout) => {
                if (err || !stdout) {
                    resolve([]);
                    return;
                }
                const files = stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
                resolve(files);
            }
        );
    });
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, any>> {
    return new Promise(resolve => {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
            } catch {
                resolve({});
            }
        });
        req.on("error", () => resolve({}));
    });
}

async function shareDiskPaths(
    filePaths: string[],
    provider: ShareProviderId,
    litterboxExpiry?: LitterboxExpiry
): Promise<ShareRecord[]> {
    const valid = filePaths.filter(fp => {
        try { return fs.statSync(fp).isFile(); } catch { return false; }
    });
    if (!valid.length) return [];
    const expiry = normalizeExpiry(litterboxExpiry, standaloneConfig.litterboxExpiry);

    let tunnelPublicUrl: string | null = null;
    if (provider === "cloudflare") {
        let tunnel = await getTunnelState();
        if (!tunnel.cloudflaredInstalled) {
            await installCloudflared();
        }
        tunnel = await startTunnel({ mode: "quick" });
        if (!tunnel.running || !tunnel.publicUrl) {
            throw new Error(tunnel.lastError || "No se pudo iniciar el Túnel Cloudflare.");
        }
        tunnelPublicUrl = tunnel.publicUrl;
    }

    const records: ShareRecord[] = [];
    for (const fp of valid) {
        const stat = await fs.promises.stat(fp);
        const filename = path.basename(fp);
        const mimeType = inferMimeType(filename);

        if (provider === "cloudflare") {
            const token = generateToken(18);
            const isVideo = /\.(mp4|webm|mov|m4v|mkv|ogv)$/i.test(filename);
            const url = `${tunnelPublicUrl}/${isVideo ? "watch" : "dl"}/${token}/${encodeURIComponent(filename)}`;
            const rec = registerShare({
                token,
                filename,
                size: stat.size,
                mimeType,
                lastModified: stat.mtimeMs,
                filePath: fp,
                provider: "cloudflare",
                url
            });
            const ready = await waitForUrlReady(rec.url, 25000);
            if (!ready) {
                throw new Error("El enlace de Cloudflare tardó demasiado en responder. Inténtalo de nuevo.");
            }
            records.push(rec);
        } else if (provider === "litterbox") {
            const res = await uploadToLitterbox(
                { taskId: generateToken(8), filename, size: stat.size, mimeType, filePath: fp, expiry },
                () => {}
            );
            records.push(registerShare({
                filename,
                size: stat.size,
                mimeType,
                lastModified: stat.mtimeMs,
                filePath: fp,
                provider: "litterbox",
                url: res.url,
                expiresAt: res.expiresAt
            }));
        } else {
            const res = await uploadToGofile(
                { taskId: generateToken(8), filename, size: stat.size, mimeType, filePath: fp },
                () => {}
            );
            records.push(registerShare({
                filename,
                size: stat.size,
                mimeType,
                lastModified: stat.mtimeMs,
                filePath: fp,
                provider: "gofile",
                url: res.url
            }));
        }
    }

    const urls = records.map(r => r.url).join("\n");
    if (urls) await copyToClipboard(urls);
    return records;
}

function tryForwardToExistingInstance(cliPaths: string[]): Promise<boolean> {
    return new Promise(resolve => {
        const body = JSON.stringify({ paths: cliPaths, provider: "cloudflare" });
        const req = http.request(
            {
                hostname: "127.0.0.1",
                port: UI_PORT,
                path: cliPaths.length ? "/api/share-paths" : "/api/ping",
                method: cliPaths.length ? "POST" : "GET",
                timeout: 1500,
                headers: cliPaths.length ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}
            },
            res => {
                res.resume();
                resolve(res.statusCode === 200);
            }
        );
        req.on("error", () => resolve(false));
        req.on("timeout", () => {
            req.destroy();
            resolve(false);
        });
        if (cliPaths.length) req.write(body);
        req.end();
    });
}

async function main() {
    const noOpen = process.argv.includes("--no-open");
    const cliPaths = process.argv.slice(2).filter(arg => !arg.startsWith("-") && fs.existsSync(arg));

    // If already running, forward CLI files or just focus the web UI
    const forwarded = await tryForwardToExistingInstance(cliPaths);
    if (forwarded) {
        if (!cliPaths.length && !noOpen) openBrowser(`http://127.0.0.1:${UI_PORT}/`);
        return;
    }

    await ensureHttpServer();
    await ensureRpcBridgeServer();
    loadPersistedShares();
    startDiscordIpcLoop();

    const uiServer = http.createServer(async (req, res) => {
        const parsed = new URL(req.url ?? "/", `http://127.0.0.1:${UI_PORT}`);
        const json = (status: number, data: unknown) => {
            res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            res.end(JSON.stringify(data));
        };

        try {
            if (parsed.pathname === "/" || parsed.pathname === "/app") {
                res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
                res.end(DASHBOARD_HTML);
                return;
            }
            if (parsed.pathname === "/api/ping") {
                json(200, { ok: true });
                return;
            }
            if (parsed.pathname === "/api/status") {
                json(200, {
                    tunnel: await getTunnelState(),
                    shares: getAllShares(),
                    rpc: getDiscordIpcStatus(),
                    config: standaloneConfig,
                    update: latestUpdateInfo
                });
                return;
            }
            if (parsed.pathname === "/api/update/run" && req.method === "POST") {
                const info = latestUpdateInfo || await checkLatestRelease();
                const r = await downloadAndLaunchUpdater(info.installerUrl, info.releaseUrl);
                json(200, { ok: true, ...r });
                return;
            }
            if (parsed.pathname === "/api/config" && req.method === "POST") {
                const body = await readJsonBody(req);
                const updated = saveConfig({ litterboxExpiry: body.litterboxExpiry });
                json(200, { ok: true, config: updated });
                return;
            }
            if (parsed.pathname === "/api/copy" && req.method === "POST") {
                const body = await readJsonBody(req);
                if (typeof body.text === "string") await copyToClipboard(body.text);
                json(200, { ok: true });
                return;
            }
            if (parsed.pathname === "/api/install-cf" && req.method === "POST") {
                await installCloudflared();
                const tunnel = await startTunnel({ mode: "quick" });
                json(200, { ok: true, tunnel });
                return;
            }
            if (parsed.pathname === "/api/tunnel/regen" && req.method === "POST") {
                const result = await regenerateQuickTunnel();
                json(200, { ok: true, ...result });
                return;
            }
            if (parsed.pathname === "/api/share/status" && req.method === "POST") {
                const body = await readJsonBody(req);
                updateShareStatus(String(body.id || ""), body.status);
                json(200, { ok: true });
                return;
            }
            if (parsed.pathname === "/api/share-paths" && req.method === "POST") {
                const body = await readJsonBody(req);
                const paths = Array.isArray(body.paths) ? body.paths.map(String) : [];
                const provider: ShareProviderId = body.provider === "litterbox" || body.provider === "gofile" ? body.provider : "cloudflare";
                const expiry = normalizeExpiry(body.expiry, standaloneConfig.litterboxExpiry);
                const records = await shareDiskPaths(paths, provider, expiry);
                json(200, { ok: true, records });
                return;
            }
            if (parsed.pathname === "/api/pick-and-share" && req.method === "POST") {
                const body = await readJsonBody(req);
                const provider: ShareProviderId = body.provider === "litterbox" || body.provider === "gofile" ? body.provider : "cloudflare";
                const expiry = normalizeExpiry(body.expiry, standaloneConfig.litterboxExpiry);
                const files = await pickFilesNativeWindows();
                if (!files.length) {
                    json(200, { ok: true, canceled: true, records: [] });
                    return;
                }
                const records = await shareDiskPaths(files, provider, expiry);
                json(200, { ok: true, records });
                return;
            }
            json(404, { error: "Not found" });
        } catch (err: any) {
            json(500, { error: err?.message || String(err) });
        }
    });

    await new Promise<void>((resolve, reject) => {
        uiServer.once("error", reject);
        uiServer.listen(UI_PORT, "127.0.0.1", () => resolve());
    });

    const url = `http://127.0.0.1:${UI_PORT}/`;
    console.log("====================================================");
    console.log("  DiscordP2P Standalone (Sin Vencord) activo!");
    console.log(`  Panel de control: ${url}`);
    console.log("  Deja esta ventana abierta mientras compartes.");
    console.log("====================================================");

    // Check GitHub Releases in background for updates
    void checkLatestRelease().then(info => {
        latestUpdateInfo = info;
    }).catch(() => {});

    // Warm up Cloudflare Tunnel in background if already installed
    void getTunnelState().then(t => {
        if (t.cloudflaredInstalled && !t.running) {
            return startTunnel({ mode: "quick" });
        }
    }).catch(() => {});

    if (cliPaths.length > 0) {
        console.log(`Compartiendo ${cliPaths.length} archivo(s) desde la línea de comandos...`);
        try {
            const recs = await shareDiskPaths(cliPaths, "cloudflare");
            for (const r of recs) {
                console.log(`[LISTO Y COPIADO] ${r.filename} -> ${r.url}`);
            }
        } catch (err: any) {
            console.error("[ERROR]", err?.message || err);
        }
    }

    if (!noOpen) openBrowser(url);

    process.once("SIGINT", () => {
        stopDiscordIpcLoop();
        closeRpcBridgeServer();
        runBeforeQuitHandlers();
        uiServer.close();
        process.exit(0);
    });
}

void main().catch(err => {
    console.error("Error fatal en DiscordP2P Standalone:", err);
    process.exit(1);
});
