import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";

const rootDir = path.resolve(import.meta.dirname, "..");
const outDir = path.join(rootDir, "rust-standalone", "assets");
const tmpDir = path.join(rootDir, "release-out", "asset-extract");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(tmpDir, { recursive: true });

const req = createRequire(path.join(rootDir, "Vencord", "package.json"));
const esbuild = req("esbuild");

const watchBundle = path.join(tmpDir, "watchHtml.cjs");
const dashBundle = path.join(tmpDir, "dashHtml.cjs");
const electronShimPath = path.join(rootDir, "standalone", "electronShim.ts");

await Promise.all([
    esbuild.build({
        entryPoints: [path.join(rootDir, "plugin", "nativeWatchHtml.ts")],
        bundle: true,
        platform: "node",
        format: "cjs",
        outfile: watchBundle,
        plugins: [
            {
                name: "electron-shim",
                setup(build) {
                    build.onResolve({ filter: /^electron$/ }, () => ({ path: electronShimPath }));
                }
            }
        ]
    }),
    esbuild.build({
        entryPoints: [path.join(rootDir, "standalone", "dashboardHtml.ts")],
        bundle: true,
        platform: "node",
        format: "cjs",
        outfile: dashBundle
    })
]);

const { WATCH_PLAYER_JS, renderWatchPlayerHtml, renderPinPromptHtml } = req(watchBundle);
const { DASHBOARD_HTML } = req(dashBundle);

const watchHtmlTemplate = renderWatchPlayerHtml({
    token: "__DP2P_TOKEN__",
    filename: "__DP2P_FILENAME__",
    size: 123456789
})
    .replaceAll("117.74 MB", "__DP2P_SIZE__")
    .replaceAll("/dl/__DP2P_TOKEN__/__DP2P_FILENAME__", "__DP2P_DL_URL__");

const pinHtmlTemplate = renderPinPromptHtml({
    token: "__DP2P_TOKEN__",
    filename: "__DP2P_FILENAME__",
    size: 123456789
})
    .replaceAll("117.74 MB", "__DP2P_SIZE__");

fs.writeFileSync(path.join(outDir, "watch.js"), WATCH_PLAYER_JS, "utf8");
fs.writeFileSync(path.join(outDir, "watch.html"), watchHtmlTemplate, "utf8");
fs.writeFileSync(path.join(outDir, "pin.html"), pinHtmlTemplate, "utf8");
fs.writeFileSync(path.join(outDir, "dashboard.html"), DASHBOARD_HTML, "utf8");

console.log("ASSETS_EXPORTED:", outDir);
