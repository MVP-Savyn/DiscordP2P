export type ShareProviderId = "cloudflare" | "litterbox" | "gofile" | "webrtc";

export type LitterboxExpiry = "1h" | "12h" | "24h" | "72h";

export interface ShareRecord {
    id: string;
    token: string;
    filename: string;
    size: number;
    mimeType: string;
    lastModified?: number;
    filePath?: string;
    hasRendererHandle?: boolean;
    provider: ShareProviderId;
    url: string;
    createdAt: number;
    expiresAt?: number;
    bytesServed: number;
    downloadsCount: number;
    activeDownloaders: number;
    status: "active" | "uploading" | "paused" | "revoked" | "error";
    error?: string;
}

export interface TunnelState {
    running: boolean;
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
    provider: ShareProviderId;
    filename: string;
    loaded: number;
    total: number;
    stage: "preparing" | "uploading" | "finalizing" | "done" | "error";
    url?: string;
    error?: string;
}

export interface PickedNativeFile {
    filePath: string;
    filename: string;
    size: number;
    mimeType: string;
    lastModified?: number;
}

export interface BridgeReadRequest {
    reqId: string;
    shareId: string;
    start: number;
    end: number;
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
