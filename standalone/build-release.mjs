import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";

const rootDir = path.resolve(import.meta.dirname, "..");
const outDir = path.join(rootDir, "release-out");
const vencordDir = path.join(rootDir, "Vencord");
const vencordDist = path.join(vencordDir, "dist");

fs.mkdirSync(outDir, { recursive: true });

// Load esbuild from Vencord's node_modules
const req = createRequire(path.join(vencordDir, "package.json"));
const esbuild = req("esbuild");

const bundlePath = path.join(outDir, "discordp2p-standalone.cjs");
const electronShimPath = path.join(rootDir, "standalone", "electronShim.ts");

console.log("[1/4] Bundling standalone app with esbuild...");
await esbuild.build({
    entryPoints: [path.join(rootDir, "standalone", "main.ts")],
    bundle: true,
    platform: "node",
    target: "node22",
    format: "cjs",
    outfile: bundlePath,
    minify: true,
    plugins: [
        {
            name: "electron-shim",
            setup(build) {
                build.onResolve({ filter: /^electron$/ }, () => ({
                    path: electronShimPath
                }));
            }
        }
    ]
});

console.log("[2/4] Generating Node SEA blob...");
const blobPath = path.join(outDir, "sea-prep.blob");
const seaConfigPath = path.join(outDir, "sea-config.json");
fs.writeFileSync(
    seaConfigPath,
    JSON.stringify({
        main: bundlePath,
        output: blobPath,
        disableExperimentalSEAWarning: true,
        useCodeCache: false
    }, null, 2),
    "utf8"
);

execFileSync(process.execPath, ["--experimental-sea-config", seaConfigPath], { stdio: "inherit" });

console.log("[3/4] Injecting SEA blob into DiscordP2P-Standalone.exe...");
const standaloneExe = path.join(outDir, "DiscordP2P-Standalone.exe");
fs.copyFileSync(process.execPath, standaloneExe);

// Use postject via pnpm dlx / npx to inject the blob into the PE resource
execFileSync(
    process.platform === "win32" ? "cmd.exe" : "npx",
    process.platform === "win32"
        ? ["/c", "npx", "--yes", "postject", standaloneExe, "NODE_SEA_BLOB", blobPath, "--sentinel-fuse", "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2"]
        : ["--yes", "postject", standaloneExe, "NODE_SEA_BLOB", blobPath, "--sentinel-fuse", "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2"],
    { stdio: "inherit" }
);

console.log("[4/4] Packaging DiscordP2P-Vencord-Bundle.zip...");
const bundleStage = path.join(outDir, "vencord-bundle-stage");
fs.rmSync(bundleStage, { recursive: true, force: true });
fs.mkdirSync(bundleStage, { recursive: true });

const distFiles = [
    "patcher.js",
    "preload.js",
    "renderer.js",
    "renderer.css",
    "vencordDesktopMain.js",
    "vencordDesktopPreload.js",
    "vencordDesktopRenderer.js",
    "vencordDesktopRenderer.css"
];
for (const f of distFiles) {
    const src = path.join(vencordDist, f);
    if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(bundleStage, f));
    }
}

const zipPath = path.join(outDir, "DiscordP2P-Vencord-Bundle.zip");
if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
execFileSync(
    "powershell.exe",
    [
        "-NoProfile",
        "-Command",
        `Compress-Archive -Path '${bundleStage}\\*' -DestinationPath '${zipPath}' -Force`
    ],
    { stdio: "inherit" }
);

console.log("STANDALONE_AND_BUNDLE_READY");
console.log("  EXE:", standaloneExe, (fs.statSync(standaloneExe).size / (1024 * 1024)).toFixed(1), "MB");
console.log("  ZIP:", zipPath, (fs.statSync(zipPath).size / 1024).toFixed(0), "KB");
