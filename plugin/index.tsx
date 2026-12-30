import "./styles.css";

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { copyWithToast, getCurrentChannel, sendMessage } from "@utils/discord";
import definePlugin, { IconComponent } from "@utils/types";
import { Channel, Guild } from "@vencord/discord-types";
import { DraftType } from "@vencord/discord-types/enums";
import {
    ChannelStore,
    ComponentDispatch,
    Constants,
    ContextMenuApi,
    createRoot,
    DraftStore,
    FluxDispatcher,
    GuildStore,
    Menu,
    MessageStore,
    PermissionsBits,
    PermissionStore,
    ReactDOM,
    RestAPI,
    showToast,
    UploadAttachmentStore,
    UploadHandler,
    useEffect,
    useLayoutEffect,
    UserStore,
    useRef,
    useState
} from "@webpack/common";

import { getChatUpload, registerChatUpload, removeChatUpload, updateChatUpload } from "./chatUploads";
import { ActiveSharesPopover, openActiveSharesModal } from "./components/ActiveSharesModal";
import { SettingsPanel } from "./components/SettingsPanel";
import { ShareAttachmentCard } from "./components/ShareAttachmentCard";
import {
    controller,
    extractFileDescriptor,
    formatBytes,
    formatShareMessage,
    Native,
    resolveNativeFilePath,
    SelectedFileEntry,
    usePluginState
} from "./controller";
import { PROVIDER_META, settings } from "./settings";
import { refreshBrowserRpcNow, startBrowserRpcSync, stopBrowserRpcSync } from "./rpcClient";
import type { ShareProviderId, ShareRecord, ShareSecurityOptions, WebFolderEntryMeta } from "./types";

const PROVIDER_ORDER: ShareProviderId[] = ["gofile", "pomf2", "webrtc", "vikingfile"];

function GoFileBrandIcon({ size = 24 }: { size?: number; }) {
    return (
        <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true">
            <path d="M2 12.5H13L10.5 14.2H2Z" fill="#E5E7EB" />
            <path d="M5 16H12L10.2 17.5H5Z" fill="#E5E7EB" />
            <path d="M12.5 8.5H26.5L30.5 12.5V22H12.5V8.5Z" fill="#F3F4F6" />
            <path d="M26.5 8.5L30.5 12.5H27.3C26.85 12.5 26.5 12.15 26.5 11.7V8.5Z" fill="#CBD5E1" />
            <path d="M2 22.2H11.2L10.6 24H2Z" fill="#EAB308" />
            <path d="M4.5 26.2H11.5L11 27.8H4.5Z" fill="#EAB308" />
            <path d="M9.5 17.2H17.5L19.6 15.2H32.5L29.6 29.5H11.2L9.5 17.2Z" fill="#F59E0B" />
        </svg>
    );
}

function Pomf2BrandIcon({ size = 24 }: { size?: number; }) {
    return (
        <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true">
            <rect x="3" y="6.5" width="30" height="23" rx="6" fill="#38BDF8" />
            <rect x="5.5" y="9" width="25" height="15" rx="3.5" fill="#1E293B" />
            <path d="M15.2 12.5L22.8 16.5L15.2 20.5V12.5Z" fill="#FFFFFF" />
            <rect x="6.5" y="25.5" width="14" height="2.2" rx="1.1" fill="#F59E0B" />
            <rect x="21.8" y="25.5" width="7.7" height="2.2" rx="1.1" fill="rgba(255,255,255,0.45)" />
        </svg>
    );
}

function P2PBrandIcon({ size = 24 }: { size?: number; }) {
    return (
        <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true">
            <path d="M13.5 8.5C15.6 5.8 18.8 5.2 21.2 5.7V3.2L25.8 6.8L21.2 10.4V8C19 7.8 16.2 8.2 13.5 8.5Z" fill="#9CCC65" />
            <path d="M22.5 27.5C20.4 30.2 17.2 30.8 14.8 30.3V32.8L10.2 29.2L14.8 25.6V28C17 28.2 19.8 27.8 22.5 27.5Z" fill="#9CCC65" />
            <circle cx="9.2" cy="14.5" r="3.9" fill="#38BDF8" />
            <path d="M3.2 24.4C3.2 21.5 5.4 19.8 9.2 19.8C13 19.8 15.2 21.5 15.2 24.4C15.2 25.4 14.4 26.2 13.4 26.2H5C4 26.2 3.2 25.4 3.2 24.4Z" fill="#38BDF8" />
            <circle cx="26.8" cy="14.5" r="3.9" fill="#FB923C" />
            <path d="M20.8 24.4C20.8 21.5 23 19.8 26.8 19.8C30.6 19.8 32.8 21.5 32.8 24.4C32.8 25.4 32 26.2 31 26.2H22.6C21.6 26.2 20.8 25.4 20.8 24.4Z" fill="#FB923C" />
        </svg>
    );
}

function VikingFileBrandIcon({ size = 24 }: { size?: number; }) {
    return (
        <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true">
            <path d="M9.5 17.5C5.2 16.4 3.2 12.6 4.4 7.8C6 10.6 7.8 12.2 10.8 13L9.5 17.5Z" fill="#FDE68A" />
            <path d="M26.5 17.5C30.8 16.4 32.8 12.6 31.6 7.8C30 10.6 28.2 12.2 25.2 13L26.5 17.5Z" fill="#FDE68A" />
            <path d="M9 24.5V18.5C9 13.3 13 9.5 18 9.5C23 9.5 27 13.3 27 18.5V24.5H9Z" fill="#64748B" />
            <rect x="16.4" y="9.5" width="3.2" height="15" fill="#F59E0B" />
            <rect x="8.2" y="22.8" width="19.6" height="4.4" rx="2.2" fill="#F59E0B" />
            <path d="M16.4 27.2H19.6V30.5C19.6 31.2 19 31.8 18.3 31.8H17.7C17 31.8 16.4 31.2 16.4 30.5V27.2Z" fill="#94A3B8" />
        </svg>
    );
}

function FastBoltIcon() {
    return (
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M14.2 2L4.8 13.6H11.4L9.8 22L19.2 10.4H12.6L14.2 2Z" fill="#FFA726" />
        </svg>
    );
}

function InfinityGreenIcon() {
    return (
        <svg width="19" height="12" viewBox="0 0 24 14" fill="none" aria-hidden="true">
            <path
                d="M7.1 2.2C4.6 2.2 2.5 4.3 2.5 7C2.5 9.7 4.6 11.8 7.1 11.8C9.8 11.8 11.3 8.8 12 7C12.7 5.2 14.2 2.2 16.9 2.2C19.4 2.2 21.5 4.3 21.5 7C21.5 9.7 19.4 11.8 16.9 11.8C14.2 11.8 12.7 8.8 12 7C11.3 5.2 9.8 2.2 7.1 2.2Z"
                stroke="#22C55E"
                strokeWidth="2.3"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    );
}

function ProviderBrandIcon({ provider, size = 24 }: { provider: ShareProviderId; size?: number; }) {
    if (provider === "gofile") return <GoFileBrandIcon size={size} />;
    if (provider === "pomf2") return <Pomf2BrandIcon size={size} />;
    if (provider === "webrtc") return <P2PBrandIcon size={size} />;
    return <VikingFileBrandIcon size={size} />;
}

function ProviderWordmark({ provider }: { provider: ShareProviderId; }) {
    if (provider === "gofile") {
        return (
            <span className="vc-dp2p-brand-wordmark is-gofile">
                <span className="vc-dp2p-wm-go">Go</span>
                <span className="vc-dp2p-wm-file">File</span>
            </span>
        );
    }
    if (provider === "pomf2") {
        return (
            <span className="vc-dp2p-brand-wordmark is-pomf2">
                <span className="vc-dp2p-wm-pomf">Pomf</span>
                <span className="vc-dp2p-wm-two">2</span>
            </span>
        );
    }
    if (provider === "webrtc") {
        return (
            <span className="vc-dp2p-brand-wordmark is-p2p">
                <span className="vc-dp2p-wm-p2p">P2P</span>
            </span>
        );
    }
    return (
        <span className="vc-dp2p-brand-wordmark is-viking">
            <span className="vc-dp2p-wm-viking">Viking</span>
            <span className="vc-dp2p-wm-file">File</span>
        </span>
    );
}
const TTL_OPTIONS: Array<{ value: number | null; label: string; }> = [
    { value: null, label: "∞" },
    { value: 5, label: "5m" },
    { value: 15, label: "15m" },
    { value: 30, label: "30m" },
    { value: 60, label: "1h" },
    { value: 360, label: "6h" },
    { value: 1440, label: "24h" },
    { value: 10080, label: "7d" }
];

