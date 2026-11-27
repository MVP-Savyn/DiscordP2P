import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { ShareRecord } from "./types";

export interface SubtitleTrackMeta {
    index: number; // 0-based subtitle stream index (for ffmpeg 0:s:<index>)
    label: string;
    language?: string;
    codec: string;
    isDefault: boolean;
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

const binaryPathCache = new Map<string, string | null>();
const metaCache = new Map<string, Promise<MediaMeta | null>>();
const vttCache = new Map<string, Map<number, Buffer>>();
const extractInFlight = new Map<string, Promise<void>>();
let cachedBestEncoder: Promise<H264EncoderKind> | null = null;

export async function findMediaBinary(name: "ffmpeg" | "ffprobe"): Promise<string | null> {
    if (binaryPathCache.has(name)) {
        return binaryPathCache.get(name) ?? null;
    }

    const exe = process.platform === "win32" ? `${name}.exe` : name;
    const candidates: string[] = [];

    if (process.platform === "win32" && process.env.LOCALAPPDATA) {
        candidates.push(path.join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", exe));
        candidates.push(path.join(process.env.LOCALAPPDATA, "Programs", "ffmpeg", "bin", exe));
    }
    if (process.env.USERPROFILE) {
        candidates.push(path.join(process.env.USERPROFILE, "scoop", "shims", exe));
    }

    for (const c of candidates) {
        if (fs.existsSync(c)) {
            binaryPathCache.set(name, c);
            return c;
        }
    }

    const whichCmd = process.platform === "win32" ? "where" : "which";
    const resolved = await new Promise<string | null>(resolve => {
        execFile(whichCmd, [name], { timeout: 3000, windowsHide: true }, (err, stdout) => {
            if (!err && stdout) {
                const first = stdout.trim().split(/\r?\n/)[0]?.trim();
                if (first && fs.existsSync(first)) {
                    resolve(first);
                    return;
                }
            }
            resolve(null);
        });
    });

    binaryPathCache.set(name, resolved);
    return resolved;
}

export function getShareMediaSource(share: ShareRecord, localPort: number): string {
    if (share.filePath && fs.existsSync(share.filePath)) {
        return share.filePath;
    }
    return `http://127.0.0.1:${localPort}/dl/${share.token}/${encodeURIComponent(share.filename)}?raw=1`;
}

const LANG_NAMES: Record<string, string> = {
    es: "Español", spa: "Español", esp: "Español", cas: "Español",
    en: "Inglés", eng: "Inglés",
    fr: "Francés", fre: "Francés", fra: "Francés",
    ja: "Japonés", jpn: "Japonés", jap: "Japonés",
    de: "Alemán", ger: "Alemán", deu: "Alemán",
    it: "Italiano", ita: "Italiano",
    pt: "Portugués", por: "Portugués",
    ru: "Ruso", rus: "Ruso",
    ko: "Coreano", kor: "Coreano",
    zh: "Chino", chi: "Chino", zho: "Chino",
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
    uk: "Ucraniano", ukr: "Ucraniano"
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

    if (isForced || /forzad|forced/i.test(rawTitle)) {
        if (!resolved.includes("Forzados")) resolved = `${resolved} (Forzados)`;
    }

    return {
        label: resolved,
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

export async function probeMediaMeta(share: ShareRecord, localPort: number): Promise<MediaMeta | null> {
    const cached = metaCache.get(share.id);
    if (cached) return cached;

    const task = (async (): Promise<MediaMeta | null> => {
        const ffprobe = await findMediaBinary("ffprobe");
        if (!ffprobe) return null;

        const source = getShareMediaSource(share, localPort);
        const stdout = await new Promise<string>((resolve, reject) => {
            execFile(
                ffprobe,
                ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", "-show_chapters", source],
                { timeout: 15000, maxBuffer: 6 * 1024 * 1024, windowsHide: true },
                (err, out) => {
                    if (err) reject(err);
                    else resolve(out || "{}");
                }
            );
        }).catch(() => "");

        if (!stdout) return null;

        let parsed: any;
        try {
            parsed = JSON.parse(stdout);
        } catch {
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

export async function probeSubtitleTracks(share: ShareRecord, localPort: number): Promise<SubtitleTrackMeta[]> {
    const meta = await probeMediaMeta(share, localPort);
    return meta?.subtitleTracks ?? [];
}

export async function extractSubtitleVtt(
    share: ShareRecord,
    subIndex: number,
    localPort: number
): Promise<Buffer | null> {
    if (!Number.isInteger(subIndex) || subIndex < 0 || subIndex > 64) return null;
    const existing = vttCache.get(share.id)?.get(subIndex);
    if (existing) return existing;

    const probed = await probeSubtitleTracks(share, localPort);
    if (!probed.some(t => t.index === subIndex)) return null;

    let job = extractInFlight.get(share.id);
    if (!job) {
        job = (async () => {
            const ffmpeg = await findMediaBinary("ffmpeg");
            if (!ffmpeg) return;

            const tracks = await probeSubtitleTracks(share, localPort);
            const targetTracks = tracks.length > 0
                ? tracks
                : [{ index: subIndex, label: "Subtítulo", codec: "subrip", isDefault: true }];

            const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "dp2p-sub-"));
            try {
                const source = getShareMediaSource(share, localPort);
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
    cachedBestEncoder = (async (): Promise<H264EncoderKind> => {
        const ffmpeg = await findMediaBinary("ffmpeg");
        if (!ffmpeg) return "libx264";

        const candidates: H264EncoderKind[] = ["h264_nvenc", "h264_amf", "h264_qsv"];
        for (const enc of candidates) {
            const ok = await new Promise<boolean>(resolve => {
                execFile(
                    ffmpeg,
                    [
                        "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=128x128:d=0.1",
                        "-vframes", "1", "-c:v", enc, "-f", "null", "-"
                    ],
                    { timeout: 3500, windowsHide: true },
                    err => resolve(!err)
                );
            });
            if (ok) return enc;
        }
        return "libx264";
    })();
    return cachedBestEncoder;
}
