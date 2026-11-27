import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const quitHandlers: Array<() => void> = [];
let quitFired = false;

export function runBeforeQuitHandlers() {
    if (quitFired) return;
    quitFired = true;
    for (const fn of quitHandlers) {
        try { fn(); } catch { /* ignore */ }
    }
}

process.once("SIGINT", () => {
    runBeforeQuitHandlers();
    process.exit(0);
});
process.once("SIGTERM", () => {
    runBeforeQuitHandlers();
    process.exit(0);
});
process.once("exit", () => {
    runBeforeQuitHandlers();
});

function resolveUserDataBase(): string {
    const base = process.platform === "win32"
        ? (process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"))
        : process.platform === "darwin"
            ? path.join(os.homedir(), "Library", "Application Support")
            : (process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"));
    const dir = path.join(base, "DiscordP2P-Standalone");
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
}

export const app = {
    getPath(_name: string): string {
        return resolveUserDataBase();
    },
    once(event: string, listener: () => void) {
        if (event === "before-quit") {
            quitHandlers.push(listener);
        }
    }
};

export const safeStorage = {
    isEncryptionAvailable(): boolean {
        return false;
    },
    encryptString(plain: string): Buffer {
        return Buffer.from(plain, "utf8");
    },
    decryptString(buf: Buffer): string {
        return buf.toString("utf8");
    }
};
