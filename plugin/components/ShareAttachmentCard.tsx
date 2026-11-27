import { Button } from "@components/Button";
import { copyWithToast } from "@utils/discord";
import { Message } from "@vencord/discord-types";
import { useEffect, useRef, useState } from "@webpack/common";

import type { ParsedShareCard, ShareProviderId } from "../types";

const TEMPLATE_LINE_RE = /(?:\u{1F4E6}\s*)?\*\*(.+?)\*\*\s*\(([^)]+)\)\s*—\s*\[Descargar por ([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gu;
const MARKDOWN_LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)(?:\s*\(([^)]+)\))?/g;
const RAW_URL_RE = /https?:\/\/[^\s<>()]+/g;
const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|mkv|ogv|avi|ts|m2ts)$/i;
const NON_NATIVE_CONTAINER_RE = /\.(mkv|avi|ts|m2ts|wmv|flv)$/i;

interface RemoteSubtitleTrack {
    index: number;
    label: string;
    language?: string;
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

function detectProviderFromUrl(url: string): ShareProviderId | null {
    try {
        const u = new URL(url);
        if (u.hostname.endsWith(".trycloudflare.com") || u.pathname.startsWith("/dl/") || u.pathname.startsWith("/watch/")) {
            return "cloudflare";
        }
        if (u.hostname === "litter.catbox.moe") {
            return "litterbox";
        }
        if (u.hostname === "gofile.io" || u.hostname.endsWith(".gofile.io")) {
            return "gofile";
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
        const u = new URL(url);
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
        const [, filename, sizeText, providerLabel, url] = m;
        const provider = detectProviderFromUrl(url) ?? guessProviderByLabel(providerLabel);
        seenUrls.add(url);
        cards.push({ url, provider, filename, sizeText });
    }

    for (const m of content.matchAll(MARKDOWN_LINK_RE)) {
        const [, label, url, sizeText] = m;
        if (seenUrls.has(url)) continue;
        const provider = detectProviderFromUrl(url);
        if (!provider) continue;
        seenUrls.add(url);
        cards.push({ url, provider, filename: label.trim(), sizeText });
    }

    for (const m of content.matchAll(RAW_URL_RE)) {
        const url = m[0];
        if (seenUrls.has(url)) continue;
        const provider = detectProviderFromUrl(url);
        if (!provider) continue;

        seenUrls.add(url);
        const u = new URL(url);
        let filename = "Archivo compartido";
        let sizeText: string | undefined;

        if (provider === "cloudflare") {
            const parts = u.pathname.split("/").filter(Boolean);
            if (parts.length >= 3) filename = decodeSafe(parts[2]);
        } else if (provider === "webrtc") {
            const hp = new URLSearchParams(u.hash.slice(1));
            if (hp.get("name")) filename = hp.get("name")!;
            if (hp.get("size")) sizeText = formatSimpleSize(Number(hp.get("size")));
        } else if (provider === "litterbox") {
            const seg = u.pathname.split("/").filter(Boolean).pop();
            if (seg) filename = seg;
        }

        cards.push({ url, provider, filename, sizeText });
    }

    return cards;
}

function guessProviderByLabel(label: string): ShareProviderId {
    const low = label.toLowerCase();
    if (low.includes("litter")) return "litterbox";
    if (low.includes("gofile")) return "gofile";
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

function isVideoCard(card: ParsedShareCard): boolean {
    if (VIDEO_EXT_RE.test(card.filename)) return true;
    try {
        return VIDEO_EXT_RE.test(new URL(card.url).pathname);
    } catch {
        return false;
    }
}

function ShareCardItem({ card }: { card: ParsedShareCard; }) {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const [playing, setPlaying] = useState(false);
    const [videoFailed, setVideoFailed] = useState(false);
    const [videoReady, setVideoReady] = useState(false);
    const [retryAttempt, setRetryAttempt] = useState(0);
    const [subTracks, setSubTracks] = useState<RemoteSubtitleTrack[]>([]);
    const [metaResolved, setMetaResolved] = useState(false);
    const [useStream, setUseStream] = useState(false);
    const [audioIdx, setAudioIdx] = useState(0);
    const [forceCompat, setForceCompat] = useState(false);

    useEffect(() => {
        setPlaying(false);
        setVideoFailed(false);
        setVideoReady(false);
        setRetryAttempt(0);
        setSubTracks([]);
        setMetaResolved(false);
        setUseStream(NON_NATIVE_CONTAINER_RE.test(card.filename));
        setAudioIdx(0);
        setForceCompat(false);
    }, [card.url, card.filename]);

    useEffect(() => {
        const video = videoRef.current;
        if (!video || !subTracks.length) return;
        const tracks = video.textTracks;
        if (!tracks || tracks.length === 0) return;

        let anyShowing = false;
        for (let i = 0; i < tracks.length; i++) {
            if (tracks[i].mode === "showing") {
                anyShowing = true;
                break;
            }
        }
        if (!anyShowing) {
            const defIdx = Math.max(0, subTracks.findIndex(t => t.isDefault));
            if (tracks[defIdx]) tracks[defIdx].mode = "showing";
        }
    }, [subTracks, videoReady]);

    useEffect(() => {
        if (!playing || card.provider !== "cloudflare") return;
        const cf = extractCloudflareToken(card.url);
        if (!cf) {
            setMetaResolved(true);
            return;
        }

        const ac = new AbortController();
        fetch(`${cf.origin}/meta/${cf.token}?fast=1`, { signal: ac.signal })
            .then(r => (r.ok ? r.json() : null))
            .then(data => {
                if (ac.signal.aborted) return;
                if (data) {
                    const audios: RemoteAudioTrack[] = Array.isArray(data.audioTracks) ? data.audioTracks : [];
                    const defAudio = audios.find(t => t.isDefault) || audios[0];
                    const resolvedAudioIdx = defAudio ? defAudio.index : 0;
                    const needsRemux = data.directPlayable === false || resolvedAudioIdx !== 0;

                    setAudioIdx(resolvedAudioIdx);
                    setUseStream(needsRemux);

                    const subs: RemoteSubtitleTrack[] = Array.isArray(data.subtitleTracks) ? data.subtitleTracks : [];
                    setSubTracks(subs.map(t => ({
                        ...t,
                        url: t.url.startsWith("http") ? t.url : `${cf.origin}${t.url}`
                    })));
                } else {
                    setUseStream(NON_NATIVE_CONTAINER_RE.test(card.filename));
                }
                setMetaResolved(true);
            })
            .catch(() => {
                if (ac.signal.aborted) return;
                setUseStream(NON_NATIVE_CONTAINER_RE.test(card.filename));
                setMetaResolved(true);
            });

        return () => {
            ac.abort();
        };
    }, [playing, card.url, card.provider, card.filename]);

    const canStreamInline = isVideoCard(card) && (card.provider === "cloudflare" || card.provider === "litterbox") && !videoFailed;

    if (canStreamInline) {
        const cf = card.provider === "cloudflare" ? extractCloudflareToken(card.url) : null;
        const needsMetaWait = Boolean(cf) && !metaResolved;
        const baseStream = cf
            ? (useStream
                ? `${cf.origin}/stream/${cf.token}?a=${audioIdx}${forceCompat ? "&compat=1" : ""}`
                : `${cf.origin}/dl/${cf.token}/${cf.encodedName}?inline=1`)
            : card.url;
        const downloadUrl = cf
            ? `${cf.origin}/dl/${cf.token}/${cf.encodedName}?download=1`
            : card.url;
        const streamUrl = retryAttempt > 0
            ? `${baseStream}${baseStream.includes("?") ? "&" : "?"}r=${retryAttempt}`
            : baseStream;

        const handleVideoError = () => {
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

        return (
            <div className={playing && !videoReady ? "vc-dp2p-video-wrap vc-dp2p-video-loading-box" : "vc-dp2p-video-wrap"}>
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
                ) : (
                    <>
                        {!videoReady && (
                            <div className="vc-dp2p-video-loading">
                                Conectando con el vídeo...
                            </div>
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
                                onError={handleVideoError}
                            >
                                {subTracks.map((t, idx) => (
                                    <track
                                        key={t.index}
                                        kind="subtitles"
                                        label={t.label}
                                        srcLang={t.language || "und"}
                                        src={t.url}
                                        default={t.isDefault || (!subTracks.some(x => x.isDefault) && idx === 0)}
                                    />
                                ))}
                            </video>
                        )}
                    </>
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
                        onClick={() => window.open(card.url, "_blank", "noopener,noreferrer")}
                    >
                        Reproductor web
                    </Button>
                    <Button
                        size="xs"
                        variant="primary"
                        onClick={() => window.open(downloadUrl, "_blank", "noopener,noreferrer")}
                    >
                        Descargar
                    </Button>
                </div>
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
