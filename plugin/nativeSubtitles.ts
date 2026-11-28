import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as https from "node:https";
import * as os from "node:os";
import * as path from "node:path";

import { lookupTmdbForFilename } from "./nativeTmdb";
import type { ShareRecord, SubtitleOrigin } from "./types";

export interface SubtitleTrackMeta {
    index: number; // 0-based subtitle stream index (for ffmpeg 0:s:<index>), or 10000+ for remote OpenSubtitles
    id?: string;
    label: string;
    language?: string;
    languageGroup: string;
    variantLabel: string;
    origin: SubtitleOrigin;
    codec: string;
    isDefault: boolean;
    url?: string;
}

export interface AudioTrackMeta {
    index: number; // 0-based audio stream index (for ffmpeg 0:a:<index>)
    label: string;
    language?: string;
    codec: string;
    channels?: number;
    isDefault: boolean;
}

export interface MediaChapterMeta {
    index: number;
    title: string;
    start: number;
    end: number;
}

export interface MediaMeta {
    duration: number;
    width?: number;
    height?: number;
    videoCodec?: string;
    container: string;
    directPlayable: boolean;
    audioTracks: AudioTrackMeta[];
    subtitleTracks: SubtitleTrackMeta[];
    chapters: MediaChapterMeta[];
}

const TEXT_SUBTITLE_CODECS = new Set([
    "subrip",
    "srt",
    "ass",
    "ssa",
    "mov_text",
    "webvtt",
    "text",
    "tx3g",
    "microdvd",
    "jacosub",
    "sami",
    "realtext",
    "subviewer",
    "vplayer"
]);

const BROWSER_SAFE_VIDEO_CODECS = new Set(["h264", "avc1", "hevc", "h265", "hev1", "hvc1", "vp8", "vp9", "av1", "av01"]);
const BROWSER_SAFE_AUDIO_CODECS = new Set(["aac", "mp3", "opus", "vorbis"]);
const MP4_COPY_VIDEO_CODECS = new Set(["h264", "avc1", "hevc", "h265", "hev1", "hvc1", "vp9", "av1", "av01"]);
const MP4_COPY_AUDIO_CODECS = new Set(["aac", "mp3"]);

export type H264EncoderKind = "h264_nvenc" | "h264_amf" | "h264_qsv" | "libx264";

const binaryPathCache = new Map<string, string>();
const metaCache = new Map<string, Promise<MediaMeta | null>>();
const vttCache = new Map<string, Map<number, Buffer>>();
const extractInFlight = new Map<string, Promise<void>>();
const openSubsCache = new Map<string, Promise<SubtitleTrackMeta[]>>();
const openSubUrlsByShare = new Map<string, Map<string, string>>();
const openSubVttCache = new Map<string, Buffer>();
let cachedBestEncoder: Promise<H264EncoderKind> | null = null;

function logMediaDiag(msg: string) {
    try {
        const logPath = path.join(process.env.LOCALAPPDATA || os.tmpdir(), "DiscordP2P", "addon-runtime.log");
        fs.mkdirSync(path.dirname(logPath), { recursive: true });
        fs.appendFileSync(logPath, `[${new Date().toISOString()}] [Media] ${msg}\n`, "utf8");
    } catch {
        // ignore log write failures
    }
    console.warn(`[DiscordP2P Media] ${msg}`);
}

function resolveRealBinaryPath(candidate: string): string {
    try {
        return fs.realpathSync(candidate);
    } catch {
        return candidate;
    }
}