const DiscordP2PIcon: IconComponent = ({ height = 20, width = 20, className }) => (
    <svg viewBox="0 0 24 24" height={height} width={width} className={className} fill="currentColor">
        <path d="M12 2a10 10 0 1 0 10 10A10.01 10.01 0 0 0 12 2Zm4.7 10.7a1 1 0 0 1-1.4 0L13 10.4V17a1 1 0 0 1-2 0v-6.6l-2.3 2.3a1 1 0 0 1-1.4-1.4l4-4a1 1 0 0 1 1.4 0l4 4a1 1 0 0 1 0 1.4Z" />
    </svg>
);

const SendPlaneIcon: IconComponent = ({ height = 18, width = 18, className }) => (
    <svg viewBox="0 0 24 24" height={height} width={width} className={className} fill="currentColor">
        <path d="M2.01 21 23 12 2.01 3 2 10l15 2-15 2z" />
    </svg>
);

function NativeFileIcon() {
    return (
        <svg width="72" height="86" viewBox="0 0 72 86" fill="none" aria-hidden="true">
            <path
                d="M8 0C3.58172 0 0 3.58172 0 8V78C0 82.4183 3.58172 86 8 86H64C68.4183 86 72 82.4183 72 78V24L48 0H8Z"
                fill="#C9CDFB"
            />
            <path
                d="M48 0L72 24H56C51.5817 24 48 20.4183 48 16V0Z"
                fill="#7A86FB"
            />
        </svg>
    );
}

function ZipArchiveIcon() {
    return (
        <svg width="72" height="86" viewBox="0 0 72 86" fill="none" aria-hidden="true">
            <path
                d="M8 0C3.58172 0 0 3.58172 0 8V78C0 82.4183 3.58172 86 8 86H64C68.4183 86 72 82.4183 72 78V24L48 0H8Z"
                fill="#1E2547"
                stroke="#5865F2"
                strokeWidth="2"
            />
            <path
                d="M48 0L72 24H56C51.5817 24 48 20.4183 48 16V0Z"
                fill="#5865F2"
            />
            <rect x="26" y="10" width="8" height="5" rx="1" fill="#A5B4FC" />
            <rect x="34" y="16" width="8" height="5" rx="1" fill="#A5B4FC" />
            <rect x="26" y="22" width="8" height="5" rx="1" fill="#A5B4FC" />
            <rect x="34" y="28" width="8" height="5" rx="1" fill="#A5B4FC" />
            <rect x="16" y="44" width="40" height="20" rx="5" fill="#5865F2" />
            <text x="36" y="58" textAnchor="middle" fill="#FFFFFF" fontSize="12" fontWeight="800" fontFamily="sans-serif">
                ZIP
            </text>
        </svg>
    );
}

function LockChipIcon() {
    return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="4" y="11" width="16" height="10" rx="2" />
            <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
    );
}

function LimitChipIcon() {
    return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 3v11m0 0-4-4m4 4 4-4" />
            <path d="M5 19h14" />
        </svg>
    );
}

function ClockChipIcon() {
    return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
        </svg>
    );
}

function TrashIcon() {
    return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M14.25 1c.41 0 .75.34.75.75V3h5.25c.41 0 .75.34.75.75v.5c0 .41-.34.75-.75.75H3.75A.75.75 0 0 1 3 4.25v-.5c0-.41.34-.75.75-.75H9V1.75c0-.41.34-.75.75-.75h4.5ZM5.77 7.13a.5.5 0 0 1 .5-.53h11.46a.5.5 0 0 1 .5.53l-.7 12.95A2 2 0 0 1 15.53 22H8.47a2 2 0 0 1-2-1.92l-.7-12.95Z" />
        </svg>
    );
}

let draggingFile = false;
const dragListeners = new Set<() => void>();

function setDraggingFile(active: boolean) {
    if (draggingFile === active) return;
    draggingFile = active;
    document.body?.classList.toggle("vc-dp2p-dragging-file", active);
    for (const fn of dragListeners) fn();
}

function useDraggingFile(): boolean {
    const [active, setActive] = useState(draggingFile);
    useEffect(() => {
        setActive(draggingFile);
        const fn = () => setActive(draggingFile);
        dragListeners.add(fn);
        return () => { dragListeners.delete(fn); };
    }, []);
    return active;
}

interface DraftSecurityState {
    pin: string;
    maxDownloads: number | null;
    ttlMinutes: number | null;
}

const securityState: DraftSecurityState = {
    pin: "",
    maxDownloads: null,
    ttlMinutes: null
};
const securityListeners = new Set<() => void>();

function updateDraftSecurity(patch: Partial<DraftSecurityState>) {
    Object.assign(securityState, patch);
    for (const fn of securityListeners) fn();
}

function useDraftSecurity(): DraftSecurityState {
    const [, setTick] = useState(0);
    useEffect(() => {
        const fn = () => setTick(n => n + 1);
        securityListeners.add(fn);
        return () => { securityListeners.delete(fn); };
    }, []);
    return securityState;
}

function computeWebZipTotalBytes(entries: WebFolderEntryMeta[]): number {
    const enc = new TextEncoder();
    let stdSum = 22;
    let need64 = entries.length >= 65535;
    const lengths = entries.map(e => enc.encode(e.relPath).byteLength);
    for (let i = 0; i < entries.length; i++) {
        if (entries[i].size >= 0xffffffff) need64 = true;
        stdSum += 30 + lengths[i] + entries[i].size + 16 + 46 + lengths[i];
    }
    if (stdSum >= 0xffffffff) need64 = true;
    if (!need64) return stdSum;

    let z64Sum = 56 + 20 + 22;
    for (let i = 0; i < entries.length; i++) {
        z64Sum += (30 + lengths[i] + 20) + entries[i].size + 24 + (46 + lengths[i] + 28);
    }
    return z64Sum;
}

function readAllDirectoryEntries(reader: any): Promise<any[]> {
    return new Promise((resolve, reject) => {
        const out: any[] = [];
        const pump = () => {
            reader.readEntries(
                (batch: any[]) => {
                    if (!batch || batch.length === 0) {
                        resolve(out);
                    } else {
                        out.push(...batch);
                        pump();
                    }
                },
                (err: any) => reject(err)
            );
        };
        pump();
    });
}

function getFileFromEntry(fileEntry: any): Promise<File | null> {
    return new Promise(resolve => {
        try {
            fileEntry.file((f: File) => resolve(f), () => resolve(null));
        } catch {
            resolve(null);
        }
    });
}

async function collectDroppedDirectoryEntry(dirEntry: any): Promise<SelectedFileEntry | null> {
    const collected: Array<{ file: File; relPath: string; }> = [];

    async function walk(entry: any, prefix: string) {
        if (entry.isFile) {
            const file = await getFileFromEntry(entry);
            if (!file) return;
            const relPath = prefix ? `${prefix}/${file.name}` : file.name;
            collected.push({ file, relPath });
        } else if (entry.isDirectory) {
            const children = await readAllDirectoryEntries(entry.createReader()).catch(() => []);
            const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
            for (const child of children) {
                await walk(child, nextPrefix);
            }
        }
    }

    const rootChildren = await readAllDirectoryEntries(dirEntry.createReader()).catch(() => []);
    for (const child of rootChildren) {
        await walk(child, "");
    }
    if (!collected.length) return null;

    collected.sort((a, b) => a.relPath.localeCompare(b.relPath));
    const entries: WebFolderEntryMeta[] = collected.map((item, idx) => ({
        relPath: item.relPath,
        size: item.file.size,
        lastModified: item.file.lastModified || Date.now(),
        shareEntryIndex: idx
    }));
    return {
        kind: "folder_web",
        filename: `${dirEntry.name || "carpeta"}.zip`,
        size: computeWebZipTotalBytes(entries),
        fileCount: collected.length,
        sampleFiles: entries.slice(0, 8).map(e => e.relPath),
        files: collected.map(c => c.file),
        entries
    };
}

function getMaxDiscordFileSizeBytes(channel: Channel | undefined): number {
    if (settings.store.overrideLimitMB > 0) {
        return settings.store.overrideLimitMB * 1024 * 1024;
    }

    const user = UserStore.getCurrentUser();
    const premiumType = user?.premiumType ?? 0;
    if (premiumType === 2) return 500 * 1024 * 1024;
    if (premiumType === 1 || premiumType === 3) return 50 * 1024 * 1024;

    if (channel?.guild_id) {
        const guild: Guild | undefined = GuildStore.getGuild(channel.guild_id);
        const tier = guild?.premiumTier ?? 0;
        if (tier >= 3) return 100 * 1024 * 1024;
        if (tier === 2) return 50 * 1024 * 1024;
    }

    return 10 * 1024 * 1024;
}

