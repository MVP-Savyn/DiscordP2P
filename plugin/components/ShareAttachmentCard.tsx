import { Button } from "@components/Button";
import { copyWithToast } from "@utils/discord";
import { Message } from "@vencord/discord-types";
import { showToast, useEffect, useMemo, useRef, useState } from "@webpack/common";

import { type ChatUploadItem, useChatUpload } from "../chatUploads";
import { controller, formatBytes, Native } from "../controller";
import { FIXED_WEB_URL, PROVIDER_META, settings } from "../settings";
import type { ParsedShareCard, ShareProviderId, StreamQualityId, SubtitleOrigin } from "../types";
import { downloadWebRtcInDiscord, isDiscordP2pWebRtcUrl, parseWebRtcShareUrl, startWebRtcInlineProxy, type WebRtcInlineSession, type WebRTCTurnConfig } from "../webrtc";

function getOptionalTurnConfig(): WebRTCTurnConfig {
    return {
        urls: settings.store.webrtcTurnUrl,
        username: settings.store.webrtcTurnUsername,
        credential: settings.store.webrtcTurnCredential
    };
}

function buildIrohLoopbackUrl(irohNodeId: string | undefined, token: string, targetPath: string): string | null {
    if (!irohNodeId) return null;
    const iroh = controller.getState().iroh;
    if (!iroh?.running || !iroh.bridgePort) return null;
    const qs = new URLSearchParams({
        node: irohNodeId,
        token,
        path: targetPath
    });
    return `http://127.0.0.1:${iroh.bridgePort}/iroh-stream?${qs.toString()}`;
}

let waterClipSeq = 0;