export async function findMediaBinary(name: "ffmpeg" | "ffprobe"): Promise<string | null> {
    const cached = binaryPathCache.get(name);
    if (cached && fs.existsSync(cached)) {
        return cached;
    }
    binaryPathCache.delete(name);

    const exe = process.platform === "win32" ? `${name}.exe` : name;
    const candidates: string[] = [];

    if (process.platform === "win32") {
        const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
        candidates.push(path.join(localAppData, "Microsoft", "WinGet", "Links", exe));
        candidates.push(path.join(localAppData, "Programs", "ffmpeg", "bin", exe));
        candidates.push(path.join("C:\\", "ffmpeg", "bin", exe));
        candidates.push(path.join("C:\\", "Program Files", "ffmpeg", "bin", exe));

        const wingetPkgs = path.join(localAppData, "Microsoft", "WinGet", "Packages");
        try {
            if (fs.existsSync(wingetPkgs)) {
                for (const pkg of fs.readdirSync(wingetPkgs)) {
                    if (!/ffmpeg/i.test(pkg)) continue;
                    const pkgDir = path.join(wingetPkgs, pkg);
                    candidates.push(path.join(pkgDir, "bin", exe));
                    try {
                        for (const sub of fs.readdirSync(pkgDir)) {
                            candidates.push(path.join(pkgDir, sub, "bin", exe));
                        }
                    } catch { /* ignore */ }
                }
            }
        } catch { /* ignore */ }
    } else if (process.platform === "darwin") {
        candidates.push(
            path.join("/opt/homebrew/bin", exe),
            path.join("/usr/local/bin", exe),
            path.join("/opt/local/bin", exe),
            path.join(os.homedir(), "Library", "Application Support", "DiscordP2P", exe)
        );
    } else {
        candidates.push(
            path.join("/usr/bin", exe),
            path.join("/usr/local/bin", exe),
            path.join(os.homedir(), ".local", "bin", exe),
            path.join(os.homedir(), ".local", "share", "DiscordP2P", exe)
        );
    }
    if (process.env.USERPROFILE) {
        candidates.push(path.join(process.env.USERPROFILE, "scoop", "shims", exe));
    }

    for (const c of candidates) {
        if (fs.existsSync(c)) {
            const real = resolveRealBinaryPath(c);
            binaryPathCache.set(name, real);
            return real;
        }
    }

    const whichCmd = process.platform === "win32" ? "where" : "which";
    const resolved = await new Promise<string | null>(resolve => {
        execFile(whichCmd, [name], { timeout: 3000, windowsHide: true }, (err, stdout) => {
            if (!err && stdout) {
                const first = stdout.trim().split(/\r?\n/)[0]?.trim();
                if (first && fs.existsSync(first)) {
                    resolve(resolveRealBinaryPath(first));
                    return;
                }
            }
            resolve(null);
        });
    });

    if (resolved) {
        binaryPathCache.set(name, resolved);
    } else {
        logMediaDiag(`${name} no encontrado en rutas conocidas ni en PATH`);
    }
    return resolved;
}

export function getShareMediaSource(share: ShareRecord, localPort: number, internalSecret?: string): string {
    if (share.filePath && fs.existsSync(share.filePath)) {
        return share.filePath;
    }
    const secParam = internalSecret ? `&_internal=${encodeURIComponent(internalSecret)}` : "";
    const entryRelPath = (share as ShareRecord & { entryRelPath?: string; }).entryRelPath;
    if (entryRelPath) {
        return `http://127.0.0.1:${localPort}/dl-entry/${share.token}?path=${encodeURIComponent(entryRelPath)}&inline=1${secParam}`;
    }
    return `http://127.0.0.1:${localPort}/dl/${share.token}/${encodeURIComponent(share.filename)}?raw=1${secParam}`;
}

