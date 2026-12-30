import { app } from "electron";
import { ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export interface IrohStatus {
    available: boolean;
    running: boolean;
    nodeId: string | null;
    bridgePort: number | null;
    binaryPath: string | null;
    error?: string | null;
}

let irohProc: ChildProcess | null = null;
let irohNodeId: string | null = null;
let irohBridgePort: number | null = null;
let irohLastError: string | null = null;
let irohStartPromise: Promise<IrohStatus> | null = null;

export function findIrohBinaryPath(): string | null {
    const exeName = process.platform === "win32" ? "DiscordP2P-Iroh.exe" : "DiscordP2P-Iroh";
    const candidates: string[] = [
        // Prefer the sidecar bundled alongside this plugin version (e.g. SuperCord plugins/DiscordP2P/<ver>/bin/)
        path.join(__dirname, "bin", exeName),
        path.join(__dirname, exeName)
    ];
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
        candidates.push(path.join(localAppData, "DiscordP2P", "bin", exeName));
        candidates.push(path.join(localAppData, "DiscordP2P", "bundles", exeName));
    }
    try {
        candidates.push(path.join(app.getPath("userData"), "DiscordP2P", "bin", exeName));
        candidates.push(path.join(app.getPath("userData"), "DiscordP2P", exeName));
    } catch {
        // ignore
    }

    for (const p of candidates) {
        try {
            if (fs.existsSync(p) && fs.statSync(p).isFile()) {
                return p;
            }
        } catch {
            // ignore
        }
    }
    return null;
}

export function getIrohStatus(): IrohStatus {
    const binaryPath = findIrohBinaryPath();
    return {
        available: Boolean(binaryPath),
        running: Boolean(irohProc && !irohProc.killed && irohNodeId && irohBridgePort),
        nodeId: irohNodeId,
        bridgePort: irohBridgePort,
        binaryPath,
        error: irohLastError
    };
}

export function stopIrohHelper() {
    if (irohProc) {
        try {
            irohProc.stdin?.end();
        } catch {
            // ignore
        }
        try {
            irohProc.kill();
        } catch {
            // ignore
        }
        irohProc = null;
    }
    irohNodeId = null;
    irohBridgePort = null;
}

export async function ensureIrohHelper(localServerPort: number): Promise<IrohStatus> {
    if (irohProc && !irohProc.killed && irohNodeId && irohBridgePort) {
        return getIrohStatus();
    }
    if (irohStartPromise) return irohStartPromise;

    const binaryPath = findIrohBinaryPath();
    if (!binaryPath) {
        irohLastError = "Binario DiscordP2P-Iroh no encontrado.";
        return getIrohStatus();
    }

    irohStartPromise = new Promise<IrohStatus>(resolve => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            irohStartPromise = null;
            resolve(getIrohStatus());
        };

        const timer = setTimeout(() => {
            irohLastError = "Tiempo agotado iniciando motor Iroh.";
            finish();
        }, 12_000);

        try {
            const child = spawn(binaryPath, ["--local-port", String(localServerPort)], {
                stdio: ["pipe", "pipe", "pipe"],
                windowsHide: true
            });
            irohProc = child;
            irohLastError = null;

            let stdoutBuf = "";
            child.stdout?.on("data", chunk => {
                stdoutBuf += chunk.toString("utf8");
                const lines = stdoutBuf.split(/\r?\n/);
                stdoutBuf = lines.pop() ?? "";
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed.startsWith("{")) continue;
                    try {
                        const parsed = JSON.parse(trimmed);
                        if (parsed?.ready && typeof parsed.nodeId === "string" && typeof parsed.bridgePort === "number") {
                            irohNodeId = parsed.nodeId;
                            irohBridgePort = parsed.bridgePort;
                            clearTimeout(timer);
                            finish();
                        }
                    } catch {
                        // ignore non-json stdout
                    }
                }
            });

            child.stderr?.on("data", chunk => {
                const msg = chunk.toString("utf8").trim();
                if (msg) irohLastError = msg.slice(0, 240);
            });

            child.on("error", err => {
                irohLastError = err.message;
                irohProc = null;
                irohNodeId = null;
                irohBridgePort = null;
                clearTimeout(timer);
                finish();
            });

            child.on("exit", () => {
                if (irohProc === child) {
                    irohProc = null;
                    irohNodeId = null;
                    irohBridgePort = null;
                }
                clearTimeout(timer);
                finish();
            });
        } catch (err: any) {
            irohLastError = err?.message || String(err);
            clearTimeout(timer);
            finish();
        }
    });

    return irohStartPromise;
}