function NativeDiscordFileIcon({ uploadingPct, stage, remoteWaiting }: {
    uploadingPct?: number;
    stage?: "preparing" | "uploading" | "finalizing";
    remoteWaiting?: boolean;
}) {
    const clipId = useMemo(() => `vc-dp2p-doc-clip-${++waterClipSeq}`, []);
    const isUploading = uploadingPct !== undefined || Boolean(remoteWaiting);

    if (!isUploading) {
        return (
            <div className="vc-dp2p-native-file-icon" aria-hidden="true">
                <svg width="36" height="44" viewBox="0 0 36 44" fill="none">
                    <path
                        d="M4.5 0C2.01472 0 0 2.01472 0 4.5V39.5C0 41.9853 2.01472 44 4.5 44H31.5C33.9853 44 36 41.9853 36 39.5V12L24 0H4.5Z"
                        fill="#C9CDFB"
                    />
                    <path
                        d="M24 0L36 12H28.5C26.0147 12 24 9.98528 24 7.5V0Z"
                        fill="#7A86FB"
                    />
                </svg>
            </div>
        );
    }

    const pct = uploadingPct !== undefined ? Math.max(0, Math.min(100, Math.round(uploadingPct))) : 0;
    // Preparing starts calmly at 10%; uploading rises smoothly 10% -> 100%; finalizing stays at 100%.
    // Only remoteWaiting (receiver without progress data) gently bobs.
    const effectivePct = remoteWaiting
        ? 36
        : stage === "preparing"
            ? 10
            : stage === "finalizing"
                ? 100
                : (10 + (pct / 100) * 90);
    const waterY = 44 - (effectivePct / 100) * 44;
    const displayPct = stage === "preparing" ? 0 : stage === "finalizing" ? 100 : pct;

    return (
        <div className="vc-dp2p-native-file-icon is-water" aria-hidden="true">
            <svg width="36" height="44" viewBox="0 0 36 44" fill="none">
                <defs>
                    <clipPath id={clipId}>
                        <path d="M4.5 0C2.01472 0 0 2.01472 0 4.5V39.5C0 41.9853 2.01472 44 4.5 44H31.5C33.9853 44 36 41.9853 36 39.5V12L24 0H4.5Z" />
                    </clipPath>
                    <linearGradient id={`${clipId}-grad`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#38BDF8" />
                        <stop offset="100%" stopColor="#5865F2" />
                    </linearGradient>
                </defs>

                {/* Colorless / empty document base */}
                <path
                    d="M4.5 0.75C2.42893 0.75 0.75 2.42893 0.75 4.5V39.5C0.75 41.5711 2.42893 43.25 4.5 43.25H31.5C33.5711 43.25 35.25 41.5711 35.25 39.5V12.3107L23.6893 0.75H4.5Z"
                    fill="rgba(255, 255, 255, 0.08)"
                    stroke="rgba(201, 205, 251, 0.42)"
                    strokeWidth="1.5"
                />

                {/* Animated rising water waves clipped to document silhouette */}
                <g clipPath={`url(#${clipId})`}>
                    <g
                        className={`vc-dp2p-water-level${remoteWaiting ? " is-bobbing" : ""}`}
                        style={{ transform: `translateY(${waterY.toFixed(2)}px)` }}
                    >
                        <path
                            className="vc-dp2p-water-wave-back"
                            d="M0 3 Q 9 0 18 3 T 36 3 T 54 3 T 72 3 L 72 52 L 0 52 Z"
                            fill="rgba(56, 189, 248, 0.48)"
                        />
                        <path
                            className="vc-dp2p-water-wave-front"
                            d="M0 3 Q 9 6 18 3 T 36 3 T 54 3 T 72 3 L 72 52 L 0 52 Z"
                            fill={`url(#${clipId}-grad)`}
                        />
                    </g>
                </g>

                {/* Folded corner */}
                <path
                    d="M24 0L36 12H28.5C26.0147 12 24 9.98528 24 7.5V0Z"
                    fill="rgba(201, 205, 251, 0.32)"
                />
            </svg>
            {!remoteWaiting && (
                <span className="vc-dp2p-water-pct">
                    {`${displayPct}%`}
                </span>
            )}
        </div>
    );
}

function ChatUploadingFileCard({ item, hideMsgText }: { item: ChatUploadItem; hideMsgText: boolean; }) {
    const pct = item.total > 0 ? Math.min(100, Math.round((item.loaded / item.total) * 100)) : 0;
    const providerName = PROVIDER_META[item.provider]?.name ?? item.provider;
    const subParts: string[] = [formatBytes(item.size)];
    if (item.stage === "preparing") {
        subParts.push(`Preparando (${providerName})...`);
    } else if (item.stage === "finalizing") {
        subParts.push(`Procesando en ${providerName}...`);
    } else if (item.speedBps && item.speedBps > 0) {
        subParts.push(`${formatBytes(item.speedBps)}/s`);
    }

    return (
        <div className={`vc-dp2p-native-file-card is-uploading vc-dp2p-hide-embeds${hideMsgText ? " vc-dp2p-hide-msg-text" : ""}`}>
            <NativeDiscordFileIcon uploadingPct={pct} stage={item.stage} />
            <div className="vc-dp2p-native-file-meta">
                <span className="vc-dp2p-native-file-name is-static" title={item.filename}>
                    {item.filename}
                </span>
                <span className="vc-dp2p-native-file-size">
                    {subParts.join(" • ")}
                </span>
            </div>
            {item.onCancel && (
                <button
                    type="button"
                    className="vc-dp2p-native-file-cancel"
                    title="Cancelar subida"
                    aria-label="Cancelar subida"
                    onClick={item.onCancel}
                >
                    ×
                </button>
            )}
        </div>
    );
}

function RemoteUploadingFileCard({ filename, sizeText, hideMsgText }: {
    filename: string;
    sizeText: string;
    hideMsgText: boolean;
}) {
    return (
        <div className={`vc-dp2p-native-file-card is-uploading vc-dp2p-hide-embeds${hideMsgText ? " vc-dp2p-hide-msg-text" : ""}`}>
            <NativeDiscordFileIcon remoteWaiting />
            <div className="vc-dp2p-native-file-meta">
                <span className="vc-dp2p-native-file-name is-static" title={filename}>
                    {filename}
                </span>
                <span className="vc-dp2p-native-file-size">
                    El archivo se está subiendo a la nube... • {sizeText}
                </span>
            </div>
        </div>
    );
}

function NativeCompletedFileCard({ card, onDownload, onOpenWeb, openWebLabel, openWebTitle }: {
    card: ParsedShareCard;
    onDownload: () => void;
    onOpenWeb?: () => void;
    openWebLabel?: string;
    openWebTitle?: string;
}) {
    const sizeLine = card.sizeText || PROVIDER_META[card.provider]?.name || "";
    return (
        <div className="vc-dp2p-native-file-card">
            <NativeDiscordFileIcon />
            <div className="vc-dp2p-native-file-meta">
                <a
                    href={card.url}
                    className="vc-dp2p-native-file-name"
                    title={`Descargar ${card.filename}`}
                    onClick={e => {
                        e.preventDefault();
                        onDownload();
                    }}
                >
                    {card.filename}
                </a>
                {sizeLine && <span className="vc-dp2p-native-file-size">{sizeLine}</span>}
            </div>
            {onOpenWeb && (
                <button
                    type="button"
                    className="vc-dp2p-native-file-web-btn"
                    title={openWebTitle || `Abrir ${card.filename} en la vista web`}
                    aria-label={openWebTitle || `Abrir ${card.filename} en la vista web`}
                    onClick={e => {
                        e.preventDefault();
                        e.stopPropagation();
                        onOpenWeb();
                    }}
                >
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                        <circle cx="12" cy="12" r="9.5" stroke="currentColor" strokeWidth="1.9" />
                        <path
                            d="M2.8 12h18.4M12 2.5c2.6 2.6 4 5.9 4 9.5s-1.4 6.9-4 9.5c-2.6-2.6-4-5.9-4-9.5s1.4-6.9 4-9.5Z"
                            stroke="currentColor"
                            strokeWidth="1.7"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                    </svg>
                </button>
            )}
        </div>
    );
}

const TEMPLATE_LINE_RE = /(?:\u{1F4E6}\s*)?\*\*(.+?)\*\*\s*\(([^)]+)\)\s*—\s*\[Descargar por ([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gu;
const MARKDOWN_LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)(?:\s*\(([^)]+)\))?/g;
const RAW_URL_RE = /https?:\/\/[^\s<>()]+/g;
const REMOTE_UPLOADING_RE = /^Subiendo\s+(.+?)\s+\(([^)]+)\)\.\.\.$/;
const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|mkv|ogv|avi|ts|m2ts)$/i;
const ZIP_EXT_RE = /\.zip$/i;
const NON_NATIVE_CONTAINER_RE = /\.(mkv|avi|ts|m2ts|wmv|flv)$/i;