const LANG_NAMES: Record<string, string> = {
    es: "Español", spa: "Español", esp: "Español", cas: "Español",
    spl: "Español (Latino)", spn: "Español (Latino)", "es-419": "Español (Latino)",
    en: "Inglés", eng: "Inglés",
    fr: "Francés", fre: "Francés", fra: "Francés",
    ja: "Japonés", jpn: "Japonés", jap: "Japonés",
    de: "Alemán", ger: "Alemán", deu: "Alemán",
    it: "Italiano", ita: "Italiano",
    pt: "Portugués", por: "Portugués", pob: "Portugués (Brasil)",
    ru: "Ruso", rus: "Ruso",
    ko: "Coreano", kor: "Coreano",
    zh: "Chino", chi: "Chino", zho: "Chino", zht: "Chino (Tradicional)",
    ca: "Catalán", cat: "Catalán",
    gl: "Gallego", glg: "Gallego",
    eu: "Euskera", baq: "Euskera", eus: "Euskera",
    pl: "Polaco", pol: "Polaco",
    nl: "Neerlandés", dut: "Neerlandés", nld: "Neerlandés",
    ar: "Árabe", ara: "Árabe",
    tr: "Turco", tur: "Turco",
    sv: "Sueco", swe: "Sueco",
    no: "Noruego", nor: "Noruego",
    da: "Danés", dan: "Danés",
    fi: "Finés", fin: "Finés",
    cs: "Checo", cze: "Checo", ces: "Checo",
    hu: "Húngaro", hun: "Húngaro",
    ro: "Rumano", rum: "Rumano", ron: "Rumano",
    el: "Griego", gre: "Griego", ell: "Griego",
    he: "Hebreo", heb: "Hebreo",
    hi: "Hindi", hin: "Hindi",
    th: "Tailandés", tha: "Tailandés",
    vi: "Vietnamita", vie: "Vietnamita",
    id: "Indonesio", ind: "Indonesio",
    uk: "Ucraniano", ukr: "Ucraniano",
    hr: "Croata", hrv: "Croata",
    sr: "Serbio", srp: "Serbio",
    bg: "Búlgaro", bul: "Búlgaro",
    sl: "Esloveno", slv: "Esloveno",
    sk: "Eslovaco", slo: "Eslovaco", slk: "Eslovaco",
    et: "Estonio", est: "Estonio",
    is: "Islandés", ice: "Islandés", isl: "Islandés",
    fa: "Persa", per: "Persa", fas: "Persa",
    ms: "Malayo", may: "Malayo", msa: "Malayo",
    bs: "Bosnio", bos: "Bosnio"
};

const TITLE_LANG_MATCHERS: Array<[RegExp, string]> = [
    [/latino|latam|es-419/i, "Español (Latino)"],
    [/castellano|espa[ñn]ol|spanish/i, "Español"],
    [/ingl[eé]s|english/i, "Inglés"],
    [/franc[eé]s|french|fran[çc]ais/i, "Francés"],
    [/japon[eé]s|japanese/i, "Japonés"],
    [/alem[aá]n|german|deutsch/i, "Alemán"],
    [/italiano|italian/i, "Italiano"],
    [/portugu[eé]s|portuguese/i, "Portugués"],
    [/catal[aá]n|catal[àa]/i, "Catalán"],
    [/gallego|galego/i, "Gallego"],
    [/euskera|vasco|basque/i, "Euskera"],
    [/ruso|russian/i, "Ruso"],
    [/coreano|korean/i, "Coreano"],
    [/chino|chinese/i, "Chino"],
    [/polaco|polish/i, "Polaco"],
    [/[áa]rabe|arabic/i, "Árabe"],
    [/turco|turkish/i, "Turco"],
    [/neerland[eé]s|holand[eé]s|dutch/i, "Neerlandés"]
];

function buildTrackLabel(
    tags: Record<string, any>,
    fallbackPrefix: string,
    idx: number,
    isForced = false
): {
    label: string;
    languageGroup: string;
    variantLabel: string;
    language?: string;
} {
    const rawLang = String(tags.language || tags.LANGUAGE || "").trim().toLowerCase();
    const rawTitle = String(tags.title || tags.TITLE || "").trim();

    let resolved = "";
    if (/latino|latam|es-419/i.test(rawTitle)) {
        resolved = "Español (Latino)";
    } else if (rawLang && rawLang !== "und" && LANG_NAMES[rawLang]) {
        resolved = LANG_NAMES[rawLang];
    } else {
        for (const [re, name] of TITLE_LANG_MATCHERS) {
            if (re.test(rawTitle)) {
                resolved = name;
                break;
            }
        }
    }

    if (!resolved) {
        if (rawLang && rawLang !== "und") {
            resolved = rawLang.toUpperCase();
        } else {
            resolved = `${fallbackPrefix} ${idx + 1}`;
        }
    }

    const forced = isForced || /forzad|forced/i.test(rawTitle);
    const label = forced && !resolved.includes("Forzados") ? `${resolved} (Forzados)` : resolved;
    let variantLabel = rawTitle && rawTitle.length <= 42 ? rawTitle : "";
    if (forced && !/forzad|forced/i.test(variantLabel)) {
        variantLabel = variantLabel ? `${variantLabel} (Forzados)` : "Forzados";
    }
    if (!variantLabel) {
        variantLabel = "Pista integrada";
    }

    return {
        label,
        languageGroup: resolved,
        variantLabel,
        language: rawLang && rawLang !== "und" ? rawLang.slice(0, 8) : undefined
    };
}

