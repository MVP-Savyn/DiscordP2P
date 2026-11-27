import "./styles.css";

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { showNotice } from "@api/Notices";
import { getCurrentChannel, sendMessage } from "@utils/discord";
import definePlugin, { IconComponent } from "@utils/types";
import { Channel, Guild } from "@vencord/discord-types";
import { DraftType } from "@vencord/discord-types/enums";
import {
    ComponentDispatch,
    ContextMenuApi,
    DraftStore,
    FluxDispatcher,
    GuildStore,
    Menu,
    PermissionsBits,
    PermissionStore,
    ReactDOM,
    showToast,
    UploadAttachmentStore,
    UploadHandler,
    useEffect,
    useLayoutEffect,
    UserStore,
    useRef,
    useState
} from "@webpack/common";

import { openActiveSharesModal } from "./components/ActiveSharesModal";
import { SettingsPanel } from "./components/SettingsPanel";
import { ShareAttachmentCard } from "./components/ShareAttachmentCard";
import {
    controller,
    extractFileDescriptor,
    formatBytes,
    formatShareMessage,
    Native,
    SelectedFileEntry,
    usePluginState
} from "./controller";
import { PROVIDER_META, settings } from "./settings";
import { refreshBrowserRpcNow, startBrowserRpcSync, stopBrowserRpcSync } from "./rpcClient";
import type { ShareProviderId, ShareRecord } from "./types";

const PROVIDER_ORDER: ShareProviderId[] = ["cloudflare", "litterbox", "gofile", "webrtc"];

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

function TrashIcon() {
    return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M14.25 1c.41 0 .75.34.75.75V3h5.25c.41 0 .75.34.75.75v.5c0 .41-.34.75-.75.75H3.75A.75.75 0 0 1 3 4.25v-.5c0-.41.34-.75.75-.75H9V1.75c0-.41.34-.75.75-.75h4.5ZM5.77 7.13a.5.5 0 0 1 .5-.53h11.46a.5.5 0 0 1 .5.53l-.7 12.95A2 2 0 0 1 15.53 22H8.47a2 2 0 0 1-2-1.92l-.7-12.95Z" />
        </svg>
    );
}

let sendInFlight = false;
const statusListeners = new Set<(status: string | null) => void>();
let currentSendStatus: string | null = null;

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
        file
    }));
    controller.addPendingFiles(channel.id, entries);
}

async function pickAndQueueFiles(channelId: string) {
    const picked = await controller.pickFiles();
    if (!picked.length) return;
    controller.addPendingFiles(channelId, picked);
}

async function sharePendingWithSelectedMethod(channelId: string): Promise<ShareRecord[] | null> {
    const pending = controller.getPendingFiles(channelId);
    if (!pending.length) return null;

    const provider: ShareProviderId = settings.store.defaultMethod || "cloudflare";
    const meta = PROVIDER_META[provider];

    if (provider === "litterbox") {
        const oversized = pending.map(extractFileDescriptor).some(f => f.size > (meta.maxBytes ?? Infinity));
        if (oversized) {
            showToast({ text: "Litterbox admite máximo 1 GB por archivo. Cambia de método en el selector.", variant: "critical" });
            return null;
        }
    }

    setSendStatus(`Preparando (${meta.name})...`);
    try {
        const records = await controller.shareFiles(pending, provider, p => {
            if (p.stage === "preparing") {
                setSendStatus(`Iniciando ${meta.name}...`);
            } else if (p.stage === "finalizing") {
                setSendStatus("Verificando enlace...");
            } else {
                const pct = p.total > 0 ? Math.min(100, Math.round((p.loaded / p.total) * 100)) : 0;
                setSendStatus(`${meta.name}: ${pct}%`);
            }
        });
        return records;
    } catch (err: any) {
        showToast({ text: err?.message || "No se pudo completar el envío", variant: "critical" });
        return null;
    } finally {
        setSendStatus(null);
    }
}

