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
    NavigationRouter,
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
import type { ShareProviderId, ShareRecord, ShareSecurityOptions, UploadProgress, WebFolderEntryMeta } from "./types";

const PROVIDER_ORDER: ShareProviderId[] = ["cloudflare", "pomf2", "gofile", "vikingfile", "webrtc"];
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

interface ActiveSendBatch {
    channelId: string;
    provider: ShareProviderId;
    entries: SelectedFileEntry[];
}

let sendInFlight = false;
const activeSendBatchListeners = new Set<(batch: ActiveSendBatch | null) => void>();
let currentActiveSendBatch: ActiveSendBatch | null = null;
const statusListeners = new Set<(status: string | null) => void>();
let currentSendStatus: string | null = null;
const uploadProgressListeners = new Set<(p: UploadProgress | null) => void>();
let currentUploadProgress: UploadProgress | null = null;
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

function setActiveSendBatch(batch: ActiveSendBatch | null) {
    currentActiveSendBatch = batch;
    for (const fn of activeSendBatchListeners) fn(batch);
}

function useActiveSendBatch(): ActiveSendBatch | null {
    const [batch, setBatch] = useState(currentActiveSendBatch);
    useEffect(() => {
        setBatch(currentActiveSendBatch);
        activeSendBatchListeners.add(setBatch);
        return () => { activeSendBatchListeners.delete(setBatch); };
    }, []);
    return batch;
}

function setSendStatus(status: string | null) {
    currentSendStatus = status;
    for (const fn of statusListeners) fn(status);
}

function useSendStatus(): string | null {
    const [status, setStatus] = useState(currentSendStatus);
    useEffect(() => {
        setStatus(currentSendStatus);
        statusListeners.add(setStatus);
        return () => { statusListeners.delete(setStatus); };
    }, []);
    return status;
}

function setUploadProgress(p: UploadProgress | null) {
    currentUploadProgress = p;
    for (const fn of uploadProgressListeners) fn(p);
}

function useUploadProgress(): UploadProgress | null {
    const [prog, setProg] = useState(currentUploadProgress);
    useEffect(() => {
        setProg(currentUploadProgress);
        uploadProgressListeners.add(setProg);
        return () => { uploadProgressListeners.delete(setProg); };
    }, []);
    return prog;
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

async function sharePendingWithSelectedMethod(channelId: string, batchOverride?: SelectedFileEntry[]): Promise<ShareRecord[] | null> {
    const pending = batchOverride ?? controller.getPendingFiles(channelId);
    if (!pending.length) return null;

    const provider: ShareProviderId = settings.store.defaultMethod || "cloudflare";
    const meta = PROVIDER_META[provider];

    if (meta.maxBytes) {
        const oversized = pending.map(extractFileDescriptor).some(f => f.size > meta.maxBytes!);
        if (oversized) {
            showToast({ text: `${meta.name} admite máximo 1 GB por archivo. Cambia de método en el selector.`, variant: "critical" });
            return null;
        }
    }

    const sec: ShareSecurityOptions = {
        pin: securityState.pin.trim() || undefined,
        maxDownloads: securityState.maxDownloads ?? undefined,
        ttlMinutes: securityState.ttlMinutes ?? undefined
    };

    setSendStatus(`Preparando (${meta.name})...`);
    const isCloud = provider === "litterbox" || provider === "gofile" || provider === "vikingfile" || provider === "pomf2";
    if (isCloud) {
        const first = extractFileDescriptor(pending[0]);
        setUploadProgress({
            taskId: "init",
            channelId,
            provider,
            filename: first.filename,
            loaded: 0,
            total: first.size,
            speedBps: 0,
            stage: "preparing"
        });
    }
    try {
        const records = await controller.shareFiles(
            pending,
            provider,
            p => {
                if (isCloud) {
                    setUploadProgress({ ...p, channelId });
                }
                if (p.stage === "preparing") {
                    setSendStatus(`Iniciando ${meta.name}...`);
                } else if (p.stage === "finalizing") {
                    setSendStatus(isCloud ? `Procesando en ${meta.name}...` : "Verificando enlace...");
                } else {
                    const pct = p.total > 0 ? Math.min(100, Math.round((p.loaded / p.total) * 100)) : 0;
                    setSendStatus(`${meta.name}: ${pct}%`);
                }
            },
            sec
        );
        updateDraftSecurity({ pin: "", maxDownloads: null, ttlMinutes: null });
        return records;
    } catch (err: any) {
        const raw = String(err?.message || err || "No se pudo completar el envío");
        const cleaned = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, "").trim();
        showToast({ text: cleaned || "No se pudo completar el envío", variant: "critical" });
        return null;
    } finally {
        setSendStatus(null);
        setUploadProgress(null);
    }
}

