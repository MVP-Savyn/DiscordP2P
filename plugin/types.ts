export type ShareProviderId = "cloudflare" | "litterbox" | "gofile" | "vikingfile" | "pomf2" | "webrtc";

export type LitterboxExpiry = "1h" | "12h" | "24h" | "72h";

export type ViewerKind = "video" | "audio" | "image" | "raw_image" | "pdf" | "zip" | "code" | "binary";

export type StreamQualityId = "orig" | "1080p" | "720p" | "480p";

export type SubtitleOrigin = "native" | "opensubtitles" | "local";

export interface ShareSecurityOptions {
    pin?: string;
    maxDownloads?: number;
    ttlMinutes?: number;
}

export interface WebFolderEntryMeta {
    relPath: string;
    size: number;
    lastModified: number;
    shareEntryIndex: number;
}

export interface ShareRecord {
    id: string;
    token: string;
    filename: string;
    size: number;
    mimeType: string;
    lastModified?: number;
    filePath?: string;
    folderPath?: string;
    filePaths?: string[];
    fileCount?: number;
    sampleFiles?: string[];
    webFolderEntries?: WebFolderEntryMeta[];
    hasRendererHandle?: boolean;
    provider: ShareProviderId;
    url: string;
    createdAt: number;
    expiresAt?: number;
    pin?: string;
    hasPin?: boolean;
    maxDownloads?: number;
    bytesServed: number;
    downloadsCount: number;
    activeDownloaders: number;
    viewersCount?: number;
    cloudDeleteToken?: string;
    cloudContentId?: string;
    status: "active" | "uploading" | "paused" | "revoked" | "error";
    error?: string;
}

export interface TunnelState {
    running: boolean;
    verified?: boolean;
    mode: "quick" | "named" | "stopped";
    publicUrl: string | null;
    localPort: number | null;
    cloudflaredPath: string | null;
    cloudflaredInstalled: boolean;
    starting: boolean;
    lastError: string | null;
}

export interface UploadProgress {
    taskId: string;
    channelId?: string;
    provider: ShareProviderId;
    filename: string;
    loaded: number;
    total: number;
    speedBps?: number;
    stage: "preparing" | "uploading" | "finalizing" | "done" | "error";
    url?: string;
    error?: string;
}

export interface PickedNativeFile {
    filePath?: string;
    folderPath?: string;
    filePaths?: string[];
    filename: string;
    size: number;
    mimeType: string;
    lastModified?: number;
    fileCount?: number;
    sampleFiles?: string[];
}

export interface BridgeReadRequest {
    reqId: string;
    shareId: string;
    start: number;
    end: number;
    entryIndex?: number;
}

export interface ParsedShareCard {
    url: string;
    provider: ShareProviderId;
    filename: string;
    sizeText?: string;
}

export interface TmdbMediaInfo {
    title: string;
    epInfo: string | null;
    posterUrl: string | null;
    tmdbUrl: string | null;
    mediaType: "movie" | "tv";
    imdbId?: string | null;
    season?: number | null;
    episode?: number | null;
}

export interface FirewallStatus {
    supported: boolean;
    allowed: boolean;
}

export interface BrowserRpcState {
    sessionId: string;
    title: string;
    epInfo: string | null;
    posterUrl: string | null;
    tmdbUrl: string | null;
    currentTime: number;
    duration: number;
    paused: boolean;
    partyActive: boolean;
    partyMembers: number;
    viewers: number;
    updatedAtMs: number;
}

export type DownloadStage = "probing" | "downloading" | "paused" | "done" | "error" | "cancelled";

export interface DownloadTask {
    taskId: string;
    provider: ShareProviderId | "direct";
    url: string;
    filename: string;
    savePath: string;
    loaded: number;
    total: number;
    speedBps: number;
    threads: number;
    supportsRanges: boolean;
    stage: DownloadStage;
    error?: string;
    createdAt: number;
    updatedAt: number;
}

export interface DownloadStartInput {
    url: string;
    filename?: string;
    provider?: ShareProviderId | "direct";
    headers?: Record<string, string>;
    threads?: number;
    savePath?: string;
    askLocation?: boolean;
}