function handleCapturedFiles(rawFiles: FileList | File[], cancelOriginal: () => void) {
    if (!settings.store.autoInterceptOversized) return;

    const channel = getCurrentChannel();
    if (!channel) return;

    const allFiles = Array.from(rawFiles);
    if (!allFiles.length) return;

    const limit = getMaxDiscordFileSizeBytes(channel);
    const oversized: File[] = [];
    const normal: File[] = [];

    for (const f of allFiles) {
        if (f.size > limit) oversized.push(f);
        else normal.push(f);
    }

    if (oversized.length === 0) return;

    cancelOriginal();

    if (normal.length > 0) {
        UploadHandler.promptToUpload(normal, channel, DraftType.ChannelMessage);
    }

    const entries: SelectedFileEntry[] = oversized.map(file => ({
        kind: "web",
        file,
        filePath: resolveNativeFilePath(file)
    }));
    controller.addPendingFiles(channel.id, entries);
}

async function pickAndQueueFiles(channelId: string) {
    const picked = await controller.pickFiles();
    if (!picked.length) return;
    controller.addPendingFiles(channelId, picked);
}

async function pickAndQueueFilesAsZip(channelId: string) {
    const picked = await controller.pickFilesAsZip();
    if (!picked) return;
    controller.addPendingFiles(channelId, [picked]);
}

async function pickAndQueueFolder(channelId: string) {
    const picked = await controller.pickFolder();
    if (!picked) return;
    controller.addPendingFiles(channelId, [picked]);
}

async function uploadSingleCloudEntryInChat(
    channelId: string,
    entry: SelectedFileEntry,
    provider: ShareProviderId,
    sec: ShareSecurityOptions,
    draftPrefix: string
) {
    const desc = extractFileDescriptor(entry);
    const placeholderLine = `Subiendo ${desc.filename} (${formatBytes(desc.size)})...`;
    const placeholderContent = draftPrefix ? `${draftPrefix}\n${placeholderLine}` : placeholderLine;

    let messageId = "";
    try {
        const res: any = await RestAPI.post({
            url: `/channels/${channelId}/messages`,
            body: { content: placeholderContent, flags: 0 }
        });
        messageId = String(res?.body?.id || res?.id || "");
    } catch {
        messageId = "";
    }

    let cancelled = false;
    let currentTaskId = "";

    if (messageId) {
        registerChatUpload({
            messageId,
            channelId,
            taskId: "",
            provider,
            filename: desc.filename,
            size: desc.size,
            loaded: 0,
            total: desc.size,
            stage: "preparing",
            onCancel: () => {
                cancelled = true;
                const snap = getChatUpload(messageId);
                const tid = snap?.taskId || currentTaskId;
                removeChatUpload(messageId);
                if (tid) void controller.cancelUpload(tid);
                void deleteDiscordChatMessage(channelId, messageId);
            }
        });
    }

    try {
        const records = await controller.shareFiles(
            [entry],
            provider,
            p => {
                if (cancelled) return;
                if (p.taskId && p.taskId !== "init") currentTaskId = p.taskId;
                if (messageId) {
                    const st = p.stage === "finalizing" ? "finalizing" : p.stage === "preparing" ? "preparing" : "uploading";
                    updateChatUpload(messageId, {
                        taskId: currentTaskId,
                        loaded: p.loaded,
                        total: p.total || desc.size,
                        speedBps: p.speedBps,
                        stage: st
                    });
                }
            },
            sec
        );

        if (cancelled) return;

        if (!records || records.length === 0) {
            if (messageId) {
                removeChatUpload(messageId);
                void deleteDiscordChatMessage(channelId, messageId);
            }
            return;
        }

        if (messageId) {
            updateChatUpload(messageId, {
                loaded: desc.size,
                total: desc.size,
                stage: "finalizing"
            });
        }

        await controller.refresh().catch(() => {});
        const linksText = records.map(formatShareMessage).join("\n");
        const finalContent = draftPrefix ? `${draftPrefix}\n${linksText}` : linksText;

        if (messageId) {
            try {
                await RestAPI.patch({
                    url: `/channels/${channelId}/messages/${messageId}`,
                    body: { content: finalContent }
                });
                trackPostedShareMessage(channelId, messageId, records);
                // Keep 100% state briefly until Discord dispatches MESSAGE_UPDATE so it never falls back to remoteUploading
                window.setTimeout(() => removeChatUpload(messageId), 1500);
                return;
            } catch {
                removeChatUpload(messageId);
                void deleteDiscordChatMessage(channelId, messageId);
            }
        }
        try {
            await postShareLinksToChannel(channelId, finalContent, records);
        } catch {
            await copyWithToast(linksText, "Enlace copiado al portapapeles (no se pudo enviar al canal)");
        }
    } catch (err: any) {
        if (messageId) {
            removeChatUpload(messageId);
            void deleteDiscordChatMessage(channelId, messageId);
        }
        if (cancelled) return;
        const raw = String(err?.message || err || "No se pudo completar el envío");
        const cleaned = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, "").trim();
        showToast({ text: cleaned || "No se pudo completar el envío", variant: "critical" });
    }
}

const TRACKED_MSGS_KEY = "dp2p_tracked_chat_msgs_v1";

interface TrackedShareMessage {
    channelId: string;
    messageId: string;
    shareIds: string[];
    tokens?: string[];
    providers: ShareProviderId[];
    urls: string[];
    expiresAt: number | null;
    createdAt: number;
}

let expiredCleanupTimer: number | null = null;
let expiredCleanupInitTimer: number | null = null;
let expiredCleanupUnsub: (() => void) | null = null;
let revokedShareUnsub: (() => void) | null = null;
let expiredCleanupInFlight = false;