function deduplicateTrackLabels<T extends { label: string; }>(tracks: T[]) {
    const counts = new Map<string, number>();
    for (const t of tracks) {
        counts.set(t.label, (counts.get(t.label) || 0) + 1);
    }
    const seen = new Map<string, number>();
    for (const t of tracks) {
        if ((counts.get(t.label) || 0) > 1) {
            const n = (seen.get(t.label) || 0) + 1;
            seen.set(t.label, n);
            if (n > 1) t.label = `${t.label} ${n}`;
        }
    }
}

export async function probeMediaMeta(share: ShareRecord, localPort: number, internalSecret?: string): Promise<MediaMeta | null> {
    const cached = metaCache.get(share.id);
    if (cached) return cached;

    const task = (async (): Promise<MediaMeta | null> => {
        const ffprobe = await findMediaBinary("ffprobe");
        if (!ffprobe) return null;

        const source = getShareMediaSource(share, localPort, internalSecret);
        const stdout = await new Promise<string>((resolve, reject) => {
            execFile(
                ffprobe,
                ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-show_chapters", source],
                { timeout: 25000, maxBuffer: 6 * 1024 * 1024, windowsHide: true },
                (err, out, serr) => {
                    if (err) {
                        logMediaDiag(`ffprobe fallo (${share.filename}, disk=${Boolean(share.filePath)}): ${err.message} ${String(serr || "").trim()}`.slice(0, 500));
                        reject(err);
                    } else {
                        resolve(out || "{}");
                    }
                }
            );
        }).catch(() => "");

        if (!stdout) return null;

        let parsed: any;
        try {
            parsed = JSON.parse(stdout);
        } catch (err: any) {
            logMediaDiag(`ffprobe JSON invalido (${share.filename}): ${err?.message || err}`);
            return null;
        }

        const streams: any[] = Array.isArray(parsed?.streams) ? parsed.streams : [];
        const rawChapters: any[] = Array.isArray(parsed?.chapters) ? parsed.chapters : [];
        const ext = path.extname(share.filename).toLowerCase();
        const duration = Number(parsed?.format?.duration) || 0;

        let videoCodec: string | undefined;
        let width: number | undefined;
        let height: number | undefined;
        const audioTracks: AudioTrackMeta[] = [];
        const subtitleTracks: SubtitleTrackMeta[] = [];

        let audioIdx = 0;
        let subIdx = 0;

        for (const stream of streams) {
            const type = String(stream?.codec_type || "");
            const codec = String(stream?.codec_name || "").toLowerCase();
            const tags = stream?.tags || {};
            const isDefault = Boolean(stream?.disposition?.default);

            if (type === "video" && !videoCodec && !stream?.disposition?.attached_pic) {
                videoCodec = codec;
                width = Number(stream?.width) || undefined;
                height = Number(stream?.height) || undefined;
            } else if (type === "audio") {
                const info = buildTrackLabel(tags, "Audio", audioIdx, false);
                audioTracks.push({
                    index: audioIdx,
                    label: info.label,
                    language: info.language,
                    codec,
                    channels: Number(stream?.channels) || undefined,
                    isDefault
                });
                audioIdx++;
            } else if (type === "subtitle") {
                if (TEXT_SUBTITLE_CODECS.has(codec)) {
                    const isForced = Boolean(stream?.disposition?.forced);
                    const info = buildTrackLabel(tags, "Subtítulo", subIdx, isForced);
                    subtitleTracks.push({
                        index: subIdx,
                        label: info.label,
                        language: info.language,
                        languageGroup: info.languageGroup,
                        variantLabel: info.variantLabel,
                        origin: "native",
                        codec,
                        isDefault
                    });
                }
                subIdx++;
            }
        }

        deduplicateTrackLabels(audioTracks);
        deduplicateTrackLabels(subtitleTracks);

        const chapters: MediaChapterMeta[] = rawChapters.map((ch, idx) => ({
            index: idx,
            title: String(ch?.tags?.title || `Capítulo ${idx + 1}`),
            start: Number(ch?.start_time) || 0,
            end: Number(ch?.end_time) || 0
        })).filter(c => c.end > c.start);

        const isBrowserContainer = ext === ".mp4" || ext === ".m4v" || ext === ".webm";
        const videoOk = !videoCodec || BROWSER_SAFE_VIDEO_CODECS.has(videoCodec);
        const audioOk = audioTracks.length === 0 || BROWSER_SAFE_AUDIO_CODECS.has(audioTracks[0].codec);
        const directPlayable = isBrowserContainer && videoOk && audioOk && audioTracks.length <= 1;

        return {
            duration,
            width,
            height,
            videoCodec,
            container: ext.replace(".", "") || "bin",
            directPlayable,
            audioTracks,
            subtitleTracks,
            chapters
        };
    })();

    metaCache.set(share.id, task);
    task.then(res => {
        if (!res) metaCache.delete(share.id);
    }).catch(() => {
        metaCache.delete(share.id);
    });
    return task;
}

