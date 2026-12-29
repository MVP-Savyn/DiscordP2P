import { Button } from "@components/Button";
import { copyWithToast } from "@utils/discord";
import { Message } from "@vencord/discord-types";
import { showToast, useEffect, useMemo, useRef, useState } from "@webpack/common";

import { controller } from "../controller";
import { FIXED_WEB_URL } from "../settings";
import type { ParsedShareCard, ShareProviderId, StreamQualityId, SubtitleOrigin } from "../types";

const TEMPLATE_LINE_RE = /(?:\u{1F4E6}\s*)?\*\*(.+?)\*\*\s*\(([^)]+)\)\s*—\s*\[Descargar por ([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gu;
const MARKDOWN_LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)(?:\s*\(([^)]+)\))?/g;
const RAW_URL_RE = /https?:\/\/[^\s<>()]+/g;
const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|mkv|ogv|avi|ts|m2ts)$/i;
const NON_NATIVE_CONTAINER_RE = /\.(mkv|avi|ts|m2ts|wmv|flv)$/i;

interface RemoteSubtitleTrack {
    index: number;
    label: string;
    language?: string;
    languageGroup?: string;
    variantLabel?: string;
    origin?: SubtitleOrigin;
    codec: string;
    isDefault: boolean;
    url: string;
}

interface RemoteAudioTrack {
    index: number;
    label: string;
    language?: string;
    codec: string;
    isDefault: boolean;
}

interface ParsedCue {
    start: number;
    end: number;
    text: string;
}

const QUALITY_OPTIONS: Array<{ id: StreamQualityId; label: string; }> = [
    { id: "orig", label: "Original" },
    { id: "1080p", label: "1080p (8M)" },
    { id: "720p", label: "720p (4M)" },
    { id: "480p", label: "480p (1.5M)" }
];

function CustomP2PIcon() {
    return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="2" width="20" height="20" rx="6" fill="currentColor" fillOpacity="0.14" />
            <path
                d="M12 6.5v7.5m0 0-3-3m3 3 3-3M7.5 16.5h9"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    );
}

function unwrapRedirectorUrl(url: string): { targetUrl: string; filename?: string; provider?: ShareProviderId; } {
    try {
        const u = new URL(url);
        if (u.hostname.endsWith(".github.io") && /\/DiscordP2P\/(?:go|watch)\/?$/i.test(u.pathname)) {
            const rawParams = u.hash.startsWith("#") ? u.hash.slice(1) : u.search.replace(/^\?/, "");
            const params = new URLSearchParams(rawParams);
            const inner = params.get("u");
            if (inner && /^https?:\/\//i.test(inner)) {
                const prov = params.get("p");
                const validProv: ShareProviderId | undefined = prov === "cloudflare" || prov === "webrtc" || prov === "gofile" || prov === "vikingfile" || prov === "litterbox" || prov === "pomf2"
                    ? prov
                    : undefined;
                return {
                    targetUrl: inner,
                    filename: params.get("n") || undefined,
                    provider: validProv
                };
            }
        }
    } catch {
        // ignore invalid URL
    }
    return { targetUrl: url };
}

function isVikingDirectUrl(url: string): boolean {
    try {
        const u = new URL(url);
        return (u.hostname === "vikingfile.com" || u.hostname.endsWith(".vikingfile.com")) && (u.pathname.startsWith("/d/") || u.pathname.startsWith("/download/"));
    } catch {
        return false;
    }
}

function buildWebPlayerUrl(card: ParsedShareCard): string {
    if ((card.provider === "pomf2" || (card.provider === "vikingfile" && isVikingDirectUrl(card.url))) && isVideoCard(card)) {
        const base = FIXED_WEB_URL.replace(/\/+$/, "");
        const params = new URLSearchParams();
        params.set("u", card.url);
        params.set("n", card.filename);
        params.set("p", card.provider);
        return `${base}/watch/#${params.toString()}`;
    }
    return card.url;
}

function detectProviderFromUrl(url: string): ShareProviderId | null {
    const unwrapped = unwrapRedirectorUrl(url);
    if (unwrapped.provider) return unwrapped.provider;
    try {
        const u = new URL(unwrapped.targetUrl);
        if (u.hostname.endsWith(".trycloudflare.com") || u.pathname.startsWith("/dl/") || u.pathname.startsWith("/watch/")) {
            return "cloudflare";
        }
        if (u.hostname === "litter.catbox.moe") {
            return "litterbox";
        }
        if (u.hostname === "pomf2.lain.la") {
            return "pomf2";
        }
        if (u.hostname === "gofile.io" || u.hostname.endsWith(".gofile.io")) {
            return "gofile";
        }
        if (u.hostname === "vikingfile.com" || u.hostname.endsWith(".vikingfile.com") || u.hostname === "vik1ngf1le.online" || u.hostname.endsWith(".vik1ngf1le.online")) {
            return "vikingfile";
        }
        if (u.hash.includes("peer=") && u.hash.includes("key=")) {
            return "webrtc";
        }
    } catch {
        // ignore invalid URL
    }
    return null;
}