function loadTrackedMessages(): TrackedShareMessage[] {
    try {
        const raw = localStorage.getItem(TRACKED_MSGS_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function saveTrackedMessages(list: TrackedShareMessage[]) {
    try {
        localStorage.setItem(TRACKED_MSGS_KEY, JSON.stringify(list.slice(-120)));
    } catch {}
}

function trackPostedShareMessage(channelId: string, messageId: string, records: ShareRecord[]) {
    if (!records.length || !channelId || !messageId) return;
    const expiresList = records
        .map(r => (typeof r.expiresAt === "number" && r.expiresAt > 0 ? r.expiresAt : null))
        .filter((v): v is number => v !== null);
    const entry: TrackedShareMessage = {
        channelId,
        messageId,
        shareIds: records.map(r => r.id),
        tokens: records.map(r => r.token).filter(Boolean),
        providers: records.map(r => r.provider),
        urls: records.map(r => r.url),
        expiresAt: expiresList.length ? Math.max(...expiresList) : null,
        createdAt: Date.now()
    };
    const existing = loadTrackedMessages().filter(m => !(m.channelId === channelId && m.messageId === messageId));
    existing.push(entry);
    saveTrackedMessages(existing);
}

async function deleteDiscordChatMessage(channelId: string, messageId: string): Promise<void> {
    if (!channelId || !messageId) return;
    try {
        await RestAPI.del({ url: `/channels/${channelId}/messages/${messageId}` });
    } catch {
        // Message already deleted or lacking permission
    }
}

async function deleteMessagesForRevokedShare(share: ShareRecord): Promise<void> {
    if (share.provider !== "cloudflare" && share.provider !== "webrtc") return;

    const tracked = loadTrackedMessages();
    const keep: TrackedShareMessage[] = [];
    const toDelete: Array<{ channelId: string; messageId: string; }> = [];
    const seenKeys = new Set<string>();
    const candidateChannels = new Set<string>();

    const currentCh = getCurrentChannel()?.id;
    if (currentCh) candidateChannels.add(currentCh);

    const shareUrlClean = (share.url || "").trim();
    const shareToken = (share.token || "").trim();

    for (const msg of tracked) {
        if (msg.channelId) candidateChannels.add(msg.channelId);
        const matchesId = msg.shareIds.includes(share.id);
        const matchesToken = Boolean(shareToken && msg.tokens?.includes(shareToken));
        const matchesUrl = Boolean(shareUrlClean && msg.urls.some(u => u === shareUrlClean || (shareToken && u.includes(shareToken))));
        if (matchesId || matchesToken || matchesUrl) {
            const key = `${msg.channelId}:${msg.messageId}`;
            if (!seenKeys.has(key)) {
                seenKeys.add(key);
                toDelete.push({ channelId: msg.channelId, messageId: msg.messageId });
            }
        } else {
            keep.push(msg);
        }
    }

    if (keep.length !== tracked.length) {
        saveTrackedMessages(keep);
    }

    // Fallback: scan loaded MessageStore messages authored by us in case the message wasn't tracked
    const myId = UserStore?.getCurrentUser?.()?.id;
    if (myId && (shareToken || shareUrlClean)) {
        for (const chId of candidateChannels) {
            try {
                const msgCollection: any = MessageStore?.getMessages?.(chId);
                const rawList: any[] = typeof msgCollection?.toArray === "function"
                    ? msgCollection.toArray()
                    : Array.isArray(msgCollection?._array)
                        ? msgCollection._array
                        : [];
                for (const m of rawList) {
                    if (!m?.id || m.author?.id !== myId) continue;
                    const text = String(m.content || "");
                    if (!text) continue;
                    const hit = (shareUrlClean && text.includes(shareUrlClean))
                        || (shareToken && text.includes(shareToken));
                    if (!hit) continue;
                    const key = `${chId}:${m.id}`;
                    if (!seenKeys.has(key)) {
                        seenKeys.add(key);
                        toDelete.push({ channelId: chId, messageId: String(m.id) });
                    }
                }
            } catch {
                // ignore store scan errors
            }
        }
    }

    for (const target of toDelete) {
        await deleteDiscordChatMessage(target.channelId, target.messageId);
    }
}

async function cleanupExpiredOrRevokedMessages(forceStopEphemeral = false): Promise<void> {
    if (expiredCleanupInFlight) return;
    const tracked = loadTrackedMessages();
    if (!tracked.length) return;

    const st = controller.getState();
    if (!st.initialized && !forceStopEphemeral) return;

    expiredCleanupInFlight = true;
    try {
        const now = Date.now();
        const shareById = new Map(st.shares.map(s => [s.id, s]));
        const activeTunnelOrigin = st.tunnel.running && st.tunnel.publicUrl ? st.tunnel.publicUrl.replace(/\/+$/, "") : null;
        const keep: TrackedShareMessage[] = [];
        const toDelete: TrackedShareMessage[] = [];

        for (const msg of tracked) {
            const isLocalOnly = msg.providers.every(p => p === "cloudflare" || p === "webrtc");
            let shouldDelete = false;
            if (msg.expiresAt !== null && msg.expiresAt <= now) {
                shouldDelete = isLocalOnly;
            } else if (forceStopEphemeral && msg.providers.includes("webrtc")) {
                shouldDelete = true;
            } else if (isLocalOnly && msg.shareIds.length > 0) {
                let anyAlive = false;
                for (let i = 0; i < msg.shareIds.length; i++) {
                    const sid = msg.shareIds[i];
                    const prov = msg.providers[i];
                    const url = msg.urls[i] || "";
                    const rec = shareById.get(sid);
                    if (!rec) continue;
                    if (rec.status === "revoked") continue;
                    if (rec.expiresAt && rec.expiresAt <= now) continue;
                    if (prov === "cloudflare" && activeTunnelOrigin && url.includes(".trycloudflare.com") && !url.startsWith(activeTunnelOrigin)) {
                        continue;
                    }
                    anyAlive = true;
                    break;
                }
                if (!anyAlive) shouldDelete = true;
            }

            if (shouldDelete) toDelete.push(msg);
            else keep.push(msg);
        }

        if (toDelete.length > 0) {
            saveTrackedMessages(keep);
            for (const msg of toDelete) {
                await deleteDiscordChatMessage(msg.channelId, msg.messageId);
            }
        }
    } finally {
        expiredCleanupInFlight = false;
    }
}

async function postShareLinksToChannel(channelId: string, content: string, records: ShareRecord[]) {
    try {
        const res: any = await RestAPI.post({
            url: `/channels/${channelId}/messages`,
            body: { content, flags: 0 }
        });
        const msgId = res?.body?.id || res?.id;
        if (typeof msgId === "string" && msgId) {
            trackPostedShareMessage(channelId, msgId, records);
        }
        return;
    } catch {
        await sendMessage(channelId, { content });
        // Capture message id from MessageStore after fallback send so red-X revocation can delete it
        const tokens = records.map(r => r.token).filter(Boolean);
        window.setTimeout(() => {
            try {
                const myId = UserStore?.getCurrentUser?.()?.id;
                const msgCollection: any = MessageStore?.getMessages?.(channelId);
                const rawList: any[] = typeof msgCollection?.toArray === "function"
                    ? msgCollection.toArray()
                    : Array.isArray(msgCollection?._array)
                        ? msgCollection._array
                        : [];
                for (let i = rawList.length - 1; i >= 0; i--) {
                    const m = rawList[i];
                    if (!m?.id || (myId && m.author?.id !== myId)) continue;
                    const txt = String(m.content || "");
                    if (tokens.some(t => txt.includes(t)) || records.some(r => r.url && txt.includes(r.url))) {
                        trackPostedShareMessage(channelId, String(m.id), records);
                        break;
                    }
                }
            } catch {
                // ignore
            }
        }, 1200);
    }
}

async function sendPendingDirect(channelId: string, includeDraftText: boolean, explicitText?: string) {
    const pending = controller.getPendingFiles(channelId);
    if (!pending.length) return;

    const batchEntries = [...pending];
    let provider: ShareProviderId = settings.store.defaultMethod || "gofile";
    if (provider === "cloudflare" || provider === "litterbox") {
        provider = "gofile";
        settings.store.defaultMethod = "gofile";
    }
    const meta = PROVIDER_META[provider];

    if (meta.maxBytes) {
        const oversized = batchEntries.map(extractFileDescriptor).some(f => f.size > meta.maxBytes!);
        if (oversized) {
            showToast({ text: `${meta.name} admite máximo 1 GB por archivo. Cambia de método en el selector.`, variant: "critical" });
            return;
        }
    }

    const sec: ShareSecurityOptions = {
        pin: securityState.pin.trim() || undefined,
        maxDownloads: securityState.maxDownloads ?? undefined,
        ttlMinutes: securityState.ttlMinutes ?? undefined
    };

    const capturedDraft = explicitText !== undefined
        ? explicitText.trim()
        : (includeDraftText ? (DraftStore.getDraft(channelId, DraftType.ChannelMessage)?.trim() ?? "") : "");

    // Immediately clear the tray and draft so user can drop/send new files right away
    controller.removePendingEntries(channelId, batchEntries);
    updateDraftSecurity({ pin: "", maxDownloads: null, ttlMinutes: null });
    if (capturedDraft && explicitText === undefined) {
        ComponentDispatch?.dispatchToLastSubscribed?.("CLEAR_TEXT");
    }

    const isCloud = provider === "gofile" || provider === "vikingfile" || provider === "pomf2";
    if (isCloud) {
        for (let i = 0; i < batchEntries.length; i++) {
            const draftPrefix = i === 0 ? capturedDraft : "";
            void uploadSingleCloudEntryInChat(channelId, batchEntries[i], provider, sec, draftPrefix);
        }
        return;
    }

    // Hybrid P2P (Iroh + WebRTC): instant link creation
    try {
        const records = await controller.shareFiles(batchEntries, provider, undefined, sec);
        if (!records || records.length === 0) {
            controller.prependPendingFiles(channelId, batchEntries);
            return;
        }
        await controller.refresh().catch(() => {});
        const linksText = records.map(formatShareMessage).join("\n");
        const content = capturedDraft ? `${capturedDraft}\n${linksText}` : linksText;
        try {
            await postShareLinksToChannel(channelId, content, records);
        } catch {
            await copyWithToast(linksText, "Enlace copiado al portapapeles (no se pudo enviar al canal)");
        }
    } catch (err: any) {
        controller.prependPendingFiles(channelId, batchEntries);
        const raw = String(err?.message || err || "No se pudo completar el envío");
        const cleaned = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, "").trim();
        showToast({ text: cleaned || "No se pudo completar el envío", variant: "critical" });
    }
}

function triggerSend(channelId: string, anchorRef?: React.RefObject<HTMLSpanElement | null>) {
    const textArea = anchorRef?.current?.closest('[class*="channelTextArea"]') as HTMLElement | null;
    const draft = DraftStore.getDraft(channelId, DraftType.ChannelMessage)?.trim() ?? "";
    const uploads = UploadAttachmentStore.getUploads(channelId, DraftType.ChannelMessage) ?? [];

    if (draft.length > 0 || uploads.length > 0) {
        const nativeSubmit = textArea?.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (nativeSubmit) {
            nativeSubmit.click();
            return;
        }
    }

    void sendPendingDirect(channelId, true);
}

function hasFilesTransfer(dt: DataTransfer | null | undefined): boolean {
    if (!dt?.types) return false;
    for (let i = 0; i < dt.types.length; i++) {
        if (dt.types[i] === "Files") return true;
    }
    return false;
}

function isPointerOverVoiceCallArea(e: DragEvent): boolean {
    const targetEl = e.target instanceof Element ? e.target : null;
    const chatSelector = '[class*="chatContent_"], [class*="channelTextArea_"], [class*="messagesWrapper_"], [class*="channelChatWrapper_"]';
    if (targetEl?.closest(chatSelector)) return false;

    const callSelector = '[class*="callContainer_"], [class*="channelCallWrapper_"], [class*="voiceCallWrapper_"], [class*="videoGridWrapper_"]';
    if (targetEl?.closest(callSelector)) return true;

    const x = e.clientX;
    const y = e.clientY;
    if (x > 0 || y > 0) {
        const chats = Array.from(document.querySelectorAll(chatSelector));
        for (const c of chats) {
            const r = c.getBoundingClientRect();
            if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return false;
        }
        const calls = Array.from(document.querySelectorAll(callSelector));
        for (const el of calls) {
            const r = el.getBoundingClientRect();
            if (r.width >= 120 && r.height >= 70 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
                return true;
            }
        }
    }
    return false;
}

function getInterceptableDropChannel(e: DragEvent): Channel | null {
    if (!hasFilesTransfer(e.dataTransfer)) return null;
    if (document.querySelector('[class*="standardSidebarView_"]')) return null;

    const targetEl = e.target instanceof Element ? e.target : null;
    const modal = targetEl?.closest('[role="dialog"], [class*="modal_"]');
    if (modal && !modal.closest('[class*="uploadArea_"], [class*="uploadDropModal_"]')) {
        return null;
    }
    if (isPointerOverVoiceCallArea(e)) {
        return null;
    }

    const channel = getCurrentChannel();
    if (!channel) return null;
    if (channel.guild_id && !PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel)) return null;
    return channel;
}

const onDragEnterCapture = (e: DragEvent) => {
    if (!getInterceptableDropChannel(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    setDraggingFile(true);
};

const onDragOverCapture = (e: DragEvent) => {
    if (!getInterceptableDropChannel(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    setDraggingFile(true);
};

const onDragLeaveCapture = (e: DragEvent) => {
    if (!draggingFile) return;
    if (
        e.relatedTarget === null ||
        e.clientX <= 0 ||
        e.clientY <= 0 ||
        e.clientX >= window.innerWidth ||
        e.clientY >= window.innerHeight
    ) {
        setDraggingFile(false);
    }
};

const onDragReset = () => {
    setDraggingFile(false);
};

const onVisibilityReset = () => {
    if (document.hidden) setDraggingFile(false);
};

const onDropCapture = (e: DragEvent) => {
    setDraggingFile(false);
    const dt = e.dataTransfer;
    if (!dt) return;

    const channel = getInterceptableDropChannel(e);
    if (!channel) return;

    const capturedDirs: Array<{ entry: any; nativePath?: string; }> = [];
    const regularFiles: File[] = [];

    if (dt.items?.length) {
        for (let i = 0; i < dt.items.length; i++) {
            const item = dt.items[i];
            if (item.kind !== "file") continue;
            const entry = (item as any).webkitGetAsEntry?.();
            const rawFile = item.getAsFile();
            if (entry?.isDirectory) {
                const nativePath = resolveNativeFilePath(rawFile);
                capturedDirs.push({ entry, nativePath });
            } else if (rawFile) {
                regularFiles.push(rawFile);
            }
        }
    } else if (dt.files?.length) {
        for (let i = 0; i < dt.files.length; i++) {
            regularFiles.push(dt.files[i]);
        }
    }

    if (capturedDirs.length === 0 && regularFiles.length === 0) return;

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    if (capturedDirs.length > 0 && settings.store.autoInterceptOversized) {
        void (async () => {
            const queued: SelectedFileEntry[] = [];
            for (const d of capturedDirs) {
                if (d.nativePath) {
                    const inspected = await controller.inspectFolder(d.nativePath).catch(() => null);
                    if (inspected) {
                        queued.push(inspected);
                        continue;
                    }
                }
                const webDir = await collectDroppedDirectoryEntry(d.entry).catch(() => null);
                if (webDir) queued.push(webDir);
            }

            const limit = getMaxDiscordFileSizeBytes(channel);
            const normalFiles: File[] = [];
            for (const f of regularFiles) {
                if (f.size > limit) queued.push({ kind: "web", file: f, filePath: resolveNativeFilePath(f) });
                else normalFiles.push(f);
            }

            if (normalFiles.length > 0) {
                UploadHandler.promptToUpload(normalFiles, channel, DraftType.ChannelMessage);
            }
            if (queued.length > 0) {
                controller.addPendingFiles(channel.id, queued);
            } else if (capturedDirs.length > 0) {
                showToast({ text: "La carpeta está vacía", variant: "critical" });
            }
        })();
        return;
    }

    if (!settings.store.autoInterceptOversized) {
        if (regularFiles.length > 0) {
            UploadHandler.promptToUpload(regularFiles, channel, DraftType.ChannelMessage);
        }
        return;
    }

    const limit = getMaxDiscordFileSizeBytes(channel);
    const oversized: File[] = [];
    const normal: File[] = [];
    for (const f of regularFiles) {
        if (f.size > limit) oversized.push(f);
        else normal.push(f);
    }

    if (normal.length > 0) {
        UploadHandler.promptToUpload(normal, channel, DraftType.ChannelMessage);
    }
    if (oversized.length > 0) {
        controller.addPendingFiles(channel.id, oversized.map(file => ({
            kind: "web",
            file,
            filePath: resolveNativeFilePath(file)
        })));
    }
};

const onPasteCapture = (e: ClipboardEvent) => {
    const files = e.clipboardData?.files;
    if (!files?.length) return;
    handleCapturedFiles(files, () => {
        e.preventDefault();
        e.stopImmediatePropagation();
    });
};

const onFileInputChangeCapture = (e: Event) => {
    const target = e.target;
    if (!(target instanceof HTMLInputElement) || target.type !== "file" || !target.files?.length) return;
    handleCapturedFiles(target.files, () => {
        e.preventDefault();
        e.stopImmediatePropagation();
        target.value = "";
    });
};

const onKeyDownCapture = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;

    const target = e.target as HTMLElement | null;
    if (!target?.closest('[role="textbox"][data-slate-editor="true"]')) return;

    const channel = getCurrentChannel();
    if (!channel) return;

    const pending = controller.getPendingFiles(channel.id);
    if (!pending.length) return;

    const draft = DraftStore.getDraft(channel.id, DraftType.ChannelMessage)?.trim() ?? "";
    const uploads = UploadAttachmentStore.getUploads(channel.id, DraftType.ChannelMessage) ?? [];

    if (draft.length > 0 || uploads.length > 0) return;

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    void sendPendingDirect(channel.id, false);
};

function StagedAttachmentCard({ entry, onRemove }: {
    entry: SelectedFileEntry;
    onRemove?: () => void;
}) {
    const desc = extractFileDescriptor(entry);
    const [thumbUrl, setThumbUrl] = useState<string | null>(null);
    const isFolderZip = entry.kind === "folder_web" || (entry.kind === "native" && Boolean(entry.native.folderPath || entry.native.filePaths?.length));
    const isZip = isFolderZip || /\.zip$/i.test(desc.filename);

    useEffect(() => {
        if (entry.kind === "web" && entry.file.type.startsWith("image/")) {
            const url = URL.createObjectURL(entry.file);
            setThumbUrl(url);
            return () => URL.revokeObjectURL(url);
        }
        setThumbUrl(null);
    }, [entry]);

    const previewSamples = desc.sampleFiles ?? [];
    const remainingFiles = (desc.fileCount ?? 0) - previewSamples.slice(0, 3).length;
    const sizeLine = isFolderZip && desc.fileCount
        ? `${desc.fileCount} archivos • ${formatBytes(desc.size)}`
        : formatBytes(desc.size);
    const tooltipLines = previewSamples.length
        ? `${desc.filename} (${sizeLine})\n${previewSamples.join("\n")}`
        : `${desc.filename} (${sizeLine})`;

    return (
        <div className="vc-dp2p-attach-card" title={tooltipLines}>
            {onRemove && (
                <div className="vc-dp2p-attach-actions">
                    <button
                        type="button"
                        className="vc-dp2p-attach-action-btn"
                        title="Eliminar archivo adjunto"
                        aria-label={`Eliminar ${desc.filename}`}
                        onClick={onRemove}
                    >
                        <TrashIcon />
                    </button>
                </div>
            )}

            <div className="vc-dp2p-attach-preview">
                {thumbUrl ? (
                    <img src={thumbUrl} alt={desc.filename} className="vc-dp2p-attach-thumb" />
                ) : isZip ? (
                    <div className="vc-dp2p-zip-preview">
                        <ZipArchiveIcon />
                        {previewSamples.length > 0 && (
                            <div className="vc-dp2p-zip-list">
                                {previewSamples.slice(0, 3).map(s => (
                                    <div key={s} className="vc-dp2p-zip-entry">{s}</div>
                                ))}
                                {remainingFiles > 0 && (
                                    <div className="vc-dp2p-zip-more">+{remainingFiles} más</div>
                                )}
                            </div>
                        )}
                    </div>
                ) : (
                    <NativeFileIcon />
                )}
            </div>

            <div className="vc-dp2p-attach-meta">
                <div className="vc-dp2p-attach-name">{desc.filename}</div>
                <div className="vc-dp2p-attach-size">{sizeLine}</div>
            </div>
        </div>
    );
}

function fmtTtlChipLabel(ttl: number | null): string {
    if (!ttl) return "∞";
    if (ttl < 60) return `${ttl}m`;
    if (ttl >= 2880 && ttl % 1440 === 0) return `${Math.round(ttl / 1440)}d`;
    return `${Math.round(ttl / 60)}h`;
}

function FloatingMethodSelector({ textAreaEl, pending }: {
    textAreaEl: HTMLElement | null;
    pending: SelectedFileEntry[];
}) {
    const initialMethod: ShareProviderId = (settings.store.defaultMethod === "cloudflare" || settings.store.defaultMethod === "litterbox" || !settings.store.defaultMethod)
        ? "gofile"
        : settings.store.defaultMethod;
    const [selectedMethod, setSelectedMethod] = useState<ShareProviderId>(initialMethod);
    const [menuOpen, setMenuOpen] = useState(false);
    const [pinOpen, setPinOpen] = useState(false);
    const [maxDlOpen, setMaxDlOpen] = useState(false);
    const [maxDlDraft, setMaxDlDraft] = useState("");
    const [ttlMenuOpen, setTtlMenuOpen] = useState(false);
    const [coords, setCoords] = useState<{ right: number; bottom: number; } | null>(null);
    const wrapRef = useRef<HTMLDivElement | null>(null);
    const sec = useDraftSecurity();

    useEffect(() => {
        const m = settings.store.defaultMethod;
        setSelectedMethod(!m || m === "cloudflare" || m === "litterbox" ? "gofile" : m);
    }, [pending.length]);

    useEffect(() => {
        setMaxDlDraft(sec.maxDownloads ? String(sec.maxDownloads) : "");
    }, [sec.maxDownloads]);

    useLayoutEffect(() => {
        if (!textAreaEl) {
            setCoords(null);
            return;
        }

        const update = () => {
            const rect = textAreaEl.getBoundingClientRect();
            setCoords({
                right: Math.max(12, window.innerWidth - rect.right),
                bottom: Math.max(60, window.innerHeight - rect.top + 6)
            });
        };

        update();
        const ro = new ResizeObserver(update);
        ro.observe(textAreaEl);
        window.addEventListener("resize", update);
        return () => {
            ro.disconnect();
            window.removeEventListener("resize", update);
        };
    }, [textAreaEl, pending.length]);

    useEffect(() => {
        if (!menuOpen && !ttlMenuOpen) return;
        const onDocMouseDown = (e: MouseEvent) => {
            if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
                setMenuOpen(false);
                setTtlMenuOpen(false);
            }
        };
        const onDocKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                setMenuOpen(false);
                setTtlMenuOpen(false);
            }
        };
        document.addEventListener("mousedown", onDocMouseDown, { capture: true });
        document.addEventListener("keydown", onDocKeyDown, { capture: true });
        return () => {
            document.removeEventListener("mousedown", onDocMouseDown, { capture: true });
            document.removeEventListener("keydown", onDocKeyDown, { capture: true });
        };
    }, [menuOpen, ttlMenuOpen]);

    if (!coords) return null;

    const descriptors = pending.map(extractFileDescriptor);
    const activeMeta = PROVIDER_META[selectedMethod];
    const supportsLocalSecurity = selectedMethod === "webrtc";

    function handleMaxDlChange(raw: string) {
        const digits = raw.replace(/\D+/g, "");
        setMaxDlDraft(digits);
        const parsed = Number.parseInt(digits, 10);
        updateDraftSecurity({ maxDownloads: Number.isFinite(parsed) && parsed > 0 ? parsed : null });
    }

    return ReactDOM.createPortal(
        <div
            ref={wrapRef}
            className="vc-dp2p-method-float"
            style={{ right: `${coords.right}px`, bottom: `${coords.bottom}px` }}
        >
            {menuOpen && (
                <div className="vc-dp2p-method-menu" role="listbox" aria-label="Método de envío">
                    {PROVIDER_ORDER.map(p => {
                        const m = PROVIDER_META[p];
                        const isOverLimit = Boolean(m.maxBytes) && descriptors.some(f => f.size > (m.maxBytes ?? Infinity));
                        const isActive = p === selectedMethod;
                        return (
                            <button
                                key={p}
                                type="button"
                                role="option"
                                aria-selected={isActive}
                                className={isActive ? "vc-dp2p-method-item vc-dp2p-method-item-active" : "vc-dp2p-method-item"}
                                onClick={() => {
                                    settings.store.defaultMethod = p;
                                    setSelectedMethod(p);
                                    setMenuOpen(false);
                                }}
                            >
                                <div className="vc-dp2p-method-item-head">
                                    <span className="vc-dp2p-method-brand-wrap">
                                        <ProviderBrandIcon provider={p} size={22} />
                                        <ProviderWordmark provider={p} />
                                    </span>
                                    <span className="vc-dp2p-method-right-badge">
                                        {p === "pomf2" ? (
                                            <span className="vc-dp2p-limit-badge">1GB</span>
                                        ) : (
                                            <span className="vc-dp2p-inf-badge" title="Sin límite de tamaño">
                                                <InfinityGreenIcon />
                                            </span>
                                        )}
                                        {p === "webrtc" && (
                                            <span className="vc-dp2p-fast-badge">
                                                <FastBoltIcon />
                                                <span>Más rápido</span>
                                            </span>
                                        )}
                                    </span>
                                </div>
                                <div className="vc-dp2p-method-item-limit">{m.limitText}</div>
                                {isOverLimit && (
                                    <div className="vc-dp2p-method-item-warn">Algún archivo supera el límite de 1 GB</div>
                                )}
                            </button>
                        );
                    })}
                </div>
            )}

            <div className="vc-dp2p-float-row">
                {supportsLocalSecurity ? (
                    <div className="vc-dp2p-sec-bar">
                        <div className={`vc-dp2p-sec-chip ${sec.pin.trim() || pinOpen ? "vc-dp2p-sec-chip-active" : ""}`}>
                            <button
                                type="button"
                                className="vc-dp2p-sec-chip-btn"
                                title="Proteger con PIN"
                                onClick={() => {
                                    setTtlMenuOpen(false);
                                    setMenuOpen(false);
                                    setPinOpen(v => !v);
                                }}
                            >
                                <LockChipIcon />
                                {!pinOpen && <span>{sec.pin.trim() ? "PIN" : ""}</span>}
                            </button>
                            {pinOpen && (
                                <input
                                    type="password"
                                    className="vc-dp2p-sec-pin-input"
                                    placeholder="PIN"
                                    maxLength={12}
                                    autoFocus
                                    value={sec.pin}
                                    onChange={e => updateDraftSecurity({ pin: e.target.value })}
                                    onKeyDown={e => {
                                        if (e.key === "Enter" || e.key === "Escape") {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            setPinOpen(false);
                                        }
                                    }}
                                    onBlur={() => {
                                        if (!sec.pin.trim()) setPinOpen(false);
                                    }}
                                />
                            )}
                        </div>

                        <div className={`vc-dp2p-sec-chip ${sec.maxDownloads || maxDlOpen ? "vc-dp2p-sec-chip-active" : ""}`}>
                            <button
                                type="button"
                                className="vc-dp2p-sec-chip-btn"
                                title="Límite de descargas (autodestrucción)"
                                onClick={() => {
                                    setTtlMenuOpen(false);
                                    setMenuOpen(false);
                                    setMaxDlOpen(v => !v);
                                }}
                            >
                                <LimitChipIcon />
                                {!maxDlOpen && <span>{sec.maxDownloads ? `${sec.maxDownloads}x` : "∞"}</span>}
                            </button>
                            {maxDlOpen && (
                                <input
                                    type="text"
                                    inputMode="numeric"
                                    className="vc-dp2p-sec-num-input"
                                    placeholder="∞"
                                    maxLength={4}
                                    autoFocus
                                    value={maxDlDraft}
                                    onChange={e => handleMaxDlChange(e.target.value)}
                                    onKeyDown={e => {
                                        if (e.key === "Enter" || e.key === "Escape") {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            setMaxDlOpen(false);
                                        }
                                    }}
                                    onBlur={() => setMaxDlOpen(false)}
                                />
                            )}
                        </div>

                        <div className="vc-dp2p-sec-ttl-wrap">
                            <button
                                type="button"
                                className={`vc-dp2p-sec-chip vc-dp2p-sec-chip-btn ${sec.ttlMinutes || ttlMenuOpen ? "vc-dp2p-sec-chip-active" : ""}`}
                                title="Tiempo límite del enlace"
                                onClick={() => {
                                    setMenuOpen(false);
                                    setMaxDlOpen(false);
                                    setTtlMenuOpen(v => !v);
                                }}
                            >
                                <ClockChipIcon />
                                <span>{fmtTtlChipLabel(sec.ttlMinutes)}</span>
                            </button>
                            {ttlMenuOpen && (
                                <div className="vc-dp2p-ttl-menu" role="listbox" aria-label="Tiempo límite">
                                    {TTL_OPTIONS.map(opt => {
                                        const isActive = sec.ttlMinutes === opt.value;
                                        return (
                                            <button
                                                key={opt.label}
                                                type="button"
                                                role="option"
                                                aria-selected={isActive}
                                                className={`vc-dp2p-ttl-item ${isActive ? "vc-dp2p-ttl-item-active" : ""}`}
                                                onClick={() => {
                                                    updateDraftSecurity({ ttlMinutes: opt.value });
                                                    setTtlMenuOpen(false);
                                                }}
                                            >
                                                {opt.label}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </div>
                ) : null}

                <button
                    type="button"
                    className="vc-dp2p-method-pill"
                    title={`${activeMeta.name} — ${activeMeta.limitText}`}
                    onClick={() => {
                        setTtlMenuOpen(false);
                        setMenuOpen(prev => !prev);
                    }}
                >
                    <ProviderBrandIcon provider={selectedMethod} size={16} />
                    <span>{activeMeta.label}</span>
                    <span className="vc-dp2p-method-caret">{menuOpen ? "▲" : "▼"}</span>
                </button>
            </div>
        </div>,
        document.body
    );
}

function findActiveTextArea(anchorRef?: React.RefObject<HTMLSpanElement | null>): HTMLElement | null {
    return (anchorRef?.current?.closest('[class*="channelTextArea"]')
        || document.querySelector('main [class*="channelTextArea"]')
        || document.querySelector('[class*="channelTextArea"]')) as HTMLElement | null;
}

function findActiveChatContainer(anchorRef?: React.RefObject<HTMLSpanElement | null>): HTMLElement | null {
    return (anchorRef?.current?.closest('[class*="chatContent_"]')
        || anchorRef?.current?.closest('[class*="chat_"]')
        || document.querySelector('main [class*="chatContent_"]')
        || document.querySelector('[class*="chatContent_"]')
        || document.querySelector('[class*="chat_"]')) as HTMLElement | null;
}

function canSendInChannel(channel: Channel | null | undefined): boolean {
    if (!channel) return false;
    if (!channel.guild_id) return true;
    try {
        if (!PermissionStore?.can || PermissionsBits?.SEND_MESSAGES == null) return true;
        return Boolean(PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel));
    } catch {
        return true;
    }
}

function PendingFilesTray({ channelId, anchorRef }: {
    channelId: string;
    anchorRef?: React.RefObject<HTMLSpanElement | null>;
}) {
    const state = usePluginState();
    const pending = state.pendingByChannel[channelId] ?? [];
    const hasAnything = pending.length > 0;
    const [mountNode, setMountNode] = useState<{ el: HTMLElement; textArea: HTMLElement | null; floating: boolean; } | null>(null);
    const hostRef = useRef<HTMLDivElement | null>(null);

    useLayoutEffect(() => {
        if (!hasAnything) {
            if (hostRef.current?.parentElement) {
                hostRef.current.parentElement.removeChild(hostRef.current);
            }
            setMountNode(null);
            return;
        }

        const host = hostRef.current ?? document.createElement("div");
        host.className = "vc-dp2p-tray-host";
        hostRef.current = host;

        const textArea = findActiveTextArea(anchorRef);
        if (textArea) {
            if (host.parentElement !== textArea || textArea.firstChild !== host) {
                textArea.insertBefore(host, textArea.firstChild);
            }
            setMountNode({ el: host, textArea, floating: false });
        } else {
            if (host.parentElement !== document.body) {
                document.body.appendChild(host);
            }
            setMountNode({ el: host, textArea: null, floating: true });
        }
    }, [hasAnything, channelId]);

    useEffect(() => {
        return () => {
            if (hostRef.current?.parentElement) {
                hostRef.current.parentElement.removeChild(hostRef.current);
            }
        };
    }, []);

    if (!hasAnything || !mountNode) return null;

    return (
        <>
            <FloatingMethodSelector
                textAreaEl={mountNode.textArea}
                pending={pending}
            />
            {ReactDOM.createPortal(
                <div className={mountNode.floating ? "vc-dp2p-tray-wrap vc-dp2p-tray-floating" : "vc-dp2p-tray-wrap"}>
                    <div className="vc-dp2p-tray">
                        {pending.map((entry, idx) => {
                            const desc = extractFileDescriptor(entry);
                            return (
                                <StagedAttachmentCard
                                    key={`${desc.filename}-${desc.size}-${idx}`}
                                    entry={entry}
                                    onRemove={() => controller.removePendingFile(channelId, idx)}
                                />
                            );
                        })}
                    </div>
                </div>,
                mountNode.el
            )}
        </>
    );
}

function openChatBarMenu(e: React.MouseEvent, channelId: string) {
    const pendingCount = controller.getPendingFiles(channelId).length;
    try {
        ContextMenuApi.openContextMenu(e, () => (
            <Menu.Menu
                navId="vc-dp2p-chatbar-menu"
                aria-label="Opciones de DiscordP2P"
                onClose={ContextMenuApi.closeContextMenu}
            >
                <Menu.MenuGroup>
                    <Menu.MenuItem
                        id="vc-dp2p-add-file"
                        label="Añadir archivo(s) a la cola"
                        action={() => void pickAndQueueFiles(channelId)}
                    />
                    <Menu.MenuItem
                        id="vc-dp2p-add-files-zip"
                        label="Añadir archivos como .zip"
                        action={() => void pickAndQueueFilesAsZip(channelId)}
                    />
                    <Menu.MenuItem
                        id="vc-dp2p-add-folder"
                        label="Añadir carpeta como .zip"
                        action={() => void pickAndQueueFolder(channelId)}
                    />
                </Menu.MenuGroup>
                {pendingCount > 0 ? (
                    <Menu.MenuGroup>
                        <Menu.MenuItem
                            id="vc-dp2p-send-now"
                            label={`Enviar ahora (${pendingCount})`}
                            action={() => void sendPendingDirect(channelId, true)}
                        />
                        <Menu.MenuItem
                            id="vc-dp2p-clear-queue"
                            label="Vaciar cola"
                            color="danger"
                            action={() => controller.clearPendingFiles(channelId)}
                        />
                    </Menu.MenuGroup>
                ) : null}
                <Menu.MenuSeparator />
                <Menu.MenuGroup>
                    <Menu.MenuItem
                        id="vc-dp2p-manage"
                        label="Abrir panel completo"
                        action={openActiveSharesModal}
                    />
                </Menu.MenuGroup>
            </Menu.Menu>
        ));
    } catch {
        openActiveSharesModal();
    }
}

function FileDropIndicator({ anchorRef }: { anchorRef?: React.RefObject<HTMLSpanElement | null>; }) {
    const dragging = useDraggingFile();
    const [rect, setRect] = useState<{ left: number; top: number; width: number; height: number; emblemBottom: number; } | null>(null);

    useLayoutEffect(() => {
        if (!dragging) {
            setRect(null);
            return;
        }

        const update = () => {
            const chatEl = findActiveChatContainer(anchorRef);
            const textAreaEl = findActiveTextArea(anchorRef);
            if (!chatEl) {
                setRect({
                    left: 16,
                    top: 16,
                    width: Math.max(120, window.innerWidth - 32),
                    height: Math.max(120, window.innerHeight - 32),
                    emblemBottom: 88
                });
                return;
            }
            const cr = chatEl.getBoundingClientRect();
            const inset = 10;
            const frameBottom = cr.bottom - inset;
            const tr = textAreaEl?.getBoundingClientRect();
            const emblemBottom = tr ? Math.max(24, frameBottom - tr.top + 16) : 88;
            setRect({
                left: cr.left + inset,
                top: cr.top + inset,
                width: Math.max(120, cr.width - inset * 2),
                height: Math.max(120, cr.height - inset * 2),
                emblemBottom
            });
        };

        update();
        window.addEventListener("resize", update);
        return () => window.removeEventListener("resize", update);
    }, [dragging]);

    if (!dragging || !rect) return null;

    return ReactDOM.createPortal(
        <div
            className="vc-dp2p-drop-frame"
            style={{
                left: `${rect.left}px`,
                top: `${rect.top}px`,
                width: `${rect.width}px`,
                height: `${rect.height}px`
            }}
            aria-hidden="true"
        >
            <div className="vc-dp2p-drop-emblem" style={{ bottom: `${rect.emblemBottom}px` }}>
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 16V4m0 0-4.5 4.5M12 4l4.5 4.5" />
                    <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
                </svg>
            </div>
        </div>,
        document.body
    );
}

function GlobalOverlaysRoot() {
    const [channelId, setChannelId] = useState<string>(() => getCurrentChannel()?.id || "");

    useEffect(() => {
        const syncChannel = () => {
            const nextId = getCurrentChannel()?.id || "";
            setChannelId(prev => (prev === nextId ? prev : nextId));
        };
        syncChannel();
        const timer = window.setInterval(syncChannel, 400);
        try {
            FluxDispatcher?.subscribe?.("CHANNEL_SELECT", syncChannel);
        } catch {
            // ignore dispatcher subscribe errors
        }
        return () => {
            clearInterval(timer);
            try {
                FluxDispatcher?.unsubscribe?.("CHANNEL_SELECT", syncChannel);
            } catch {
                // ignore dispatcher unsubscribe errors
            }
        };
    }, []);

    return (
        <>
            <FileDropIndicator />
            {channelId ? <PendingFilesTray channelId={channelId} /> : null}
        </>
    );
}

let overlayRootEl: HTMLDivElement | null = null;
let overlayReactRoot: ReturnType<typeof createRoot> | null = null;

function mountGlobalOverlays() {
    if (overlayRootEl) return;
    try {
        const el = document.createElement("div");
        el.id = "vc-dp2p-global-overlays";
        el.style.display = "contents";
        document.body.appendChild(el);
        overlayRootEl = el;
        overlayReactRoot = createRoot(el);
        overlayReactRoot.render(<GlobalOverlaysRoot />);
    } catch (err) {
        console.error("[DiscordP2P] Error montando overlays globales:", err);
    }
}

function unmountGlobalOverlays() {
    try {
        overlayReactRoot?.unmount();
    } catch {
        // ignore unmount errors
    }
    overlayReactRoot = null;
    if (overlayRootEl?.parentElement) {
        overlayRootEl.parentElement.removeChild(overlayRootEl);
    }
    overlayRootEl = null;
}

const ChatBarDropdownButton: ChatBarButtonFactory = ({ channel, isAnyChat }) => {
    const state = usePluginState();
    const anchorRef = useRef<HTMLSpanElement | null>(null);
    const btnWrapRef = useRef<HTMLDivElement | null>(null);
    const [popoverOpen, setPopoverOpen] = useState(false);

    if (!isAnyChat) return null;
    if (!canSendInChannel(channel)) return null;

    const pendingCount = state.pendingByChannel[channel.id]?.length ?? 0;
    const activeCount = state.shares.filter(s => s.status === "active").length;

    return (
        <>
            <span ref={anchorRef} className="vc-dp2p-chatbar-anchor" />
            {popoverOpen && (
                <ActiveSharesPopover
                    anchorEl={btnWrapRef.current ?? anchorRef.current}
                    channelId={channel.id}
                    onSendPending={() => void sendPendingDirect(channel.id, true)}
                    onClose={() => setPopoverOpen(false)}
                />
            )}
            {pendingCount > 0 && (
                <ChatBarButton
                    tooltip={`Enviar ${pendingCount} archivo(s) con DiscordP2P (o pulsa Enter)`}
                    onClick={() => triggerSend(channel.id, anchorRef)}
                >
                    <SendPlaneIcon height={18} width={18} />
                </ChatBarButton>
            )}
            <div ref={btnWrapRef} className="vc-dp2p-chatbar-btn-wrap">
                <ChatBarButton
                    tooltip="DiscordP2P: Envíos rápidos • Clic derecho: Más opciones"
                    onClick={() => setPopoverOpen(v => !v)}
                    onContextMenu={e => {
                        e.preventDefault();
                        e.stopPropagation();
                        setPopoverOpen(false);
                        openChatBarMenu(e, channel.id);
                    }}
                >
                    <DiscordP2PIcon height={20} width={20} />
                </ChatBarButton>
                {activeCount > 0 && (
                    <span className="vc-dp2p-chatbar-badge">{activeCount}</span>
                )}
            </div>
        </>
    );
};

const attachMenuPatch: NavContextMenuPatchCallback = (children, props: { channel: Channel; }) => {
    if (!props?.channel) return;
    if (props.channel.guild_id && !PermissionStore.can(PermissionsBits.SEND_MESSAGES, props.channel)) return;

    children.push(
        <Menu.MenuItem
            id="vc-dp2p-attach-queue"
            label="Añadir archivo grande a la cola (DiscordP2P)"
            icon={DiscordP2PIcon}
            leadingAccessory={{ type: "icon", icon: DiscordP2PIcon }}
            action={() => void pickAndQueueFiles(props.channel.id)}
        />,
        <Menu.MenuItem
            id="vc-dp2p-attach-folder"
            label="Añadir carpeta como .zip (DiscordP2P)"
            icon={DiscordP2PIcon}
            leadingAccessory={{ type: "icon", icon: DiscordP2PIcon }}
            action={() => void pickAndQueueFolder(props.channel.id)}
        />
    );
};

export default definePlugin({
    name: "DiscordP2P",
    description: "Deja archivos o carpetas (.zip) en cola en el chat con PIN, autodestrucción, OpenSubtitles y reproductor integrado.",
    tags: ["Utility", "Privacy", "Chat"],
    authors: [{ name: "DiscordP2P", id: 0n }],
    settings,
    settingsAboutComponent: SettingsPanel,

    start() {
        mountGlobalOverlays();
        void controller.init().catch(err => {
            showToast({ text: `DiscordP2P: ${err?.message || err}`, variant: "critical" });
        });
        startBrowserRpcSync();
        window.addEventListener("dragenter", onDragEnterCapture, { capture: true });
        window.addEventListener("dragover", onDragOverCapture, { capture: true });
        window.addEventListener("dragleave", onDragLeaveCapture, { capture: true });
        window.addEventListener("drop", onDropCapture, { capture: true });
        window.addEventListener("dragend", onDragReset, { capture: true });
        window.addEventListener("blur", onDragReset);
        document.addEventListener("visibilitychange", onVisibilityReset);
        document.addEventListener("paste", onPasteCapture, { capture: true });
        document.addEventListener("change", onFileInputChangeCapture, { capture: true });
        document.addEventListener("keydown", onKeyDownCapture, { capture: true });

        revokedShareUnsub = controller.onShareRevoked(share => {
            void deleteMessagesForRevokedShare(share);
        });
        expiredCleanupUnsub = controller.subscribe(() => {
            void cleanupExpiredOrRevokedMessages(false);
        });
        expiredCleanupInitTimer = window.setTimeout(() => {
            void cleanupExpiredOrRevokedMessages(false);
            expiredCleanupTimer = window.setInterval(() => void cleanupExpiredOrRevokedMessages(false), 30_000);
        }, 6000);
    },

    stop() {
        unmountGlobalOverlays();
        if (expiredCleanupInitTimer !== null) {
            clearTimeout(expiredCleanupInitTimer);
            expiredCleanupInitTimer = null;
        }
        if (expiredCleanupTimer !== null) {
            clearInterval(expiredCleanupTimer);
            expiredCleanupTimer = null;
        }
        if (revokedShareUnsub) {
            revokedShareUnsub();
            revokedShareUnsub = null;
        }
        if (expiredCleanupUnsub) {
            expiredCleanupUnsub();
            expiredCleanupUnsub = null;
        }
        void cleanupExpiredOrRevokedMessages(true);
        setDraggingFile(false);
        stopBrowserRpcSync();
        window.removeEventListener("dragenter", onDragEnterCapture, { capture: true });
        window.removeEventListener("dragover", onDragOverCapture, { capture: true });
        window.removeEventListener("dragleave", onDragLeaveCapture, { capture: true });
        window.removeEventListener("drop", onDropCapture, { capture: true });
        window.removeEventListener("dragend", onDragReset, { capture: true });
        window.removeEventListener("blur", onDragReset);
        document.removeEventListener("visibilitychange", onVisibilityReset);
        document.removeEventListener("paste", onPasteCapture, { capture: true });
        document.removeEventListener("change", onFileInputChangeCapture, { capture: true });
        document.removeEventListener("keydown", onKeyDownCapture, { capture: true });
        controller.destroy();
    },

    flux: {
        START_SESSION() {
            FluxDispatcher.wait(() => refreshBrowserRpcNow());
        }
    },

    async onBeforeMessageSend(channelId, messageObj) {
        const pending = controller.getPendingFiles(channelId);
        if (!pending.length) return;

        const draftText = messageObj.content?.trim() ?? "";
        ComponentDispatch?.dispatchToLastSubscribed?.("CLEAR_TEXT");
        void sendPendingDirect(channelId, false, draftText);
        return { cancel: true };
    },

    chatBarButton: {
        icon: DiscordP2PIcon,
        render: ChatBarDropdownButton
    },

    contextMenus: {
        "channel-attach": attachMenuPatch
    },

    renderMessageAccessory: props =>
        !props.isMessageSnapshot
            ? <ShareAttachmentCard message={props.message} />
            : null,

    toolboxActions: {
        "DiscordP2P: Añadir archivo grande a la cola": () => {
            const ch = getCurrentChannel();
            if (!ch) {
                showToast({ text: "Abre un canal primero", variant: "critical" });
                return;
            }
            void pickAndQueueFiles(ch.id);
        },
        "DiscordP2P: Añadir carpeta (.zip) a la cola": () => {
            const ch = getCurrentChannel();
            if (!ch) {
                showToast({ text: "Abre un canal primero", variant: "critical" });
                return;
            }
            void pickAndQueueFolder(ch.id);
        },
        "DiscordP2P: Envíos activos y Túnel": openActiveSharesModal
    }
});