export async function probeSubtitleTracks(share: ShareRecord, localPort: number, internalSecret?: string): Promise<SubtitleTrackMeta[]> {
    const meta = await probeMediaMeta(share, localPort, internalSecret);
    return meta?.subtitleTracks ?? [];
}

export async function extractSubtitleVtt(
    share: ShareRecord,
    subIndex: number,
    localPort: number,
    internalSecret?: string
): Promise<Buffer | null> {
    if (!Number.isInteger(subIndex) || subIndex < 0 || subIndex > 64) return null;
    const existing = vttCache.get(share.id)?.get(subIndex);
    if (existing) return existing;

    const probed = await probeSubtitleTracks(share, localPort, internalSecret);
    if (!probed.some(t => t.index === subIndex)) return null;

    let job = extractInFlight.get(share.id);
    if (!job) {
        job = (async () => {
            const ffmpeg = await findMediaBinary("ffmpeg");
            if (!ffmpeg) return;

            const tracks = await probeSubtitleTracks(share, localPort, internalSecret);
            const targetTracks = tracks.length > 0
                ? tracks
                : [{
                    index: subIndex,
                    label: "Subtítulo",
                    languageGroup: "Subtítulo",
                    variantLabel: "Pista integrada",
                    origin: "native" as const,
                    codec: "subrip",
                    isDefault: true
                }];

            const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "dp2p-sub-"));
            try {
                const source = getShareMediaSource(share, localPort, internalSecret);
                const args = ["-y", "-v", "error", "-i", source, "-vn", "-an"];
                const outFiles: Array<{ index: number; file: string; }> = [];

                for (const t of targetTracks) {
                    const outFile = path.join(tmpDir, `track-${t.index}.vtt`);
                    args.push("-map", `0:s:${t.index}`, "-f", "webvtt", outFile);
                    outFiles.push({ index: t.index, file: outFile });
                }

                await new Promise<void>((resolve, reject) => {
                    execFile(
                        ffmpeg,
                        args,
                        { timeout: 60000, windowsHide: true },
                        err => (err ? reject(err) : resolve())
                    );
                });

                let map = vttCache.get(share.id);
                if (!map) {
                    map = new Map();
                    vttCache.set(share.id, map);
                }

                for (const o of outFiles) {
                    if (fs.existsSync(o.file)) {
                        map.set(o.index, await fs.promises.readFile(o.file));
                    }
                }
            } finally {
                await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => { /* ignore */ });
            }
        })();

        extractInFlight.set(share.id, job);
        try {
            await job;
        } finally {
            extractInFlight.delete(share.id);
        }
    } else {
        await job;
    }

    return vttCache.get(share.id)?.get(subIndex) ?? null;
}

