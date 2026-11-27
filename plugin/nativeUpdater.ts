import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as https from "node:https";
import * as os from "node:os";
import * as path from "node:path";

import { downloadWithRedirects } from "./nativeUtils";

export const APP_VERSION = "2.3.1";
export const GITHUB_REPO = "MVP-Savyn/DiscordP2P";
export const PROJECT_WEB_URL = "https://mvp-savyn.github.io/DiscordP2P/";
export const DEFAULT_INSTALLER_URL = `https://github.com/${GITHUB_REPO}/releases/latest/download/DiscordP2P-Installer.exe`;
export const DEFAULT_RELEASES_URL = `https://github.com/${GITHUB_REPO}/releases/latest`;

export interface UpdateCheckResult {
    hasUpdate: boolean;
    currentVersion: string;
    latestVersion: string;
    releaseName: string;
    releaseUrl: string;
    installerUrl: string;
    error?: string;
}

function parseSemver(v: string): [number, number, number] {
    const clean = String(v || "").trim().replace(/^v/i, "").split("-")[0];
    const parts = clean.split(".").map(n => parseInt(n, 10) || 0);
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

export function isNewerVersion(latest: string, current: string): boolean {
    const [la, lb, lc] = parseSemver(latest);
    const [ca, cb, cc] = parseSemver(current);
    if (la !== ca) return la > ca;
    if (lb !== cb) return lb > cb;
    return lc > cc;
}

function fetchJson(url: string, timeoutMs = 8000): Promise<any> {
    return new Promise((resolve, reject) => {
        const req = https.get(
            url,
            {
                timeout: timeoutMs,
                headers: {
                    "User-Agent": `DiscordP2P/${APP_VERSION}`,
                    Accept: "application/vnd.github+json"
                }
            },
            res => {
                if ((res.statusCode ?? 0) >= 300 && (res.statusCode ?? 0) < 400 && res.headers.location) {
                    res.resume();
                    void fetchJson(res.headers.location, timeoutMs).then(resolve, reject);
                    return;
                }
                if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) {
                    res.resume();
                    reject(new Error(`GitHub API HTTP ${res.statusCode}`));
                    return;
                }
                const chunks: Buffer[] = [];
                res.on("data", (c: Buffer) => chunks.push(c));
                res.on("end", () => {
                    try {
                        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
                    } catch (e) {
                        reject(e);
                    }
                });
            }
        );
        req.on("timeout", () => {
            req.destroy(new Error("Timeout comprobando actualizaciones"));
        });
        req.on("error", reject);
    });
}

export async function checkLatestRelease(): Promise<UpdateCheckResult> {
    try {
        const data = await fetchJson(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`);
        const latestTag = String(data?.tag_name || "").trim();
        const latestVersion = latestTag.replace(/^v/i, "") || APP_VERSION;
        const releaseUrl = typeof data?.html_url === "string" && data.html_url.startsWith("http")
            ? data.html_url
            : DEFAULT_RELEASES_URL;
        const assets = Array.isArray(data?.assets) ? data.assets : [];
        const installerAsset = assets.find((a: any) =>
            typeof a?.name === "string" && a.name.toLowerCase() === "discordp2p-installer.exe"
        );
        const installerUrl = typeof installerAsset?.browser_download_url === "string"
            ? installerAsset.browser_download_url
            : DEFAULT_INSTALLER_URL;

        return {
            hasUpdate: isNewerVersion(latestVersion, APP_VERSION),
            currentVersion: APP_VERSION,
            latestVersion,
            releaseName: String(data?.name || `v${latestVersion}`),
            releaseUrl,
            installerUrl
        };
    } catch (err: any) {
        return {
            hasUpdate: false,
            currentVersion: APP_VERSION,
            latestVersion: APP_VERSION,
            releaseName: `v${APP_VERSION}`,
            releaseUrl: DEFAULT_RELEASES_URL,
            installerUrl: DEFAULT_INSTALLER_URL,
            error: err?.message || String(err)
        };
    }
}

function openExternalUrl(url: string) {
    if (process.platform === "win32") {
        spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    } else if (process.platform === "darwin") {
        spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
        spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
}

export async function downloadAndLaunchUpdater(
    installerUrl?: string,
    fallbackReleaseUrl?: string
): Promise<{ launched: boolean; path?: string; openedUrl?: string; }> {
    const targetInstaller = installerUrl && /^https:\/\//i.test(installerUrl)
        ? installerUrl
        : DEFAULT_INSTALLER_URL;
    const targetRelease = fallbackReleaseUrl && /^https:\/\//i.test(fallbackReleaseUrl)
        ? fallbackReleaseUrl
        : DEFAULT_RELEASES_URL;

    if (process.platform === "win32") {
        try {
            const destPath = path.join(os.tmpdir(), "DiscordP2P-Installer.exe");
            const tmpPath = destPath + ".part";
            if (fs.existsSync(tmpPath)) {
                try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
            }
            await downloadWithRedirects(targetInstaller, tmpPath);
            if (fs.existsSync(destPath)) {
                try { fs.unlinkSync(destPath); } catch { /* ignore */ }
            }
            fs.renameSync(tmpPath, destPath);
            spawn(destPath, [], { detached: true, stdio: "ignore" }).unref();
            return { launched: true, path: destPath };
        } catch {
            // Fall back to opening the Release page in browser
        }
    }

    openExternalUrl(targetRelease);
    return { launched: false, openedUrl: targetRelease };
}
