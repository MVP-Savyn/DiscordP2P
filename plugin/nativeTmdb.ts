import type { TmdbMediaInfo } from "./types";

const RAW_CLEAN_TAGS = [
    "1080p", "720p", "4k", "2160p", "m1080p", "m720p", "microhd", "hd", "bd1080", "m1080", "m720",
    "bluray", "bdrip", "brrip", "h264", "x264", "x265", "h265", "hevc", "bdeditor",
    "web-dl", "webdl", "dvdrip", "screener", "aac", "ac3", "mp3", "dual",
    "hdr", "remux", "atmos", "dts", "rip"
];

let tmdbApiKey = "cd8015c4e4de965057e0282c9d19610f";
const tmdbCache = new Map<string, Promise<TmdbMediaInfo | null>>();

export function setTmdbApiKey(key: string) {
    const clean = String(key || "").trim();
    if (clean !== tmdbApiKey) {
        tmdbApiKey = clean;
        tmdbCache.clear();
    }
}

const VIDEO_EXT_RE = /\.(mkv|mp4|m4v|webm|mov|avi|ts|m2ts|wmv|flv|ogv|mpg|mpeg)$/i;

export function cleanFilenameGeneric(filename: string): string {
    if (!filename) return "";
    let name = filename.replace(VIDEO_EXT_RE, "");
    name = name.replace(/(www\.)?[-a-z0-9]+\.(com|net|org|vip|biz|info|io|tv|me|es|mx|co)/gi, " ");
    name = name.replace(/\[.*?\]|\(.*?\)/g, " ");
    for (const tag of RAW_CLEAN_TAGS) {
        const re = new RegExp(`\\b${tag}\\b`, "gi");
        name = name.replace(re, " ");
    }
    name = name.replace(/[._-]+/g, " ");
    return name.replace(/\s+/g, " ").trim();
}

export function parseMediaFilename(filename: string): {
    cleanTitle: string;
    epInfo: string | null;
    mediaType: "movie" | "tv";
} {
    if (!filename) return { cleanTitle: "", epInfo: null, mediaType: "movie" };
    const nameNoExt = filename.replace(VIDEO_EXT_RE, "");
    const match = /(.*?)[ ._\[\-](?:[Ss](\d+)[Ee](\d+)|(\d+)x(\d+))/i.exec(nameNoExt);
    if (match) {
        const rawTitle = match[1] || "";
        const sNum = Number(match[2] ?? match[4]);
        const eNum = Number(match[3] ?? match[5]);
        return {
            cleanTitle: cleanFilenameGeneric(rawTitle),
            epInfo: `Temporada ${sNum} - Episodio ${eNum}`,
            mediaType: "tv"
        };
    }
    return {
        cleanTitle: cleanFilenameGeneric(filename),
        epInfo: null,
        mediaType: "movie"
    };
}

export async function lookupTmdbForFilename(filename: string): Promise<TmdbMediaInfo | null> {
    const { cleanTitle, epInfo, mediaType } = parseMediaFilename(filename);
    if (!cleanTitle) return null;

    const fallback: TmdbMediaInfo = {
        title: cleanTitle,
        epInfo,
        posterUrl: null,
        tmdbUrl: null,
        mediaType
    };

    if (!tmdbApiKey) return fallback;

    const cacheKey = `${mediaType}:${cleanTitle.toLowerCase()}`;
    const existing = tmdbCache.get(cacheKey);
    if (existing) {
        const cached = await existing;
        return cached ? { ...cached, epInfo } : fallback;
    }

    const task = (async (): Promise<TmdbMediaInfo | null> => {
        const endpoint = mediaType === "tv" ? "search/tv" : "search/movie";
        const viewBase = mediaType === "tv" ? "tv" : "movie";
        const encodedQuery = encodeURIComponent(cleanTitle);
        const urls = [
            `https://api.themoviedb.org/3/${endpoint}?api_key=${encodeURIComponent(tmdbApiKey)}&query=${encodedQuery}&language=es-ES`,
            `https://api.themoviedb.org/3/${endpoint}?api_key=${encodeURIComponent(tmdbApiKey)}&query=${encodedQuery}&language=en-US`
        ];

        for (const url of urls) {
            try {
                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(), 4000);
                const resp = await fetch(url, { signal: ctrl.signal });
                clearTimeout(timer);
                if (!resp.ok) continue;

                const data = await resp.json() as { results?: Array<Record<string, any>>; };
                const first = Array.isArray(data?.results) ? data.results[0] : null;
                if (!first) continue;

                const realTitle = String((mediaType === "tv" ? first.name : first.title) || cleanTitle).trim();
                const rawDate = String((mediaType === "tv" ? first.first_air_date : first.release_date) || "");
                const year = rawDate.split("-")[0];
                const finalTitle = year && /^\d{4}$/.test(year) ? `${realTitle} (${year})` : realTitle;
                const posterPath = typeof first.poster_path === "string" && first.poster_path.startsWith("/")
                    ? first.poster_path
                    : null;
                const posterUrl = posterPath ? `https://image.tmdb.org/t/p/w500${posterPath}` : null;
                const tmdbId = Number(first.id);
                const tmdbUrl = Number.isInteger(tmdbId) && tmdbId > 0
                    ? `https://www.themoviedb.org/${viewBase}/${tmdbId}`
                    : null;

                return {
                    title: finalTitle,
                    epInfo,
                    posterUrl,
                    tmdbUrl,
                    mediaType
                };
            } catch {
                // try fallback language or local cleaned title
            }
        }
        return fallback;
    })();

    tmdbCache.set(cacheKey, task);
    const res = await task;
    if (!res) tmdbCache.delete(cacheKey);
    return res ? { ...res, epInfo } : fallback;
}