export function clearSubtitleCacheForShare(shareId: string) {
    metaCache.delete(shareId);
    vttCache.delete(shareId);
    openSubsCache.delete(shareId);
    openSubUrlsByShare.delete(shareId);
    for (const key of openSubVttCache.keys()) {
        if (key.startsWith(`${shareId}:`)) openSubVttCache.delete(key);
    }
}

export async function computeOpenSubtitlesHash(filePath: string, fileSize: number): Promise<string | null> {
    if (!filePath || !Number.isFinite(fileSize) || fileSize < 131072) return null;
    let fh: fs.promises.FileHandle | null = null;
    try {
        fh = await fs.promises.open(filePath, "r");
        const chunk = 65536;
        const head = Buffer.alloc(chunk);
        const tail = Buffer.alloc(chunk);
        await fh.read(head, 0, chunk, 0);
        await fh.read(tail, 0, chunk, fileSize - chunk);

        const mask = 0xffffffffffffffffn;
        let hash = BigInt(fileSize) & mask;
        for (let i = 0; i < chunk; i += 8) {
            hash = (hash + head.readBigUInt64LE(i)) & mask;
            hash = (hash + tail.readBigUInt64LE(i)) & mask;
        }
        return hash.toString(16).padStart(16, "0");
    } catch {
        return null;
    } finally {
        if (fh) await fh.close().catch(() => { /* ignore */ });
    }
}

function fetchHttpsText(urlStr: string, timeoutMs = 4500, redirects = 4): Promise<string> {
    return new Promise((resolve, reject) => {
        if (redirects < 0) {
            reject(new Error("Too many redirects"));
            return;
        }
        const req = https.get(
            urlStr,
            {
                timeout: timeoutMs,
                headers: { "User-Agent": "DiscordP2P/2.5.0" }
            },
            res => {
                const status = res.statusCode ?? 0;
                if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
                    res.resume();
                    const nextUrl = new URL(res.headers.location, urlStr).toString();
                    fetchHttpsText(nextUrl, timeoutMs, redirects - 1).then(resolve, reject);
                    return;
                }
                if (status < 200 || status >= 300) {
                    res.resume();
                    reject(new Error(`HTTP ${status}`));
                    return;
                }
                const chunks: Buffer[] = [];
                res.on("data", (c: Buffer) => chunks.push(c));
                res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
            }
        );
        req.on("timeout", () => req.destroy(new Error("Timeout")));
        req.on("error", reject);
    });
}

export function convertTextSubToVtt(raw: string): string {
    const clean = String(raw || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (/^WEBVTT\b/i.test(clean.trimStart())) {
        return clean;
    }

    // Minimal ASS/SSA dialogue fallback
    if (clean.includes("[Script Info]") && clean.includes("Dialogue:")) {
        const out = ["WEBVTT", ""];
        const fmtAss = (t: string) => {
            const m = /^(\d+):(\d{2}):(\d{2})\.(\d{2})$/.exec(t.trim());
            if (!m) return null;
            const h = String(Number(m[1])).padStart(2, "0");
            return `${h}:${m[2]}:${m[3]}.${m[4]}0`;
        };
        for (const line of clean.split("\n")) {
            if (!line.startsWith("Dialogue:")) continue;
            const parts = line.slice(9).split(",");
            if (parts.length < 10) continue;
            const start = fmtAss(parts[1]);
            const end = fmtAss(parts[2]);
            if (!start || !end) continue;
            const txt = parts.slice(9).join(",").replace(/\{\\[^}]+\}/g, "").replace(/\\N/g, "\n").trim();
            if (txt) {
                out.push(`${start} --> ${end}`, txt, "");
            }
        }
        return out.join("\n");
    }

    // Standard SRT -> WebVTT
    const blocks = clean.split(/\n{2,}/);
    const out = ["WEBVTT", ""];
    for (const block of blocks) {
        const lines = block.split("\n");
        const arrowIdx = lines.findIndex(l => l.includes("-->"));
        if (arrowIdx < 0) continue;
        const timingLine = lines[arrowIdx].replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
        const textLines = lines.slice(arrowIdx + 1).filter(Boolean);
        if (!textLines.length) continue;
        out.push(timingLine, ...textLines, "");
    }
    return out.join("\n");
}