function isZipCard(card: ParsedShareCard): boolean {
    if (ZIP_EXT_RE.test(card.filename)) return true;
    const webrtcName = parseWebRtcShareUrl(card.url)?.filename;
    if (webrtcName && ZIP_EXT_RE.test(webrtcName)) return true;
    try {
        const pathname = decodeURIComponent(new URL(card.url).pathname);
        if (ZIP_EXT_RE.test(pathname)) return true;
    } catch {
        // ignore invalid URL
    }
    return false;
}

function extractRemoteUploadingInfo(content: string): { filename: string; sizeText: string; isPure: boolean; } | null {
    const lines = content.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (!lines.length) return null;
    for (const line of lines) {
        const m = REMOTE_UPLOADING_RE.exec(line);
        if (m) {
            return {
                filename: m[1].trim(),
                sizeText: m[2].trim(),
                isPure: lines.length === 1
            };
        }
    }
    return null;
}

function isPureShareMessage(content: string, cards: ParsedShareCard[]): boolean {
    if (!cards.length) return false;
    let remaining = content;
    remaining = remaining.replace(TEMPLATE_LINE_RE, "");
    remaining = remaining.replace(MARKDOWN_LINK_RE, "");
    for (const c of cards) {
        if (c.url) remaining = remaining.replaceAll(c.url, "");
    }
    remaining = remaining.replace(/\([^)]*\)/g, "").trim();
    return remaining.length === 0;
}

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
        if (u.protocol !== "https:" && u.protocol !== "http:") {
            return null;
        }
        if (isDiscordP2pWebRtcUrl(u)) {
            return "webrtc";
        }
        if (u.hostname.endsWith(".trycloudflare.com")) {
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
        // Only match custom Cloudflare named tunnel URLs (/dl/<token>/<file> or /watch/<token>/<file>),
        // ignoring GitHub Pages and CinemaCord watch links.
        const isGithubPages = u.hostname === "github.io" || u.hostname.endsWith(".github.io");
        const isCinemaCord = /cinemacord/i.test(u.hostname) || /^\/cinemacord(?:\/|$)/i.test(u.pathname);
        if (!isGithubPages && !isCinemaCord && /^\/(?:dl|watch)\/[A-Za-z0-9_-]{16,64}\/[^/?#]+$/.test(u.pathname)) {
            return "cloudflare";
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

    // WebRTC inline playback state (remote peer via loopback Range proxy)
    const [webrtcProxyUrl, setWebrtcProxyUrl] = useState<string>("");
    const [webrtcConnecting, setWebrtcConnecting] = useState(false);
    const [webrtcError, setWebrtcError] = useState<string | null>(null);
    const webrtcSessionRef = useRef<WebRtcInlineSession | null>(null);
    const [remoteRemux, setRemoteRemux] = useState(false);
    const [remoteCompat, setRemoteCompat] = useState(false);

    // Duration & custom inline seekbar state (so remuxed/streamed videos know exact duration & jump anywhere!)
    const [totalDuration, setTotalDuration] = useState(0);
    const [absTimeSec, setAbsTimeSec] = useState(0);
    const [isPaused, setIsPaused] = useState(false);
    const [isMuted, setIsMuted] = useState(false);
    const [volume, setVolume] = useState(1);

    const cf = useMemo(() => (card.provider === "cloudflare" ? extractCloudflareToken(card.url) : null), [card.url, card.provider]);
    const webrtcInfo = useMemo(() => (card.provider === "webrtc" ? parseWebRtcShareUrl(card.url) : null), [card.url, card.provider]);

    // If this WebRTC video belongs to the local user (sender), play directly from 127.0.0.1 with zero WebRTC overhead!
    const localWebRtcCf = useMemo(() => {
        if (!webrtcInfo) return null;
        const st = controller.getState();
        if (!st.port) return null;
        const local = st.shares.find(s => s.provider === "webrtc" && s.token === webrtcInfo.token && s.status === "active");
        if (!local) return null;
        return {
            origin: `http://127.0.0.1:${st.port}`,
            token: local.token,
            encodedName: encodeURIComponent(local.filename)
        };
    }, [webrtcInfo, playing]);

    const streamHost = cf || localWebRtcCf;
    const resumeKey = `dp2p_pos_${streamHost ? streamHost.token : (webrtcInfo ? webrtcInfo.token : card.filename)}`;

    useEffect(() => {
        webrtcSessionRef.current?.close();
        webrtcSessionRef.current = null;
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
        setWebrtcProxyUrl("");
        setWebrtcConnecting(false);
        setWebrtcError(null);
        setRemoteRemux(false);
        setRemoteCompat(false);
        setTotalDuration(0);
        setAbsTimeSec(0);
        setIsPaused(false);
        cuesCacheRef.current.clear();
    }, [card.url, card.filename]);

    // Tear down remote WebRTC proxy session on unmount
    useEffect(() => {
        return () => {
            webrtcSessionRef.current?.close();
            webrtcSessionRef.current = null;
        };
    }, []);

    // Connect remote P2P inline stream: prefer Iroh QUIC when available, fallback to WebRTC
    useEffect(() => {
        if (!playing || card.provider !== "webrtc" || localWebRtcCf || !webrtcInfo) return;
        let cancelled = false;
        setWebrtcConnecting(true);
        setWebrtcError(null);
        setWebrtcProxyUrl("");
        setVideoReady(false);

        const connect = async () => {
            if (webrtcInfo.irohNodeId) {
                const irohPath = `/dl/${encodeURIComponent(webrtcInfo.token)}/${encodeURIComponent(webrtcInfo.filename)}`;
                let irohUrl = buildIrohLoopbackUrl(webrtcInfo.irohNodeId, webrtcInfo.token, irohPath);
                if (!irohUrl) {
                    const ensured = await Native.ensureIroh().catch(() => null);
                    if (ensured?.running && ensured.bridgePort) {
                        const qs = new URLSearchParams({
                            node: webrtcInfo.irohNodeId,
                            token: webrtcInfo.token,
                            path: irohPath
                        });
                        irohUrl = `http://127.0.0.1:${ensured.bridgePort}/iroh-stream?${qs.toString()}`;
                    }
                }
                if (irohUrl && !cancelled) {
                    try {
                        const ac = new AbortController();
                        const t = window.setTimeout(() => ac.abort(), 6000);
                        const probe = await fetch(irohUrl, { method: "HEAD", signal: ac.signal });
                        clearTimeout(t);
                        if (probe.ok && !cancelled) {
                            setWebrtcProxyUrl(irohUrl);
                            setWebrtcConnecting(false);
                            setMetaResolved(true);
                            return;
                        }
                    } catch {
                        // Fall back cleanly to WebRTC
                    }
                }
            }

            if (cancelled) return;
            const { proxyUrl, session } = await startWebRtcInlineProxy(
                card.url,
                meta => Native.createP2pStreamProxy(meta),
                streamId => { void Native.closeP2pStreamProxy(streamId); },
                getOptionalTurnConfig()
            );
            if (cancelled) {
                session.close();
                return;
            }
            webrtcSessionRef.current = session;
            setWebrtcProxyUrl(proxyUrl);
            setWebrtcConnecting(false);
            setMetaResolved(true);
        };

        void connect().catch((err: any) => {
            if (cancelled) return;
            setWebrtcConnecting(false);
            setWebrtcError(err?.message || "No se pudo conectar por P2P (emisor desconectado).");
        });

        return () => {
            cancelled = true;
            webrtcSessionRef.current?.close();
            webrtcSessionRef.current = null;
        };
    }, [playing, card.provider, card.url, localWebRtcCf, webrtcInfo]);

    // Fetch /meta?fast=1 + OpenSubtitles /osubs (for Cloudflare tunnels & local sender WebRTC videos)
    useEffect(() => {
        if (!playing || (card.provider !== "cloudflare" && !localWebRtcCf) || pinLocked || expiredMsg) return;
        if (!streamHost) {
            setMetaResolved(true);
            return;
        }

        const ac = new AbortController();
        const authQs = authToken ? `&auth=${encodeURIComponent(authToken)}` : "";
        fetch(`${streamHost.origin}/meta/${streamHost.token}?fast=1${authQs}`, { signal: ac.signal })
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

                if (Number.isFinite(Number(data.duration)) && Number(data.duration) > 0) {
                    setTotalDuration(Number(data.duration));
                }
                setAudioTracks(audios);
                setAudioIdx(resolvedAudioIdx);
                setUseStream(needsRemux);

                const nativeSubs: RemoteSubtitleTrack[] = Array.isArray(data.subtitleTracks)
                    ? data.subtitleTracks.map((t: RemoteSubtitleTrack) => ({
                        ...t,
                        origin: t.origin || "native",
                        languageGroup: t.languageGroup || t.label || "Otro",
                        variantLabel: t.variantLabel || "Pista integrada",
                        url: t.url.startsWith("http") ? t.url : `${streamHost.origin}${t.url}`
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
                const osubUrl = `${streamHost.origin}/osubs/${streamHost.token}${authToken ? `?auth=${encodeURIComponent(authToken)}` : ""}`;
                fetch(osubUrl, { signal: ac.signal })
                    .then(r => (r.ok ? r.json() : null))
                    .then(osData => {
                        if (ac.signal.aborted || !osData?.tracks?.length) return;
                        const osTracks: RemoteSubtitleTrack[] = osData.tracks.map((t: RemoteSubtitleTrack) => ({
                            ...t,
                            origin: "opensubtitles" as const,
                            url: t.url.startsWith("http") ? t.url : `${streamHost.origin}${t.url}`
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
    }, [playing, streamHost, card.provider, card.filename, authToken, pinLocked, expiredMsg, localWebRtcCf]);

    // Probe exact video duration in background for remote Pomf2/VikingFile/WebRTC streams
    useEffect(() => {
        if (!playing || streamHost || totalDuration > 0 || pinLocked || expiredMsg) return;
        const probeTarget = card.provider === "webrtc" ? webrtcProxyUrl : card.url;
        const localPort = controller.getState().port;
        if (!probeTarget || !localPort) return;
        const ac = new AbortController();
        fetch(`http://127.0.0.1:${localPort}/remote-probe?u=${encodeURIComponent(probeTarget)}`, { signal: ac.signal })
            .then(r => (r.ok ? r.json() : null))
            .then(data => {
                if (!ac.signal.aborted && Number.isFinite(Number(data?.duration)) && Number(data.duration) > 0) {
                    setTotalDuration(Number(data.duration));
                }
            })
            .catch(() => { /* ignore probe failure */ });
        return () => ac.abort();
    }, [playing, streamHost, card.provider, card.url, webrtcProxyUrl, totalDuration, pinLocked, expiredMsg]);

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
        if (!streamHost || !pinInput.trim() || pinBusy) return;
        setPinBusy(true);
        setPinError(false);
        try {
            const r = await fetch(`${streamHost.origin}/auth/${streamHost.token}`, {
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
    const isWebRtcVideo = card.provider === "webrtc" && Boolean(webrtcInfo) && isVideoCard(card);
    const canStreamInline = isVideoCard(card) && (card.provider === "cloudflare" || card.provider === "litterbox" || card.provider === "pomf2" || isVikDirect || isWebRtcVideo) && !videoFailed;

    if (canStreamInline) {
        const waitingWebRtcProxy = isWebRtcVideo && !localWebRtcCf && (webrtcConnecting || (!webrtcProxyUrl && !webrtcError));
        const needsMetaWait = (Boolean(streamHost) && !metaResolved) || waitingWebRtcProxy;
        const needsStream = Boolean(streamHost) && (useStream || quality !== "orig" || audioIdx !== 0 || forceCompat);
        const authQs = authToken ? `auth=${encodeURIComponent(authToken)}` : "";
        const rawRemoteSource = isWebRtcVideo ? webrtcProxyUrl : card.url;
        const localPort = controller.getState().port;
        const baseStream = streamHost
            ? (needsStream
                ? `${streamHost.origin}/stream/${streamHost.token}?a=${audioIdx}&q=${quality}&t=${streamStartSec}${forceCompat ? "&compat=1" : ""}${authQs ? `&${authQs}` : ""}`
                : `${streamHost.origin}/dl/${streamHost.token}/${streamHost.encodedName}?inline=1${authQs ? `&${authQs}` : ""}`)
            : (remoteRemux && localPort && rawRemoteSource
                ? `http://127.0.0.1:${localPort}/remote-stream?u=${encodeURIComponent(rawRemoteSource)}${streamStartSec > 0 ? `&t=${streamStartSec}` : ""}${remoteCompat ? "&compat=1" : ""}`
                : rawRemoteSource);
        const downloadUrl = streamHost
            ? `${streamHost.origin}/dl/${streamHost.token}/${streamHost.encodedName}?download=1${authQs ? `&${authQs}` : ""}`
            : card.url;
        const streamUrl = baseStream && retryAttempt > 0
            ? `${baseStream}${baseStream.includes("?") ? "&" : "?"}r=${retryAttempt}`
            : baseStream;

        const handleVideoError = () => {
            if (pinLocked || expiredMsg || webrtcError) return;
            if (streamHost && !useStream) {
                setVideoReady(false);
                setUseStream(true);
                setRetryAttempt(0);
                return;
            }
            if (streamHost && useStream && !forceCompat) {
                setVideoReady(false);
                setForceCompat(true);
                setRetryAttempt(0);
                return;
            }
            // Fallback: automatically remux/transcode MKV/AVI/TS from Pomf2/VikingFile/WebRTC via local ffmpeg
            if (!streamHost && localPort && rawRemoteSource && !remoteRemux) {
                setVideoReady(false);
                setRemoteRemux(true);
                setRetryAttempt(0);
                return;
            }
            if (!streamHost && localPort && rawRemoteSource && remoteRemux && !remoteCompat) {
                setVideoReady(false);
                setRemoteCompat(true);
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

        const useCustomOsc = (Boolean(streamHost) && needsStream) || remoteRemux;

        const seekToAbsolute = (targetSec: number) => {
            const clamped = totalDuration > 0 ? Math.max(0, Math.min(totalDuration - 0.5, targetSec)) : Math.max(0, targetSec);
            const v = videoRef.current;
            if (useCustomOsc) {
                setVideoReady(false);
                setAbsTimeSec(clamped);
                setStreamStartSec(Math.floor(clamped));
            } else if (v) {
                v.currentTime = clamped;
                setAbsTimeSec(clamped);
            }
        };

        const handleOpenFloatingPip = async () => {
            const v = videoRef.current;
            try {
                if (document.pictureInPictureElement) {
                    await document.exitPictureInPicture();
                    return;
                }
                if (v && typeof v.requestPictureInPicture === "function") {
                    v.disablePictureInPicture = false;
                    await v.requestPictureInPicture();
                    return;
                }
            } catch {
                // fall back to native always-on-top floating window
            }
            const pipTarget = streamHost
                ? `${streamHost.origin}/watch/${streamHost.token}${authQs ? `?${authQs}` : ""}`
                : buildWebPlayerUrl(card);
            const ok = await Native.openFloatingPip(pipTarget, 520, 293).catch(() => false);
            if (!ok) {
                showToast({ text: "No se pudo abrir PiP flotante", variant: "critical" });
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
                            <span>{card.provider === "webrtc" ? "DiscordP2P · WebRTC" : "DiscordP2P"}</span>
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
                ) : webrtcError ? (
                    <div className="vc-dp2p-pin-gate">
                        <div className="vc-dp2p-pin-title">{webrtcError}</div>
                        <button
                            type="button"
                            className="vc-dp2p-pin-btn"
                            onClick={() => {
                                setWebrtcError(null);
                                setPlaying(false);
                                window.setTimeout(() => setPlaying(true), 80);
                            }}
                        >
                            Reintentar
                        </button>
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
                                {waitingWebRtcProxy
                                    ? "Conectando P2P con el emisor..."
                                    : (remoteRemux ? "Convirtiendo formato MKV en directo..." : "Conectando con el vídeo...")}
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
                        {!needsMetaWait && streamUrl && (
                            <video
                                ref={videoRef}
                                key={streamUrl}
                                className={videoReady ? "vc-dp2p-video-player" : "vc-dp2p-video-player vc-dp2p-video-player-pending"}
                                controls={!useCustomOsc}
                                autoPlay
                                playsInline
                                preload="auto"
                                crossOrigin={streamHost ? "anonymous" : undefined}
                                src={streamUrl}
                                onLoadedMetadata={() => {
                                    setVideoReady(true);
                                    const v = videoRef.current;
                                    if (v && Number.isFinite(v.duration) && v.duration > 0 && totalDuration <= 0) {
                                        setTotalDuration(v.duration);
                                    }
                                    if (v) {
                                        v.volume = volume;
                                        v.muted = isMuted;
                                    }
                                }}
                                onCanPlay={() => setVideoReady(true)}
                                onPlay={() => setIsPaused(false)}
                                onPause={() => setIsPaused(true)}
                                onClick={() => {
                                    if (!useCustomOsc) return;
                                    const v = videoRef.current;
                                    if (!v) return;
                                    if (v.paused) v.play().catch(() => { /* ignore */ });
                                    else v.pause();
                                }}
                                onTimeUpdate={() => {
                                    const v = videoRef.current;
                                    if (!v) return;
                                    const absTime = (useCustomOsc ? streamStartSec : 0) + (v.currentTime || 0);
                                    setAbsTimeSec(absTime);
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
                                            const durRef = totalDuration > 0 ? totalDuration : (Number.isFinite(v.duration) ? v.duration : 0);
                                            if (durRef > 30 && absTime >= durRef - 10) {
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
                        {useCustomOsc && !needsMetaWait && streamUrl && (
                            <div className={`vc-dp2p-inline-osc ${isPaused ? "paused" : ""}`}>
                                <div
                                    className="vc-dp2p-inline-seek"
                                    onClick={e => {
                                        if (totalDuration <= 0) return;
                                        const rect = e.currentTarget.getBoundingClientRect();
                                        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                                        seekToAbsolute(ratio * totalDuration);
                                    }}
                                    title="Saltar a cualquier minuto"
                                >
                                    <div className="vc-dp2p-inline-seek-track">
                                        <div
                                            className="vc-dp2p-inline-seek-fill"
                                            style={{ width: `${totalDuration > 0 ? Math.min(100, (absTimeSec / totalDuration) * 100) : 0}%` }}
                                        />
                                    </div>
                                    <div
                                        className="vc-dp2p-inline-seek-thumb"
                                        style={{ left: `${totalDuration > 0 ? Math.min(100, (absTimeSec / totalDuration) * 100) : 0}%` }}
                                    />
                                </div>
                                <div className="vc-dp2p-inline-osc-row">
                                    <div className="vc-dp2p-inline-osc-group">
                                        <button
                                            type="button"
                                            className="vc-dp2p-osc-btn"
                                            title={isPaused ? "Reproducir" : "Pausar"}
                                            onClick={() => {
                                                const v = videoRef.current;
                                                if (!v) return;
                                                if (v.paused) v.play().catch(() => { /* ignore */ });
                                                else v.pause();
                                            }}
                                        >
                                            {isPaused ? (
                                                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
                                            ) : (
                                                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>
                                            )}
                                        </button>
                                        <button type="button" className="vc-dp2p-osc-btn" title="-10s" onClick={() => seekToAbsolute(absTimeSec - 10)}>-10s</button>
                                        <button type="button" className="vc-dp2p-osc-btn" title="+10s" onClick={() => seekToAbsolute(absTimeSec + 10)}>+10s</button>
                                        <button
                                            type="button"
                                            className="vc-dp2p-osc-btn"
                                            title={isMuted ? "Activar sonido" : "Silenciar"}
                                            onClick={() => {
                                                const next = !isMuted;
                                                setIsMuted(next);
                                                if (videoRef.current) videoRef.current.muted = next;
                                            }}
                                        >
                                            {isMuted ? "Mute" : "Vol"}
                                        </button>
                                        <input
                                            type="range"
                                            className="vc-dp2p-inline-vol"
                                            min={0}
                                            max={1}
                                            step={0.05}
                                            value={isMuted ? 0 : volume}
                                            aria-label="Volumen"
                                            onChange={e => {
                                                const next = Number(e.target.value);
                                                setVolume(next);
                                                setIsMuted(next === 0);
                                                if (videoRef.current) {
                                                    videoRef.current.volume = next;
                                                    videoRef.current.muted = next === 0;
                                                }
                                            }}
                                        />
                                        <span className="vc-dp2p-inline-time">
                                            {fmtShortTime(absTimeSec)} / {totalDuration > 0 ? fmtShortTime(totalDuration) : "--:--"}
                                        </span>
                                    </div>
                                    <div className="vc-dp2p-inline-osc-group">
                                        <button
                                            type="button"
                                            className="vc-dp2p-osc-btn"
                                            title="PiP flotante"
                                            onClick={() => { void handleOpenFloatingPip(); }}
                                        >
                                            PiP
                                        </button>
                                        <button
                                            type="button"
                                            className="vc-dp2p-osc-btn"
                                            title="Pantalla completa"
                                            onClick={() => {
                                                const wrap = videoRef.current?.parentElement;
                                                if (document.fullscreenElement) document.exitFullscreen().catch(() => { /* ignore */ });
                                                else wrap?.requestFullscreen?.().catch(() => { /* ignore */ });
                                            }}
                                        >
                                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" /></svg>
                                        </button>
                                    </div>
                                </div>
                            </div>
                        )}
                        {activeSubText && (
                            <div className="vc-dp2p-inline-subs">{activeSubText}</div>
                        )}
                    </>
                )}

                {playing && !pinLocked && !expiredMsg && !webrtcError && streamHost && (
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
                    {playing && !pinLocked && !expiredMsg && !webrtcError && (
                        <Button
                            size="xs"
                            variant="secondary"
                            onClick={() => { void handleOpenFloatingPip(); }}
                        >
                            PiP
                        </Button>
                    )}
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
                            if (card.provider === "webrtc" && !localWebRtcCf) {
                                showToast({ text: "Descargando por P2P..." });
                                void downloadWebRtcInDiscord(card.url, undefined, getOptionalTurnConfig()).then(() => {
                                    showToast({ text: `Descarga completada: ${card.filename}`, variant: "success" });
                                }).catch((err: any) => {
                                    showToast({ text: err?.message || "Error descargando por P2P", variant: "critical" });
                                });
                                return;
                            }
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

    if (isVideoCard(card) && videoFailed && (card.provider === "pomf2" || card.provider === "cloudflare" || isVikDirect || isWebRtcVideo)) {
        const authQs = authToken ? `auth=${encodeURIComponent(authToken)}` : "";
        const dlUrl = streamHost
            ? `${streamHost.origin}/dl/${streamHost.token}/${streamHost.encodedName}?download=1${authQs ? `&${authQs}` : ""}`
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
                            if (card.provider === "webrtc" && !localWebRtcCf) {
                                showToast({ text: "Descargando por P2P..." });
                                void downloadWebRtcInDiscord(card.url, undefined, getOptionalTurnConfig()).then(() => {
                                    showToast({ text: `Descarga completada: ${card.filename}`, variant: "success" });
                                }).catch((err: any) => {
                                    showToast({ text: err?.message || "Error descargando por P2P", variant: "critical" });
                                });
                                return;
                            }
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

    const triggerP2pOrDirectDownload = (fallbackDlUrl: string) => {
        if (card.provider === "webrtc" && !localWebRtcCf) {
            if (webrtcInfo?.irohNodeId) {
                const irohPath = `/dl/${encodeURIComponent(webrtcInfo.token)}/${encodeURIComponent(webrtcInfo.filename)}`;
                const irohDlUrl = buildIrohLoopbackUrl(webrtcInfo.irohNodeId, webrtcInfo.token, irohPath);
                if (irohDlUrl) {
                    void controller.startDownload({
                        url: irohDlUrl,
                        filename: card.filename,
                        provider: "webrtc",
                        threads: 6
                    }).catch(() => {
                        showToast({ text: "Descargando por WebRTC..." });
                        void downloadWebRtcInDiscord(card.url, undefined, getOptionalTurnConfig()).then(() => {
                            showToast({ text: `Descarga completada: ${card.filename}`, variant: "success" });
                        }).catch((err: any) => {
                            showToast({ text: err?.message || "Error descargando por P2P", variant: "critical" });
                        });
                    });
                    return;
                }
            }
            showToast({ text: "Descargando por P2P..." });
            void downloadWebRtcInDiscord(card.url, undefined, getOptionalTurnConfig()).then(() => {
                showToast({ text: `Descarga completada: ${card.filename}`, variant: "success" });
            }).catch((err: any) => {
                showToast({ text: err?.message || "Error descargando por P2P", variant: "critical" });
            });
            return;
        }
        void controller.startDownload({
            url: fallbackDlUrl,
            filename: card.filename,
            provider: card.provider,
            threads: 6
        }).catch((err: any) => {
            showToast({ text: err?.message || "Error iniciando descarga", variant: "critical" });
        });
    };

    if (card.provider === "gofile") {
        return (
            <NativeCompletedFileCard
                card={card}
                onDownload={() => void controller.openGofileDownload(card.url, card.filename)}
            />
        );
    }

    if (card.provider === "vikingfile") {
        return (
            <NativeCompletedFileCard
                card={card}
                onDownload={() => void controller.openVikingFileDownload(card.url, card.filename)}
            />
        );
    }

    if (card.provider === "pomf2" || card.provider === "webrtc" || card.provider === "cloudflare") {
        const dlTarget = streamHost
            ? `${streamHost.origin}/dl/${streamHost.token}/${streamHost.encodedName}?download=1`
            : card.url;
        const canOpenWebZip = (card.provider === "webrtc" || card.provider === "cloudflare") && isZipCard(card);
        const openWebZipView = () => {
            if (cf) {
                window.open(`${cf.origin}/watch/${cf.token}`, "_blank", "noopener,noreferrer");
                return;
            }
            if (webrtcInfo) {
                const st = controller.getState();
                const local = st.port
                    ? st.shares.find(s => s.provider === "webrtc" && s.token === webrtcInfo.token && s.status === "active")
                    : undefined;
                if (local && st.port) {
                    window.open(`http://127.0.0.1:${st.port}/watch/${local.token}`, "_blank", "noopener,noreferrer");
                    return;
                }
            }
            window.open(card.url, "_blank", "noopener,noreferrer");
        };
        return (
            <NativeCompletedFileCard
                card={card}
                onDownload={() => triggerP2pOrDirectDownload(dlTarget)}
                onOpenWeb={canOpenWebZip ? openWebZipView : undefined}
                openWebLabel="Ver en web"
                openWebTitle="Abrir vista web con carátulas y explorador del ZIP"
            />
        );
    }

    return null;
}

export function ShareAttachmentCard({ message }: { message: Message; }) {
    const content = message.content || "";
    const activeUpload = useChatUpload(message.id);
    const cards = extractShareCards(content);

    // As soon as the message is patched with the real link, switch atomically to the final card
    if (cards.length > 0) {
        const pureShare = isPureShareMessage(content, cards);
        return (
            <div className={`vc-dp2p-hide-embeds${pureShare ? " vc-dp2p-hide-msg-text" : ""}`}>
                {cards.map(card => (
                    <ShareCardItem key={card.url} card={card} />
                ))}
            </div>
        );
    }

    if (activeUpload) {
        const remoteInfo = extractRemoteUploadingInfo(content);
        const hideMsgText = Boolean(remoteInfo?.isPure);
        return <ChatUploadingFileCard item={activeUpload} hideMsgText={hideMsgText} />;
    }

    const remoteUploading = extractRemoteUploadingInfo(content);
    if (remoteUploading) {
        return (
            <RemoteUploadingFileCard
                filename={remoteUploading.filename}
                sizeText={remoteUploading.sizeText}
                hideMsgText={remoteUploading.isPure}
            />
        );
    }

    return null;
}