async function sendPendingDirect(channelId: string, includeDraftText: boolean) {
    if (sendInFlight) return;
    const pending = controller.getPendingFiles(channelId);
    if (!pending.length) return;

    sendInFlight = true;
    try {
        const records = await sharePendingWithSelectedMethod(channelId);
        if (!records) return;

        const linksText = records.map(formatShareMessage).join("\n");
        const draft = includeDraftText
            ? (DraftStore.getDraft(channelId, DraftType.ChannelMessage)?.trim() ?? "")
            : "";
        const content = draft ? `${draft}\n${linksText}` : linksText;

        await sendMessage(channelId, { content });
        controller.clearPendingFiles(channelId);

        if (draft) {
            ComponentDispatch?.dispatchToLastSubscribed?.("CLEAR_TEXT");
        }
    } finally {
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

const onDropCapture = (e: DragEvent) => {
    const files = e.dataTransfer?.files;
    if (!files?.length) return;
    handleCapturedFiles(files, () => {
        e.preventDefault();
        e.stopImmediatePropagation();
    });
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
    onRemove: () => void;
}) {
    const desc = extractFileDescriptor(entry);
    const [thumbUrl, setThumbUrl] = useState<string | null>(null);

    useEffect(() => {
        if (entry.kind === "web" && entry.file.type.startsWith("image/")) {
            const url = URL.createObjectURL(entry.file);
            setThumbUrl(url);
            return () => URL.revokeObjectURL(url);
        }
        setThumbUrl(null);
    }, [entry]);

    return (
        <div className="vc-dp2p-attach-card" title={`${desc.filename} (${formatBytes(desc.size)})`}>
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

            <div className="vc-dp2p-attach-preview">
                {thumbUrl
                    ? <img src={thumbUrl} alt={desc.filename} className="vc-dp2p-attach-thumb" />
                    : <NativeFileIcon />}
            </div>

            <div className="vc-dp2p-attach-meta">
                <div className="vc-dp2p-attach-name">{desc.filename}</div>
                <div className="vc-dp2p-attach-size">{formatBytes(desc.size)}</div>
            </div>
        </div>
    );
}

function FloatingMethodSelector({ textAreaEl, pending, cloudflaredInstalled }: {
    textAreaEl: HTMLElement | null;
    pending: SelectedFileEntry[];
    cloudflaredInstalled: boolean;
}) {
    const [selectedMethod, setSelectedMethod] = useState<ShareProviderId>(settings.store.defaultMethod || "cloudflare");
    const [menuOpen, setMenuOpen] = useState(false);
    const [installingCf, setInstallingCf] = useState(false);
    const [coords, setCoords] = useState<{ right: number; bottom: number; } | null>(null);
    const wrapRef = useRef<HTMLDivElement | null>(null);
    const sendStatus = useSendStatus();

    useEffect(() => {
        setSelectedMethod(settings.store.defaultMethod || "cloudflare");
    }, [pending.length]);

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
        if (!menuOpen) return;
        const onDocMouseDown = (e: MouseEvent) => {
            if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
                setMenuOpen(false);
            }
        };
        document.addEventListener("mousedown", onDocMouseDown, { capture: true });
        return () => document.removeEventListener("mousedown", onDocMouseDown, { capture: true });
    }, [menuOpen]);

    if (!coords) return null;

    const descriptors = pending.map(extractFileDescriptor);
    const activeMeta = PROVIDER_META[selectedMethod];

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
                        const isOverLitterbox = p === "litterbox" && descriptors.some(f => f.size > (m.maxBytes ?? Infinity));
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
                                {isOverLitterbox && (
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

            <button
                type="button"
                className="vc-dp2p-method-pill"
                disabled={Boolean(sendStatus)}
                title={`${activeMeta.name} — ${activeMeta.limitText}`}
                onClick={() => setMenuOpen(prev => !prev)}
            >
                <span>{sendStatus || activeMeta.label}</span>
                <span className="vc-dp2p-method-caret">{menuOpen ? "▲" : "▼"}</span>
            </button>
        </div>,
        document.body
    );
}

function PendingFilesTray({ channelId, anchorRef }: {
    channelId: string;
    anchorRef: React.RefObject<HTMLSpanElement | null>;
}) {
    const state = usePluginState();
    const pending = state.pendingByChannel[channelId] ?? [];
    const [mountNode, setMountNode] = useState<{ el: HTMLElement; textArea: HTMLElement | null; floating: boolean; } | null>(null);
    const hostRef = useRef<HTMLDivElement | null>(null);

    useLayoutEffect(() => {
        if (!pending.length) {
            if (hostRef.current?.parentElement) {
                hostRef.current.parentElement.removeChild(hostRef.current);
            }
            setMountNode(null);
            return;
        }

        const host = hostRef.current ?? document.createElement("div");
        host.className = "vc-dp2p-tray-host";
        hostRef.current = host;

        const textArea = anchorRef.current?.closest('[class*="channelTextArea"]') as HTMLElement | null;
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
    }, [pending.length, channelId]);

    useEffect(() => {
        return () => {
            if (hostRef.current?.parentElement) {
                hostRef.current.parentElement.removeChild(hostRef.current);
            }
        };
    }, []);

    if (!pending.length || !mountNode) return null;

    return (
        <>
            <FloatingMethodSelector
                textAreaEl={mountNode.textArea}
                pending={pending}
                cloudflaredInstalled={state.tunnel.cloudflaredInstalled}
            />
            {ReactDOM.createPortal(
                <div className={mountNode.floating ? "vc-dp2p-tray vc-dp2p-tray-floating" : "vc-dp2p-tray"}>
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
                </div>,
                mountNode.el
            )}
        </>
    );
}