function cleanOsVariantLabel(item: any, rank: number): string {
    if (item?.m === "h") return "Sincronía exacta (Hash)";
    const fmt = String(item?.releaseFormat || "").trim();
    const grp = String(item?.releaseGroup || "").trim();
    const fn = String(item?.subtitleFileName || item?.movieReleaseName || "")
        .replace(/\.(srt|vtt|ass|sub)$/i, "")
        .replace(/[._]+/g, " ")
        .trim();
    const combo = [fmt, grp].filter(Boolean).join(" • ");
    if (combo) return combo.slice(0, 34);
    if (fn) return fn.length > 36 ? (fn.slice(0, 33) + "...") : fn;
    return `Opción #${rank}`;
}

export async function fetchOpenSubtitlesForShare(share: ShareRecord): Promise<SubtitleTrackMeta[]> {
    const existing = openSubsCache.get(share.id);
    if (existing) return existing;

    const task = (async (): Promise<SubtitleTrackMeta[]> => {
        const [hash, tmdb] = await Promise.all([
            share.filePath ? computeOpenSubtitlesHash(share.filePath, share.size) : Promise.resolve(null),
            lookupTmdbForFilename(share.filename).catch(() => null)
        ]);

        const imdbId = tmdb?.imdbId || null;
        if (!imdbId && !hash) return [];

        const type = tmdb?.mediaType === "tv" && tmdb.season && tmdb.episode ? "series" : "movie";
        const contentId = type === "series"
            ? `${imdbId}:${tmdb!.season}:${tmdb!.episode}`
            : (imdbId || "tt0000000");

        const extraParams: string[] = [];
        if (hash) extraParams.push(`videoHash=${hash}`);
        if (share.size > 0) extraParams.push(`videoSize=${share.size}`);
        const extraSeg = extraParams.length ? `/${extraParams.join("&")}` : "";
        const apiUrl = `https://opensubtitles-v3.strem.io/subtitles/${type}/${contentId}${extraSeg}.json`;

        const rawJson = await fetchHttpsText(apiUrl, 4500).catch(() => "");
        if (!rawJson) return [];

        let parsed: any;
        try {
            parsed = JSON.parse(rawJson);
        } catch {
            return [];
        }

        const rawSubs: any[] = Array.isArray(parsed?.subtitles) ? parsed.subtitles : [];
        if (!rawSubs.length) return [];

        const fileTokens = new Set(
            share.filename.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3)
        );
        const scoreSub = (it: any): number => {
            let s = it?.m === "h" ? 1000 : 0;
            const hay = `${it?.movieReleaseName || ""} ${it?.subtitleFileName || ""}`.toLowerCase();
            for (const tok of fileTokens) {
                if (hay.includes(tok)) s += 10;
            }
            return s;
        };

        const sorted = [...rawSubs].sort((a, b) => scoreSub(b) - scoreSub(a));
        const perLangCount = new Map<string, number>();
        const urlMap = new Map<string, string>();
        const tracks: SubtitleTrackMeta[] = [];

        for (let i = 0; i < sorted.length; i++) {
            const it = sorted[i];
            const remoteUrl = typeof it?.url === "string" ? it.url.trim() : "";
            if (!remoteUrl.startsWith("https://")) continue;

            const rawLang = String(it?.lang || "").trim().toLowerCase();
            const langGroup = LANG_NAMES[rawLang] || (rawLang ? rawLang.toUpperCase() : "Otro");
            const count = (perLangCount.get(langGroup) || 0) + 1;
            if (count > 8) continue;
            perLangCount.set(langGroup, count);

            const cleanId = `os_${String(it?.id || i).replace(/[^A-Za-z0-9_-]/g, "")}`;
            urlMap.set(cleanId, remoteUrl);
            const variantLabel = cleanOsVariantLabel(it, count);

            tracks.push({
                index: 10000 + tracks.length,
                id: cleanId,
                label: `${langGroup} — ${variantLabel}`,
                language: rawLang || undefined,
                languageGroup: langGroup,
                variantLabel,
                origin: "opensubtitles",
                codec: "webvtt",
                isDefault: false,
                url: `/sub/${share.token}/${cleanId}.vtt`
            });
        }

        openSubUrlsByShare.set(share.id, urlMap);
        return tracks;
    })();

    openSubsCache.set(share.id, task);
    task.then(res => {
        if (res.length === 0) openSubsCache.delete(share.id);
    }).catch(() => {
        openSubsCache.delete(share.id);
    });
    return task;
}