function extractCloudflareToken(url: string): { origin: string; token: string; encodedName: string; } | null {
    try {
        const u = new URL(unwrapRedirectorUrl(url).targetUrl);
        const match = /^\/(?:dl|watch)\/([A-Za-z0-9_-]{12,64})(?:\/([^/?#]+))?/.exec(u.pathname);
        if (!match) return null;
        return {
            origin: u.origin,
            token: match[1],
            encodedName: match[2] || "video.mp4"
        };
    } catch {
        return null;
    }
}

export function extractShareCards(content: string): ParsedShareCard[] {
    if (!content) return [];
    const cards: ParsedShareCard[] = [];
    const seenUrls = new Set<string>();

    for (const m of content.matchAll(TEMPLATE_LINE_RE)) {
        const [, filename, sizeText, providerLabel, rawUrl] = m;
        const unwrapped = unwrapRedirectorUrl(rawUrl);
        const url = unwrapped.targetUrl;
        const provider = detectProviderFromUrl(rawUrl) ?? guessProviderByLabel(providerLabel);
        seenUrls.add(rawUrl);
        seenUrls.add(url);
        cards.push({ url, provider, filename: filename || unwrapped.filename || "archivo", sizeText });
    }

    for (const m of content.matchAll(MARKDOWN_LINK_RE)) {
        const [, label, rawUrl, sizeText] = m;
        if (seenUrls.has(rawUrl)) continue;
        const unwrapped = unwrapRedirectorUrl(rawUrl);
        const url = unwrapped.targetUrl;
        if (seenUrls.has(url)) continue;
        const provider = detectProviderFromUrl(rawUrl);
        if (!provider) continue;
        seenUrls.add(rawUrl);
        seenUrls.add(url);
        cards.push({ url, provider, filename: label.trim() || unwrapped.filename || "Archivo compartido", sizeText });
    }

    for (const m of content.matchAll(RAW_URL_RE)) {
        const rawUrl = m[0];
        if (seenUrls.has(rawUrl)) continue;
        const unwrapped = unwrapRedirectorUrl(rawUrl);
        const url = unwrapped.targetUrl;
        if (seenUrls.has(url)) continue;
        const provider = detectProviderFromUrl(rawUrl);
        if (!provider) continue;

        seenUrls.add(rawUrl);
        seenUrls.add(url);
        const u = new URL(url);
        let filename = unwrapped.filename || "Archivo compartido";
        let sizeText: string | undefined;

        if (provider === "cloudflare") {
            const parts = u.pathname.split("/").filter(Boolean);
            if (parts.length >= 3) filename = decodeSafe(parts[2]);
        } else if (provider === "webrtc") {
            const hp = new URLSearchParams(u.hash.slice(1));
            if (hp.get("name")) filename = hp.get("name")!;
            if (hp.get("size")) sizeText = formatSimpleSize(Number(hp.get("size")));
        } else if (provider === "litterbox" || provider === "pomf2") {
            const seg = u.pathname.split("/").filter(Boolean).pop();
            if (seg) filename = seg;
        } else if (provider === "vikingfile") {
            const parts = u.pathname.split("/").filter(Boolean);
            if (parts.length >= 3 && (parts[0] === "d" || parts[0] === "download")) {
                filename = decodeSafe(parts[2]);
            }
        }

        cards.push({ url, provider, filename, sizeText });
    }

    return cards;
}

function guessProviderByLabel(label: string): ShareProviderId {
    const low = label.toLowerCase();
    if (low.includes("litter")) return "litterbox";
    if (low.includes("pomf")) return "pomf2";
    if (low.includes("gofile")) return "gofile";
    if (low.includes("viking") || low.includes("vik1ng")) return "vikingfile";
    if (low.includes("webrtc") || low.includes("p2p")) return "webrtc";
    return "cloudflare";
}

function decodeSafe(str: string): string {
    try { return decodeURIComponent(str); } catch { return str; }
}

function formatSimpleSize(bytes: number): string | undefined {
    if (!Number.isFinite(bytes) || bytes <= 0) return undefined;
    const units = ["B", "KB", "MB", "GB", "TB"];
    let i = 0;
    let v = bytes;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${v.toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
}

function fmtShortTime(sec: number): string {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n: number) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

function isVideoCard(card: ParsedShareCard): boolean {
    if (VIDEO_EXT_RE.test(card.filename)) return true;
    try {
        return VIDEO_EXT_RE.test(new URL(card.url).pathname);
    } catch {
        return false;
    }
}

function parseTimestampSec(raw: string): number {
    const parts = raw.trim().replace(",", ".").split(":");
    if (parts.length === 3) {
        return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
    }
    if (parts.length === 2) {
        return Number(parts[0]) * 60 + Number(parts[1]);
    }
    return Number(raw) || 0;
}

function convertRawSubToVtt(raw: string): string {
    const clean = String(raw || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (/^WEBVTT\b/i.test(clean.trimStart())) return clean;
    if (clean.includes("[Script Info]") && clean.includes("Dialogue:")) {
        const out = ["WEBVTT", ""];
        const fmtAss = (t: string) => {
            const m = /^(\d+):(\d{2}):(\d{2})\.(\d{2})$/.exec(t.trim());
            if (!m) return null;
            return `${String(Number(m[1])).padStart(2, "0")}:${m[2]}:${m[3]}.${m[4]}0`;
        };
        for (const line of clean.split("\n")) {
            if (!line.startsWith("Dialogue:")) continue;
            const p = line.slice(9).split(",");
            if (p.length < 10) continue;
            const s = fmtAss(p[1]);
            const e = fmtAss(p[2]);
            if (!s || !e) continue;
            const txt = p.slice(9).join(",").replace(/\{\\[^}]+\}/g, "").replace(/\\N/g, "\n").trim();
            if (txt) out.push(`${s} --> ${e}`, txt, "");
        }
        return out.join("\n");
    }
    const blocks = clean.split(/\n{2,}/);
    const out = ["WEBVTT", ""];
    for (const b of blocks) {
        const lines = b.split("\n");
        const arrowIdx = lines.findIndex(l => l.includes("-->"));
        if (arrowIdx < 0) continue;
        const timing = lines[arrowIdx].replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
        const body = lines.slice(arrowIdx + 1).filter(Boolean);
        if (body.length) out.push(timing, ...body, "");
    }
    return out.join("\n");
}

function parseVttCues(rawText: string): ParsedCue[] {
    const cues: ParsedCue[] = [];
    const blocks = convertRawSubToVtt(rawText).split(/\n{2,}/);
    for (const block of blocks) {
        const lines = block.split("\n").map(l => l.trimEnd());
        const arrowIdx = lines.findIndex(l => l.includes("-->"));
        if (arrowIdx < 0) continue;
        const [rawStart, rawRest] = lines[arrowIdx].split("-->");
        const rawEnd = (rawRest || "").trim().split(/\s+/)[0];
        const start = parseTimestampSec(rawStart);
        const end = parseTimestampSec(rawEnd);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
        const text = lines
            .slice(arrowIdx + 1)
            .join("\n")
            .replace(/<[^>]+>/g, "")
            .trim();
        if (text) cues.push({ start, end, text });
    }
    cues.sort((a, b) => a.start - b.start);
    return cues;
}

function findActiveCues(cues: ParsedCue[], timeSec: number): string[] {
    if (!cues.length) return [];
    let lo = 0;
    let hi = cues.length - 1;
    let candidate = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (cues[mid].start <= timeSec) {
            candidate = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    if (candidate < 0) return [];
    const out: string[] = [];
    for (let i = Math.max(0, candidate - 5); i <= candidate; i++) {
        if (cues[i].start <= timeSec && cues[i].end >= timeSec) {
            out.push(cues[i].text);
        }
    }
    return out;
}

function originBadgeLabel(origin?: SubtitleOrigin): string {
    if (origin === "opensubtitles") return "OpenSubtitles";
    if (origin === "local") return "Local";
    return "Nativo";
}

function appendAuthParam(url: string, authToken: string): string {
    if (!authToken || url.includes("auth=")) return url;
    return `${url}${url.includes("?") ? "&" : "?"}auth=${encodeURIComponent(authToken)}`;
}

function ShareCardItem({ card }: { card: ParsedShareCard; }) {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const subFileRef = useRef<HTMLInputElement | null>(null);
    const [playing, setPlaying] = useState(false);
    const [videoFailed, setVideoFailed] = useState(false);
    const [videoReady, setVideoReady] = useState(false);
    const [retryAttempt, setRetryAttempt] = useState(0);
    const [subTracks, setSubTracks] = useState<RemoteSubtitleTrack[]>([]);
    const [audioTracks, setAudioTracks] = useState<RemoteAudioTrack[]>([]);
    const [metaResolved, setMetaResolved] = useState(false);
    const [useStream, setUseStream] = useState(false);
    const [audioIdx, setAudioIdx] = useState(0);
    const [quality, setQuality] = useState<StreamQualityId>("orig");
    const [streamStartSec, setStreamStartSec] = useState(0);
    const [forceCompat, setForceCompat] = useState(false);

    // PIN / Expiry state
    const [authToken, setAuthToken] = useState("");
    const [pinLocked, setPinLocked] = useState(false);
    const [pinInput, setPinInput] = useState("");
    const [pinError, setPinError] = useState(false);
    const [pinBusy, setPinBusy] = useState(false);
    const [expiredMsg, setExpiredMsg] = useState<string | null>(null);

    // Subtitles & Flyout state
    const [activeSubIdx, setActiveSubIdx] = useState<number>(-1);
    const [selectedSubLang, setSelectedSubLang] = useState<string>("");
    const [subOffset, setSubOffset] = useState(0);
    const [activeSubText, setActiveSubText] = useState<string>("");
    const cuesCacheRef = useRef<Map<number, ParsedCue[]>>(new Map());
    const [openPop, setOpenPop] = useState<"audio" | "subs" | "quality" | null>(null);

    // Resume playback state
    const [resumeOfferSec, setResumeOfferSec] = useState<number | null>(null);
    const lastResumeSaveRef = useRef(0);

    const cf = useMemo(() => (card.provider === "cloudflare" ? extractCloudflareToken(card.url) : null), [card.url, card.provider]);
    const resumeKey = `dp2p_pos_${cf ? cf.token : card.filename}`;

    useEffect(() => {
        setPlaying(false);
        setVideoFailed(false);
        setVideoReady(false);
        setRetryAttempt(0);
        setSubTracks([]);
        setAudioTracks([]);
        setMetaResolved(false);
        setUseStream(NON_NATIVE_CONTAINER_RE.test(card.filename));
        setAudioIdx(0);
        setQuality("orig");
        setStreamStartSec(0);
        setForceCompat(false);
        setAuthToken("");
        setPinLocked(false);
        setPinInput("");
        setPinError(false);
        setExpiredMsg(null);
        setActiveSubIdx(-1);
        setSelectedSubLang("");
        setSubOffset(0);
        setActiveSubText("");
        setOpenPop(null);
        setResumeOfferSec(null);
        cuesCacheRef.current.clear();
    }, [card.url, card.filename]);

    // Fetch /meta?fast=1 + OpenSubtitles /osubs
    useEffect(() => {
        if (!playing || card.provider !== "cloudflare" || pinLocked || expiredMsg) return;
        if (!cf) {
            setMetaResolved(true);
            return;
        }

        const ac = new AbortController();
        const authQs = authToken ? `&auth=${encodeURIComponent(authToken)}` : "";
        fetch(`${cf.origin}/meta/${cf.token}?fast=1${authQs}`, { signal: ac.signal })
            .then(async r => {
                if (r.status === 401) {
                    setPinLocked(true);
                    setMetaResolved(true);
                    return null;
                }
                if (r.status === 403 || r.status === 404 || r.status === 410) {
                    setExpiredMsg("Este enlace ha caducado o fue revocado.");
                    setMetaResolved(true);
                    return null;
                }
                return r.ok ? r.json() : null;
            })
            .then(data => {
                if (ac.signal.aborted || !data) {
                    if (!ac.signal.aborted && !pinLocked && !expiredMsg) {
                        setMetaResolved(true);
                    }
                    return;
                }

                const audios: RemoteAudioTrack[] = Array.isArray(data.audioTracks) ? data.audioTracks : [];
                const defAudio = audios.find(t => t.isDefault) || audios[0];
                const resolvedAudioIdx = defAudio ? defAudio.index : 0;
                const needsRemux = data.directPlayable === false || resolvedAudioIdx !== 0;

                setAudioTracks(audios);
                setAudioIdx(resolvedAudioIdx);
                setUseStream(needsRemux);

                const nativeSubs: RemoteSubtitleTrack[] = Array.isArray(data.subtitleTracks)
                    ? data.subtitleTracks.map((t: RemoteSubtitleTrack) => ({
                        ...t,
                        origin: t.origin || "native",
                        languageGroup: t.languageGroup || t.label || "Otro",
                        variantLabel: t.variantLabel || "Pista integrada",
                        url: t.url.startsWith("http") ? t.url : `${cf.origin}${t.url}`
                    }))
                    : [];

                setSubTracks(prev => {
                    const locals = prev.filter(x => x.origin === "local");
                    const osubs = prev.filter(x => x.origin === "opensubtitles");
                    return [...nativeSubs, ...osubs, ...locals];
                });

                const defSub = nativeSubs.find(t => t.isDefault);
                if (defSub) {
                    setActiveSubIdx(defSub.index);
                    setSelectedSubLang(defSub.languageGroup || "Otro");
                }
                setMetaResolved(true);

                // Background OpenSubtitles lookup (non-blocking)
                const osubUrl = `${cf.origin}/osubs/${cf.token}${authToken ? `?auth=${encodeURIComponent(authToken)}` : ""}`;
                fetch(osubUrl, { signal: ac.signal })
                    .then(r => (r.ok ? r.json() : null))
                    .then(osData => {
                        if (ac.signal.aborted || !osData?.tracks?.length) return;
                        const osTracks: RemoteSubtitleTrack[] = osData.tracks.map((t: RemoteSubtitleTrack) => ({
                            ...t,
                            origin: "opensubtitles" as const,
                            url: t.url.startsWith("http") ? t.url : `${cf.origin}${t.url}`
                        }));
                        setSubTracks(prev => {
                            const nat = prev.filter(x => x.origin !== "opensubtitles");
                            return [...nat, ...osTracks];
                        });
                    })
                    .catch(() => { /* ignore OpenSubtitles network failure */ });
            })
            .catch(() => {
                if (ac.signal.aborted) return;
                setUseStream(NON_NATIVE_CONTAINER_RE.test(card.filename));
                setMetaResolved(true);
            });

        return () => ac.abort();
    }, [playing, cf, card.provider, card.filename, authToken, pinLocked, expiredMsg]);

    // Check localStorage resume timestamp when video starts playing
    useEffect(() => {
        if (!playing || pinLocked || expiredMsg) return;
        try {
            const raw = localStorage.getItem(resumeKey);
            const sec = Number(raw);
            if (Number.isFinite(sec) && sec > 8) {
                setResumeOfferSec(sec);
            }
        } catch {
            // ignore
        }
    }, [playing, resumeKey, pinLocked, expiredMsg]);

    // Load active subtitle WebVTT cues when activeSubIdx changes
    useEffect(() => {
        if (activeSubIdx < 0) {
            setActiveSubText("");
            return;
        }
        const track = subTracks.find(t => t.index === activeSubIdx);
        if (!track) return;

        if (cuesCacheRef.current.has(track.index)) {
            const v = videoRef.current;
            if (v) {
                const absTime = (useStream || quality !== "orig" ? streamStartSec : 0) + (v.currentTime || 0) - subOffset;
                setActiveSubText(findActiveCues(cuesCacheRef.current.get(track.index)!, absTime).join("\n"));
            }
            return;
        }

        if (track.url.startsWith("local://")) return;
        const ac = new AbortController();
        fetch(appendAuthParam(track.url, authToken), { signal: ac.signal })
            .then(r => (r.ok ? r.text() : ""))
            .then(raw => {
                if (ac.signal.aborted || !raw) return;
                const cues = parseVttCues(raw);
                cuesCacheRef.current.set(track.index, cues);
                const v = videoRef.current;
                if (v) {
                    const absTime = (useStream || quality !== "orig" ? streamStartSec : 0) + (v.currentTime || 0) - subOffset;
                    setActiveSubText(findActiveCues(cues, absTime).join("\n"));
                }
            })
            .catch(() => { /* ignore subtitle fetch error */ });

        return () => ac.abort();
    }, [activeSubIdx, subTracks, authToken]);

    const languageGroups = useMemo(() => {
        const PRIORITY_LANGS = ["Español", "Español (Latino)", "Inglés"];
        const originRank = (o?: SubtitleOrigin) => (o === "local" ? 1 : o === "opensubtitles" ? 2 : 0);
        const byLang = new Map<string, RemoteSubtitleTrack[]>();
        for (const t of subTracks) {
            const grp = t.languageGroup || t.label || "Otro";
            if (!byLang.has(grp)) byLang.set(grp, []);
            byLang.get(grp)!.push(t);
        }
        for (const arr of byLang.values()) {
            arr.sort((a, b) => {
                const oa = originRank(a.origin);
                const ob = originRank(b.origin);
                if (oa !== ob) return oa - ob;
                const da = a.isDefault ? 0 : 1;
                const db = b.isDefault ? 0 : 1;
                if (da !== db) return da - db;
                return a.index - b.index;
            });
        }
        const order = Array.from(byLang.keys()).sort((a, b) => {
            const aNat = (byLang.get(a) || []).some(x => (x.origin || "native") !== "opensubtitles");
            const bNat = (byLang.get(b) || []).some(x => (x.origin || "native") !== "opensubtitles");
            if (aNat !== bNat) return aNat ? -1 : 1;
            const ia = PRIORITY_LANGS.indexOf(a);
            const ib = PRIORITY_LANGS.indexOf(b);
            if (ia !== -1 || ib !== -1) {
                return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
            }
            return a.localeCompare(b);
        });
        return { order, byLang };
    }, [subTracks]);

    async function handleUnlockPin(e: React.FormEvent) {
        e.preventDefault();
        if (!cf || !pinInput.trim() || pinBusy) return;
        setPinBusy(true);
        setPinError(false);
        try {
            const r = await fetch(`${cf.origin}/auth/${cf.token}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ pin: pinInput.trim() })
            });
            if (!r.ok) {
                setPinError(true);
                return;
            }
            const data = await r.json();
            if (data?.auth) {
                setAuthToken(String(data.auth));
                setPinLocked(false);
                setMetaResolved(false);
                setVideoReady(false);
            } else {
                setPinError(true);
            }
        } catch {
            setPinError(true);
        } finally {
            setPinBusy(false);
        }
    }

    function handleLocalSubUpload(file?: File) {
        if (!file) return;
        file.text().then(raw => {
            const cues = parseVttCues(raw);
            if (!cues.length) return;
            const nextIdx = 20000 + subTracks.filter(t => t.origin === "local").length;
            const cleanName = file.name.replace(/\.(srt|vtt|ass|ssa)$/i, "");
            cuesCacheRef.current.set(nextIdx, cues);
            const track: RemoteSubtitleTrack = {
                index: nextIdx,
                label: cleanName,
                languageGroup: "Archivo local",
                variantLabel: cleanName,
                origin: "local",
                codec: "webvtt",
                isDefault: false,
                url: `local://${nextIdx}`
            };
            setSubTracks(prev => [...prev, track]);
            setSelectedSubLang("Archivo local");
            setActiveSubIdx(nextIdx);
            setOpenPop(null);
        }).catch(() => { /* ignore */ });
    }

    function switchStreamParams(nextAudio: number, nextQuality: StreamQualityId) {
        const v = videoRef.current;
        const curAbs = v ? ((useStream || quality !== "orig" ? streamStartSec : 0) + (v.currentTime || 0)) : 0;
        setVideoReady(false);
        setAudioIdx(nextAudio);
        setQuality(nextQuality);
        if (nextQuality !== "orig" || nextAudio !== 0 || NON_NATIVE_CONTAINER_RE.test(card.filename)) {
            setStreamStartSec(Math.floor(curAbs));
        } else {
            setStreamStartSec(0);
        }
        setOpenPop(null);
    }

    const isVikDirect = card.provider === "vikingfile" && isVikingDirectUrl(card.url);
    const canStreamInline = isVideoCard(card) && (card.provider === "cloudflare" || card.provider === "litterbox" || card.provider === "pomf2" || isVikDirect) && !videoFailed;

    if (canStreamInline) {
        const needsMetaWait = Boolean(cf) && !metaResolved;
        const needsStream = Boolean(cf) && (useStream || quality !== "orig" || audioIdx !== 0 || forceCompat);
        const authQs = authToken ? `auth=${encodeURIComponent(authToken)}` : "";
        const baseStream = cf
            ? (needsStream
                ? `${cf.origin}/stream/${cf.token}?a=${audioIdx}&q=${quality}&t=${streamStartSec}${forceCompat ? "&compat=1" : ""}${authQs ? `&${authQs}` : ""}`
                : `${cf.origin}/dl/${cf.token}/${cf.encodedName}?inline=1${authQs ? `&${authQs}` : ""}`)
            : card.url;
        const downloadUrl = cf
            ? `${cf.origin}/dl/${cf.token}/${cf.encodedName}?download=1${authQs ? `&${authQs}` : ""}`
            : card.url;
        const streamUrl = retryAttempt > 0
            ? `${baseStream}${baseStream.includes("?") ? "&" : "?"}r=${retryAttempt}`
            : baseStream;

        const handleVideoError = () => {
            if (pinLocked || expiredMsg) return;
            if (cf && !useStream) {
                setVideoReady(false);
                setUseStream(true);
                setRetryAttempt(0);
                return;
            }
            if (cf && useStream && !forceCompat) {
                setVideoReady(false);
                setForceCompat(true);
                setRetryAttempt(0);
                return;
            }
            if (retryAttempt < 1) {
                const next = retryAttempt + 1;
                window.setTimeout(() => setRetryAttempt(next), 1000);
            } else {
                setVideoFailed(true);
                setPlaying(false);
            }
        };

        const activeLangTracks = selectedSubLang ? (languageGroups.byLang.get(selectedSubLang) ?? []) : [];

        return (
            <div className={playing && !videoReady && !pinLocked && !expiredMsg ? "vc-dp2p-video-wrap vc-dp2p-video-loading-box" : "vc-dp2p-video-wrap"}>
                {!playing ? (
                    <button
                        type="button"
                        className="vc-dp2p-video-poster"
                        onClick={() => setPlaying(true)}
                        aria-label={`Reproducir ${card.filename}`}
                    >
                        <div className="vc-dp2p-video-badge">
                            <CustomP2PIcon />
                            <span>DiscordP2P</span>
                        </div>
                        <div className="vc-dp2p-video-playbtn" aria-hidden="true">
                            <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M8 5.14v14l11-7-11-7z" />
                            </svg>
                        </div>
                        <div className="vc-dp2p-video-caption">
                            <span className="vc-dp2p-video-caption-name" title={card.filename}>{card.filename}</span>
                            {card.sizeText && <span className="vc-dp2p-video-caption-size">{card.sizeText}</span>}
                        </div>
                    </button>
                ) : expiredMsg ? (
                    <div className="vc-dp2p-pin-gate">
                        <div className="vc-dp2p-pin-title">{expiredMsg}</div>
                    </div>
                ) : pinLocked ? (
                    <form className="vc-dp2p-pin-gate" onSubmit={e => void handleUnlockPin(e)}>
                        <div className="vc-dp2p-pin-title">Enlace protegido con PIN</div>
                        <div className="vc-dp2p-pin-form-row">
                            <input
                                type="password"
                                className="vc-dp2p-pin-input"
                                placeholder="Introduce el PIN"
                                value={pinInput}
                                maxLength={32}
                                autoFocus
                                onChange={e => {
                                    setPinInput(e.target.value);
                                    setPinError(false);
                                }}
                            />
                            <button type="submit" className="vc-dp2p-pin-btn" disabled={pinBusy || !pinInput.trim()}>
                                {pinBusy ? "..." : "Desbloquear"}
                            </button>
                        </div>
                        {pinError && <div className="vc-dp2p-pin-err">PIN incorrecto</div>}
                    </form>
                ) : (
                    <>
                        {!videoReady && (
                            <div className="vc-dp2p-video-loading">
                                Conectando con el vídeo...
                            </div>
                        )}
                        {resumeOfferSec && videoReady && (
                            <button
                                type="button"
                                className="vc-dp2p-resume-pill"
                                onClick={() => {
                                    const v = videoRef.current;
                                    if (!needsStream && v && Number.isFinite(v.duration)) {
                                        v.currentTime = resumeOfferSec;
                                    } else {
                                        setStreamStartSec(Math.floor(resumeOfferSec));
                                    }
                                    setResumeOfferSec(null);
                                }}
                            >
                                Continuar en {fmtShortTime(resumeOfferSec)}
                            </button>
                        )}
                        {!needsMetaWait && (
                            <video
                                ref={videoRef}
                                key={streamUrl}
                                className={videoReady ? "vc-dp2p-video-player" : "vc-dp2p-video-player vc-dp2p-video-player-pending"}
                                controls
                                autoPlay
                                playsInline
                                preload="auto"
                                crossOrigin={card.provider === "cloudflare" ? "anonymous" : undefined}
                                src={streamUrl}
                                onLoadedMetadata={() => setVideoReady(true)}
                                onCanPlay={() => setVideoReady(true)}
                                onTimeUpdate={() => {
                                    const v = videoRef.current;
                                    if (!v) return;
                                    const absTime = (needsStream ? streamStartSec : 0) + (v.currentTime || 0);
                                    if (activeSubIdx >= 0) {
                                        const cues = cuesCacheRef.current.get(activeSubIdx);
                                        if (cues) {
                                            const txt = findActiveCues(cues, absTime - subOffset).join("\n");
                                            setActiveSubText(prev => (prev === txt ? prev : txt));
                                        }
                                    }
                                    const now = Date.now();
                                    if (now - lastResumeSaveRef.current > 2500 && absTime > 5) {
                                        lastResumeSaveRef.current = now;
                                        try {
                                            if (Number.isFinite(v.duration) && v.duration > 30 && absTime >= v.duration - 10) {
                                                localStorage.removeItem(resumeKey);
                                            } else {
                                                localStorage.setItem(resumeKey, String(Math.floor(absTime)));
                                            }
                                        } catch { /* ignore */ }
                                    }
                                }}
                                onEnded={() => {
                                    try { localStorage.removeItem(resumeKey); } catch { /* ignore */ }
                                }}
                                onError={handleVideoError}
                            />
                        )}
                        {activeSubText && (
                            <div className="vc-dp2p-inline-subs">{activeSubText}</div>
                        )}
                    </>
                )}

                {playing && !pinLocked && !expiredMsg && cf && (
                    <div className="vc-dp2p-inline-controls">
                        {audioTracks.length > 0 && (
                            <div className="vc-dp2p-ctrl-rel">
                                <button
                                    type="button"
                                    className={`vc-dp2p-inline-btn ${openPop === "audio" ? "active" : ""}`}
                                    onClick={() => setOpenPop(prev => (prev === "audio" ? null : "audio"))}
                                >
                                    Audio
                                </button>
                                {openPop === "audio" && (
                                    <div className="vc-dp2p-inline-pop">
                                        {audioTracks.map(a => (
                                            <button
                                                key={a.index}
                                                type="button"
                                                className={`vc-dp2p-inline-opt ${audioIdx === a.index ? "active" : ""}`}
                                                onClick={() => switchStreamParams(a.index, quality)}
                                            >
                                                {a.label}
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="vc-dp2p-ctrl-rel">
                            <button
                                type="button"
                                className={`vc-dp2p-inline-btn ${activeSubIdx >= 0 || openPop === "subs" ? "active" : ""}`}
                                onClick={() => setOpenPop(prev => (prev === "subs" ? null : "subs"))}
                            >
                                Subs
                            </button>
                            {openPop === "subs" && (
                                <div className="vc-dp2p-inline-pop vc-dp2p-sub-cols">
                                    <div className="vc-dp2p-sub-lang-col">
                                        <button
                                            type="button"
                                            className={`vc-dp2p-inline-opt ${activeSubIdx < 0 ? "active" : ""}`}
                                            onClick={() => {
                                                setActiveSubIdx(-1);
                                                setSelectedSubLang("");
                                                setActiveSubText("");
                                                setOpenPop(null);
                                            }}
                                        >
                                            Desactivados
                                        </button>
                                        <button
                                            type="button"
                                            className="vc-dp2p-inline-opt"
                                            onClick={() => subFileRef.current?.click()}
                                        >
                                            Cargar .srt/.vtt...
                                        </button>
                                        {activeSubIdx >= 0 && (
                                            <div className="vc-dp2p-sub-offset-row">
                                                <button type="button" onClick={() => setSubOffset(v => v - 0.5)}>-0.5s</button>
                                                <span>{subOffset === 0 ? "0.0s" : `${subOffset > 0 ? "+" : ""}${subOffset.toFixed(1)}s`}</span>
                                                <button type="button" onClick={() => setSubOffset(v => v + 0.5)}>+0.5s</button>
                                            </div>
                                        )}
                                        <div className="vc-dp2p-sub-sep" />
                                        {languageGroups.order.length === 0 ? (
                                            <div className="vc-dp2p-sub-empty">Buscando subs...</div>
                                        ) : (
                                            languageGroups.order.map(lang => (
                                                <button
                                                    key={lang}
                                                    type="button"
                                                    className={`vc-dp2p-inline-opt ${selectedSubLang === lang ? "active" : ""}`}
                                                    onClick={() => setSelectedSubLang(lang)}
                                                >
                                                    <span>{lang}</span>
                                                    <span className="vc-dp2p-arrow">›</span>
                                                </button>
                                            ))
                                        )}
                                    </div>
                                    {selectedSubLang && activeLangTracks.length > 0 && (
                                        <div className="vc-dp2p-sub-right-col">
                                            {activeLangTracks.map(t => (
                                                <button
                                                    key={t.index}
                                                    type="button"
                                                    className={`vc-dp2p-inline-opt ${activeSubIdx === t.index ? "active" : ""}`}
                                                    onClick={() => {
                                                        setActiveSubIdx(t.index);
                                                        setOpenPop(null);
                                                    }}
                                                >
                                                    <span>{t.variantLabel || t.label}</span>
                                                    <span className={`vc-dp2p-orig-tag ${t.origin || "native"}`}>
                                                        {originBadgeLabel(t.origin)}
                                                    </span>
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}
                            <input
                                ref={subFileRef}
                                type="file"
                                accept=".srt,.vtt,.ass,.ssa"
                                style={{ display: "none" }}
                                onChange={e => {
                                    handleLocalSubUpload(e.target.files?.[0]);
                                    e.target.value = "";
                                }}
                            />
                        </div>

                        <div className="vc-dp2p-ctrl-rel">
                            <button
                                type="button"
                                className={`vc-dp2p-inline-btn ${quality !== "orig" || openPop === "quality" ? "active" : ""}`}
                                onClick={() => setOpenPop(prev => (prev === "quality" ? null : "quality"))}
                            >
                                {quality === "orig" ? "Calidad" : quality}
                            </button>
                            {openPop === "quality" && (
                                <div className="vc-dp2p-inline-pop">
                                    {QUALITY_OPTIONS.map(q => (
                                        <button
                                            key={q.id}
                                            type="button"
                                            className={`vc-dp2p-inline-opt ${quality === q.id ? "active" : ""}`}
                                            onClick={() => switchStreamParams(audioIdx, q.id)}
                                        >
                                            {q.label}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                )}

                <div className="vc-dp2p-video-overlay">
                    <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => copyWithToast(card.url, "Enlace copiado")}
                    >
                        Copiar
                    </Button>
                    <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => window.open(buildWebPlayerUrl(card), "_blank", "noopener,noreferrer")}
                    >
                        Reproductor web
                    </Button>
                    <Button
                        size="xs"
                        variant="primary"
                        onClick={() => {
                            void controller.startDownload({
                                url: downloadUrl,
                                filename: card.filename,
                                provider: card.provider,
                                threads: 6
                            }).catch((err: any) => {
                                showToast({ text: err?.message || "Error iniciando descarga", variant: "critical" });
                            });
                        }}
                    >
                        Descargar
                    </Button>
                </div>
            </div>
        );
    }

    if (isVideoCard(card) && videoFailed && (card.provider === "pomf2" || card.provider === "cloudflare" || isVikDirect)) {
        const authQs = authToken ? `auth=${encodeURIComponent(authToken)}` : "";
        const dlUrl = cf
            ? `${cf.origin}/dl/${cf.token}/${cf.encodedName}?download=1${authQs ? `&${authQs}` : ""}`
            : card.url;
        return (
            <div className="vc-dp2p-video-fallback">
                <div className="vc-dp2p-video-fallback-info">
                    <span className="vc-dp2p-video-fallback-title" title={card.filename}>{card.filename}</span>
                    <span className="vc-dp2p-video-fallback-sub">No se puede decodificar este formato dentro de Discord.</span>
                </div>
                <div className="vc-dp2p-video-fallback-actions">
                    <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => window.open(buildWebPlayerUrl(card), "_blank", "noopener,noreferrer")}
                    >
                        Reproductor web
                    </Button>
                    <Button
                        size="xs"
                        variant="primary"
                        onClick={() => {
                            void controller.startDownload({
                                url: dlUrl,
                                filename: card.filename,
                                provider: card.provider,
                                threads: 6
                            }).catch((err: any) => {
                                showToast({ text: err?.message || "Error iniciando descarga", variant: "critical" });
                            });
                        }}
                    >
                        Descargar rápido
                    </Button>
                </div>
            </div>
        );
    }

    if (card.provider === "gofile") {
        return (
            <div className="vc-dp2p-gofile-bar">
                <Button
                    size="xs"
                    variant="primary"
                    onClick={() => {
                        void controller.openGofileDownload(card.url, card.filename);
                    }}
                >
                    Descarga rápida (Gofile)
                </Button>
            </div>
        );
    }

    if (card.provider === "vikingfile") {
        return (
            <div className="vc-dp2p-gofile-bar">
                <Button
                    size="xs"
                    variant="primary"
                    onClick={() => {
                        void controller.openVikingFileDownload(card.url, card.filename);
                    }}
                >
                    {isVikDirect ? "Descarga rápida (6 hilos)" : "Descarga rápida (VikingFile)"}
                </Button>
            </div>
        );
    }

    // Only render the inline video player; do not render custom attachment cards in chat
    return null;
}

export function ShareAttachmentCard({ message }: { message: Message; }) {
    const cards = extractShareCards(message.content || "");
    if (!cards.length) return null;

    return (
        <div>
            {cards.map(card => (
                <ShareCardItem key={card.url} card={card} />
            ))}
        </div>
    );
}