function openChatBarMenu(e: React.MouseEvent, channelId: string) {
    const pendingCount = controller.getPendingFiles(channelId).length;

    ContextMenuApi.openContextMenu(e, () => (
        <Menu.Menu navId="vc-dp2p-chatbar-menu" onClose={ContextMenuApi.closeContextMenu}>
            <Menu.MenuItem
                id="vc-dp2p-add-file"
                label="Añadir archivo(s) a la cola"
                action={() => void pickAndQueueFiles(channelId)}
            />
            {pendingCount > 0 && (
                <>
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
                </>
            )}
            <Menu.MenuSeparator />
            <Menu.MenuItem
                id="vc-dp2p-manage"
                label="Gestionar envíos activos y Túnel"
                action={openActiveSharesModal}
            />
        </Menu.Menu>
    ));
}

const ChatBarDropdownButton: ChatBarButtonFactory = ({ channel, isAnyChat }) => {
    const state = usePluginState();
    const anchorRef = useRef<HTMLSpanElement | null>(null);

    if (!isAnyChat) return null;
    if (channel.guild_id && !PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel)) return null;

    const pendingCount = state.pendingByChannel[channel.id]?.length ?? 0;

    return (
        <>
            <span ref={anchorRef} style={{ display: "none" }} />
            <PendingFilesTray channelId={channel.id} anchorRef={anchorRef} />
            {pendingCount > 0 && (
                <ChatBarButton
                    tooltip={`Enviar ${pendingCount} archivo(s) con DiscordP2P (o pulsa Enter)`}
                    onClick={() => triggerSend(channel.id, anchorRef)}
                >
                    <SendPlaneIcon height={18} width={18} />
                </ChatBarButton>
            )}
            <ChatBarButton
                tooltip="DiscordP2P: Abrir gestor de envíos • Clic derecho: Más opciones"
                onClick={openActiveSharesModal}
                onContextMenu={e => {
                    e.preventDefault();
                    openChatBarMenu(e, channel.id);
                }}
            >
                <DiscordP2PIcon height={20} width={20} />
            </ChatBarButton>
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
        />
    );
};

let updateCheckTimer: number | null = null;
let lastNotifiedVersion: string | null = null;

async function checkUpdatesAndNotify() {
    try {
        const res = await Native.checkForUpdates();
        if (!res?.hasUpdate || !res.latestVersion || res.latestVersion === lastNotifiedVersion) return;
        lastNotifiedVersion = res.latestVersion;

        showNotice({
            message: `¡Nueva actualización de DiscordP2P disponible (v${res.latestVersion})!`,
            buttonText: "Actualizar ahora",
            callback({ dismiss }) {
                dismiss();
                showToast({ text: `Descargando DiscordP2P v${res.latestVersion}...` });
                void Native.runUpdater(res.installerUrl, res.releaseUrl).then(r => {
                    showToast({
                        text: r.launched
                            ? "Instalador abierto. Pulsa Instalar para actualizar."
                            : "Se abrió la página de descarga en tu navegador.",
                        variant: "success"
                    });
                }).catch((err: any) => {
                    showToast({ text: err?.message || "No se pudo abrir el actualizador", variant: "critical" });
                });
            }
        });
    } catch {
        // silent background update check failure
    }
}

export default definePlugin({
    name: "DiscordP2P",
    description: "Deja archivos grandes en cola en el chat con selector desplegable integrado, reproductor web multiplataforma y Cloudflare Tunnel automático.",
    tags: ["Utility", "Privacy", "Chat"],
    authors: [{ name: "DiscordP2P", id: 0n }],
    settings,
    settingsAboutComponent: SettingsPanel,

    start() {
        void controller.init().catch(err => {
            showToast({ text: `DiscordP2P: ${err?.message || err}`, variant: "critical" });
        });
        startBrowserRpcSync();
        document.addEventListener("drop", onDropCapture, { capture: true });
        document.addEventListener("paste", onPasteCapture, { capture: true });
        document.addEventListener("change", onFileInputChangeCapture, { capture: true });
        document.addEventListener("keydown", onKeyDownCapture, { capture: true });

        updateCheckTimer = window.setTimeout(() => {
            void checkUpdatesAndNotify();
            updateCheckTimer = window.setInterval(() => void checkUpdatesAndNotify(), 6 * 60 * 60 * 1000);
        }, 4000);
    },

    stop() {
        if (updateCheckTimer !== null) {
            clearTimeout(updateCheckTimer);
            clearInterval(updateCheckTimer);
            updateCheckTimer = null;
        }
        stopBrowserRpcSync();
        document.removeEventListener("drop", onDropCapture, { capture: true });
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

        sendInFlight = true;
        try {
            const records = await sharePendingWithSelectedMethod(channelId);
            if (!records) {
                return { cancel: true };
            }

            const linksText = records.map(formatShareMessage).join("\n");
            messageObj.content = messageObj.content?.trim()
                ? `${messageObj.content.trim()}\n${linksText}`
                : linksText;

            controller.clearPendingFiles(channelId);
        } finally {
            sendInFlight = false;
        }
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
        "DiscordP2P: Envíos activos y Túnel": openActiveSharesModal
    }
});