export async function fetchOpenSubtitleVtt(share: ShareRecord, subId: string): Promise<Buffer | null> {
    const cleanId = String(subId || "").replace(/[^A-Za-z0-9_-]/g, "");
    const cacheKey = `${share.id}:${cleanId}`;
    const cached = openSubVttCache.get(cacheKey);
    if (cached) return cached;

    let urlMap = openSubUrlsByShare.get(share.id);
    if (!urlMap) {
        await fetchOpenSubtitlesForShare(share);
        urlMap = openSubUrlsByShare.get(share.id);
    }
    const remoteUrl = urlMap?.get(cleanId);
    if (!remoteUrl) return null;

    // SSRF guard: only allow official Stremio / OpenSubtitles HTTPS hosts
    try {
        const u = new URL(remoteUrl);
        if (u.protocol !== "https:" || (!u.hostname.endsWith(".strem.io") && !u.hostname.endsWith(".opensubtitles.org"))) {
            return null;
        }
    } catch {
        return null;
    }

    const rawSub = await fetchHttpsText(remoteUrl, 6000).catch(() => "");
    if (!rawSub) return null;
    const vtt = Buffer.from(convertTextSubToVtt(rawSub), "utf8");
    openSubVttCache.set(cacheKey, vtt);
    return vtt;
}

export function canCopyVideoForMp4Remux(videoCodec?: string): boolean {
    if (!videoCodec) return false;
    return MP4_COPY_VIDEO_CODECS.has(videoCodec.toLowerCase());
}

export function canCopyAudioForMp4Remux(audioCodec?: string): boolean {
    if (!audioCodec) return false;
    return MP4_COPY_AUDIO_CODECS.has(audioCodec.toLowerCase());
}

export function getVideoMuxArgs(videoCodec?: string): string[] {
    const codec = (videoCodec || "").toLowerCase();
    if (codec === "hevc" || codec === "h265" || codec === "hev1" || codec === "hvc1") {
        // Explicit hvc1 tag enables GPU hardware decoding (D3D11VA/VideoToolbox) in Chromium/Safari fMP4
        return ["-c:v", "copy", "-tag:v", "hvc1"];
    }
    return ["-c:v", "copy"];
}

export async function probeBestH264Encoder(): Promise<H264EncoderKind> {
    if (cachedBestEncoder) return cachedBestEncoder;
    const ffmpeg = await findMediaBinary("ffmpeg");
    if (!ffmpeg) return "libx264";

    cachedBestEncoder = (async (): Promise<H264EncoderKind> => {
        const candidates: H264EncoderKind[] = ["h264_nvenc", "h264_amf", "h264_qsv"];
        for (const enc of candidates) {
            const ok = await new Promise<boolean>(resolve => {
                execFile(
                    ffmpeg,
                    [
                        "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=320x240:d=0.1",
                        "-vframes", "1", "-c:v", enc, "-f", "null", "-"
                    ],
                    { timeout: 5000, windowsHide: true },
                    err => resolve(!err)
                );
            });
            if (ok) {
                logMediaDiag(`Encoder hardware seleccionado: ${enc}`);
                return enc;
            }
        }
        logMediaDiag("Encoder seleccionado: libx264 (CPU)");
        return "libx264";
    })();
    return cachedBestEncoder;
}