const TRACKED_MSGS_KEY = "dp2p_tracked_chat_msgs_v1";

interface TrackedShareMessage {
    channelId: string;
    messageId: string;
    shareIds: string[];
    providers: ShareProviderId[];
    urls: string[];
    expiresAt: number | null;
    createdAt: number;
}

let expiredCleanupTimer: number | null = null;
let expiredCleanupInitTimer: number | null = null;
let expiredCleanupUnsub: (() => void) | null = null;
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
    try {
        const endpoint = Constants?.Endpoints?.MESSAGE
            ? Constants.Endpoints.MESSAGE(channelId, messageId)
            : `/channels/${channelId}/messages/${messageId}`;
        await RestAPI.del({ url: endpoint });
    } catch {
        // Message already deleted or lacking permission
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
    const endpoint = Constants?.Endpoints?.MESSAGES
        ? Constants.Endpoints.MESSAGES(channelId)
        : `/channels/${channelId}/messages`;
    try {
        const res = await RestAPI.post({
            url: endpoint,
            body: { content }
        });
        const msgId = res?.body?.id;
        if (typeof msgId === "string" && msgId) {
            trackPostedShareMessage(channelId, msgId, records);
        }
        return;
    } catch {
        await sendMessage(channelId, { content });
    }
}

async function sendPendingDirect(channelId: string, includeDraftText: boolean, explicitText?: string) {
    if (sendInFlight) return;
    const pending = controller.getPendingFiles(channelId);
    if (!pending.length) return;

    const batchEntries = [...pending];
    const provider: ShareProviderId = settings.store.defaultMethod || "cloudflare";

    const capturedDraft = explicitText !== undefined
        ? explicitText.trim()
        : (includeDraftText ? (DraftStore.getDraft(channelId, DraftType.ChannelMessage)?.trim() ?? "") : "");

    controller.removePendingEntries(channelId, batchEntries);
    setActiveSendBatch({ channelId, provider, entries: batchEntries });

    sendInFlight = true;
    try {
        const records = await sharePendingWithSelectedMethod(channelId, batchEntries);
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
        controller.removePendingEntries(channelId, batchEntries);

        if (capturedDraft && explicitText === undefined) {
            ComponentDispatch?.dispatchToLastSubscribed?.("CLEAR_TEXT");
        }
    } finally {
        setActiveSendBatch(null);
        sendInFlight = false;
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

function QueueBadgeIcon() {
    return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12.89 1.45l8 4A2 2 0 0 1 22 7.24v9.53a2 2 0 0 1-1.11 1.79l-8 4a2 2 0 0 1-1.79 0l-8-4a2 2 0 0 1-1.1-1.8V7.24a2 2 0 0 1 1.11-1.79l8-4a2 2 0 0 1 1.78 0Z" />
            <polyline points="2.32 6.16 12 11 21.68 6.16" />
            <line x1="12" y1="22.76" x2="12" y2="11" />
        </svg>
    );
}

function FloatingMethodSelector({ textAreaEl, pending, cloudflaredInstalled, queuedEntries, onRemoveQueued, isSendingHere }: {
    textAreaEl: HTMLElement | null;
    pending: SelectedFileEntry[];
    cloudflaredInstalled: boolean;
    queuedEntries?: SelectedFileEntry[];
    onRemoveQueued?: (index: number) => void;
    isSendingHere?: boolean;
}) {
    const queuedList = queuedEntries ?? [];
    const hasQueued = queuedList.length > 0;
    const [selectedMethod, setSelectedMethod] = useState<ShareProviderId>(settings.store.defaultMethod || "cloudflare");
    const [menuOpen, setMenuOpen] = useState(false);
    const [queueMenuOpen, setQueueMenuOpen] = useState(false);
    const [pinOpen, setPinOpen] = useState(false);
    const [maxDlOpen, setMaxDlOpen] = useState(false);
    const [maxDlDraft, setMaxDlDraft] = useState("");
    const [ttlMenuOpen, setTtlMenuOpen] = useState(false);
    const [installingCf, setInstallingCf] = useState(false);
    const [coords, setCoords] = useState<{ right: number; bottom: number; } | null>(null);
    const wrapRef = useRef<HTMLDivElement | null>(null);
    const globalSendStatus = useSendStatus();
    const sendStatus = isSendingHere ? globalSendStatus : null;
    const sec = useDraftSecurity();

    useEffect(() => {
        if (!hasQueued) {
            setQueueMenuOpen(false);
        }
    }, [hasQueued]);

    useEffect(() => {
        setSelectedMethod(settings.store.defaultMethod || "cloudflare");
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
        if (!menuOpen && !ttlMenuOpen && !queueMenuOpen) return;
        const onDocMouseDown = (e: MouseEvent) => {
            if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
                setMenuOpen(false);
                setTtlMenuOpen(false);
                setQueueMenuOpen(false);
            }
        };
        const onDocKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                setMenuOpen(false);
                setTtlMenuOpen(false);
                setQueueMenuOpen(false);
            }
        };
        document.addEventListener("mousedown", onDocMouseDown, { capture: true });
        document.addEventListener("keydown", onDocKeyDown, { capture: true });
        return () => {
            document.removeEventListener("mousedown", onDocMouseDown, { capture: true });
            document.removeEventListener("keydown", onDocKeyDown, { capture: true });
        };
    }, [menuOpen, ttlMenuOpen, queueMenuOpen]);

    if (!coords) return null;

    const descriptors = pending.map(extractFileDescriptor);
    const activeMeta = PROVIDER_META[selectedMethod];
    const supportsLocalSecurity = selectedMethod === "cloudflare" || selectedMethod === "webrtc";

    async function handleInstallCf(e: React.MouseEvent) {
        e.stopPropagation();
        setInstallingCf(true);
        try {
            await controller.installCloudflared();
            showToast({ text: "cloudflared instalado correctamente", variant: "success" });
        } catch (err: any) {
            showToast({ text: err?.message || "No se pudo instalar cloudflared", variant: "critical" });
        } finally {
            setInstallingCf(false);
        }
    }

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
                                    <span>{m.label}</span>
                                    {isActive && (
                                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                            <polyline points="20 6 9 17 4 12" />
                                        </svg>
                                    )}
                                </div>
                                <div className="vc-dp2p-method-item-limit">{m.limitText}</div>
                                {isOverLimit && (
                                    <div className="vc-dp2p-method-item-warn">Algún archivo supera el límite de 1 GB</div>
                                )}
                                {p === "cloudflare" && !cloudflaredInstalled && (
                                    <div className="vc-dp2p-method-item-warn">
                                        {installingCf ? "Instalando cloudflared..." : "Falta instalar cloudflared (clic en Instalar abajo)"}
                                    </div>
                                )}
                            </button>
                        );
                    })}

                    {!cloudflaredInstalled && (
                        <button
                            type="button"
                            className="vc-dp2p-method-item"
                            disabled={installingCf}
                            onClick={e => void handleInstallCf(e)}
                        >
                            <div className="vc-dp2p-method-item-head">
                                <span>{installingCf ? "Descargando cloudflared..." : "Instalar cloudflared ahora"}</span>
                            </div>
                        </button>
                    )}
                </div>
            )}

            <div className="vc-dp2p-float-row">
                {hasQueued && (
                    <div className="vc-dp2p-queue-badge-wrap">
                        <button
                            type="button"
                            className={`vc-dp2p-queue-badge-btn${queueMenuOpen ? " active" : ""}`}
                            title={`${queuedList.length} ${queuedList.length === 1 ? "archivo en cola" : "archivos en cola"} (bajarán al terminar el envío actual)`}
                            aria-label={`${queuedList.length} en cola`}
                            onClick={() => {
                                setMenuOpen(false);
                                setTtlMenuOpen(false);
                                setQueueMenuOpen(v => !v);
                            }}
                        >
                            <QueueBadgeIcon />
                            <span className="vc-dp2p-queue-badge-count">{queuedList.length > 99 ? "99+" : queuedList.length}</span>
                        </button>
                        {queueMenuOpen && (
                            <div className="vc-dp2p-queue-menu" role="list" aria-label="Archivos en cola">
                                <div className="vc-dp2p-queue-menu-head">
                                    En cola ({queuedList.length})
                                </div>
                                {queuedList.map((entry, idx) => {
                                    const d = extractFileDescriptor(entry);
                                    return (
                                        <div key={`${d.filename}-${d.size}-${idx}`} className="vc-dp2p-queue-menu-item" role="listitem">
                                            <span className="vc-dp2p-queue-menu-name" title={d.filename}>{d.filename}</span>
                                            <span className="vc-dp2p-queue-menu-size">{formatBytes(d.size)}</span>
                                            {onRemoveQueued && (
                                                <button
                                                    type="button"
                                                    className="vc-dp2p-queue-menu-del"
                                                    title="Quitar de la cola"
                                                    aria-label={`Quitar ${d.filename}`}
                                                    onClick={() => onRemoveQueued(idx)}
                                                >
                                                    ×
                                                </button>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                )}

                {supportsLocalSecurity && !sendStatus ? (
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
                    className={`vc-dp2p-method-pill ${sendStatus ? "vc-dp2p-method-pill-loading" : ""}`}
                    disabled={Boolean(sendStatus)}
                    title={`${activeMeta.name} — ${activeMeta.limitText}`}
                    onClick={() => {
                        setTtlMenuOpen(false);
                        setMenuOpen(prev => !prev);
                    }}
                >
                    {sendStatus ? <span className="vc-dp2p-method-spinner" aria-hidden="true" /> : null}
                    <span>{sendStatus || activeMeta.label}</span>
                    {!sendStatus ? <span className="vc-dp2p-method-caret">{menuOpen ? "▲" : "▼"}</span> : null}
                </button>
            </div>
        </div>,
        document.body
    );
}

function CloudUploadProgressBar({ progress }: { progress: UploadProgress; }) {
    const providerName = PROVIDER_META[progress.provider]?.name ?? progress.provider;
    const pct = progress.total > 0 ? Math.min(100, Math.round((progress.loaded / progress.total) * 100)) : 0;
    const isFinalizing = progress.stage === "finalizing";
    const isPreparing = progress.stage === "preparing";
    const stageText = isPreparing
        ? `Preparando subida a ${providerName}...`
        : isFinalizing
            ? `Procesando en ${providerName}...`
            : `${pct}% • ${formatBytes(progress.loaded)} / ${formatBytes(progress.total)}${progress.speedBps && progress.speedBps > 0 ? ` • ${formatBytes(progress.speedBps)}/s` : ""}`;

    return (
        <div className="vc-dp2p-cloud-upload">
            <div className="vc-dp2p-cloud-upload-head">
                <div className="vc-dp2p-cloud-upload-info">
                    <span className="vc-dp2p-cloud-upload-badge">{providerName}</span>
                    <span className="vc-dp2p-cloud-upload-name" title={progress.filename}>{progress.filename}</span>
                </div>
                <div className="vc-dp2p-cloud-upload-right">
                    <span className="vc-dp2p-cloud-upload-meta">{stageText}</span>
                    {progress.taskId && progress.taskId !== "init" && (
                        <button
                            type="button"
                            className="vc-dp2p-cloud-cancel"
                            title="Cancelar subida"
                            aria-label="Cancelar subida"
                            onClick={() => void controller.cancelUpload(progress.taskId)}
                        >
                            ×
                        </button>
                    )}
                </div>
            </div>
            <div className="vc-dp2p-cloud-bar-track">
                <div
                    className={`vc-dp2p-cloud-bar-fill${isFinalizing || isPreparing ? " indeterminate" : ""}`}
                    style={isFinalizing || isPreparing ? undefined : { width: `${pct}%` }}
                />
            </div>
        </div>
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
    const uploadProgress = useUploadProgress();
    const activeBatch = useActiveSendBatch();
    const pending = state.pendingByChannel[channelId] ?? [];
    const isSendingHere = Boolean(activeBatch && activeBatch.channelId === channelId);
    const uploadProgressHere = uploadProgress && uploadProgress.channelId === channelId ? uploadProgress : null;
    const displayedEntries = isSendingHere ? activeBatch!.entries : pending;
    const queuedEntries = isSendingHere ? pending : [];
    const hasAnything = displayedEntries.length > 0 || queuedEntries.length > 0 || Boolean(uploadProgressHere);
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
            {(displayedEntries.length > 0 || queuedEntries.length > 0) && (
                <FloatingMethodSelector
                    textAreaEl={mountNode.textArea}
                    pending={displayedEntries}
                    cloudflaredInstalled={state.tunnel.cloudflaredInstalled}
                    queuedEntries={queuedEntries}
                    onRemoveQueued={idx => controller.removePendingFile(channelId, idx)}
                    isSendingHere={isSendingHere}
                />
            )}
            {ReactDOM.createPortal(
                <div className={mountNode.floating ? "vc-dp2p-tray-wrap vc-dp2p-tray-floating" : "vc-dp2p-tray-wrap"}>
                    {uploadProgressHere && <CloudUploadProgressBar progress={uploadProgressHere} />}
                    {displayedEntries.length > 0 && (
                        <div className="vc-dp2p-tray">
                            {displayedEntries.map((entry, idx) => {
                                const desc = extractFileDescriptor(entry);
                                return (
                                    <StagedAttachmentCard
                                        key={`${desc.filename}-${desc.size}-${idx}`}
                                        entry={entry}
                                        onRemove={isSendingHere ? undefined : () => controller.removePendingFile(channelId, idx)}
                                    />
                                );
                            })}
                        </div>
                    )}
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

function BackgroundSendRingWidget({ currentChannelId }: { currentChannelId: string; }) {
    const activeBatch = useActiveSendBatch();
    const uploadProgress = useUploadProgress();
    const sendStatus = useSendStatus();

    const sendingChannelId = activeBatch?.channelId || uploadProgress?.channelId || "";
    if (!sendingChannelId || sendingChannelId === currentChannelId) return null;

    const provider = uploadProgress?.provider || activeBatch?.provider || "cloudflare";
    const providerName = PROVIDER_META[provider]?.name ?? provider;
    const isCloud = provider === "gofile" || provider === "pomf2" || provider === "vikingfile" || provider === "litterbox";
    const hasPct = Boolean(uploadProgress && uploadProgress.stage === "uploading" && uploadProgress.total > 0);
    const pct = hasPct ? Math.min(100, Math.max(0, Math.round((uploadProgress!.loaded / uploadProgress!.total) * 100))) : 0;
    const firstFilename = uploadProgress?.filename
        || (activeBatch?.entries[0] ? extractFileDescriptor(activeBatch.entries[0]).filename : "archivo");
    const countSuffix = activeBatch && activeBatch.entries.length > 1 ? ` (+${activeBatch.entries.length - 1})` : "";
    const statusLabel = sendStatus || (hasPct ? `${providerName}: ${pct}%` : `Enviando por ${providerName}...`);
    const tooltip = `${statusLabel}\n${firstFilename}${countSuffix}\nClic para volver al chat`;

    const radius = 15;
    const circumference = 2 * Math.PI * radius;
    const dashOffset = hasPct ? circumference * (1 - pct / 100) : circumference * 0.72;
    const ringColorClass = isCloud ? "is-cloud" : "is-local";

    function handleJumpToChannel() {
        try {
            const ch = ChannelStore?.getChannel?.(sendingChannelId);
            const guildSeg = ch?.guild_id || "@me";
            NavigationRouter?.transitionTo?.(`/channels/${guildSeg}/${sendingChannelId}`);
        } catch {
            // ignore navigation errors
        }
    }

    return ReactDOM.createPortal(
        <button
            type="button"
            className={`vc-dp2p-bg-ring ${ringColorClass}`}
            title={tooltip}
            aria-label={tooltip}
            onClick={handleJumpToChannel}
        >
            <svg className={`vc-dp2p-bg-ring-svg${hasPct ? "" : " indeterminate"}`} width="38" height="38" viewBox="0 0 38 38" aria-hidden="true">
                <circle className="vc-dp2p-bg-ring-track" cx="19" cy="19" r={radius} />
                <circle
                    className="vc-dp2p-bg-ring-fill"
                    cx="19"
                    cy="19"
                    r={radius}
                    strokeDasharray={circumference}
                    strokeDashoffset={dashOffset}
                />
            </svg>
            <span className="vc-dp2p-bg-ring-label">
                {hasPct ? `${pct}%` : (
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M12 19V5m0 0-6 6m6-6 6 6" />
                    </svg>
                )}
            </span>
        </button>,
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
            <BackgroundSendRingWidget currentChannelId={channelId} />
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

        if (sendInFlight) {
            return { cancel: true };
        }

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
