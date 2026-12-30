import { Button } from "@components/Button";
import { Card } from "@components/Card";
import { Paragraph } from "@components/Paragraph";
import { copyWithToast, getCurrentChannel } from "@utils/discord";
import { RenderModalProps } from "@vencord/discord-types";
import {
    ContextMenuApi,
    Menu,
    Modal,
    openModal,
    ReactDOM,
    showToast,
    useEffect,
    useLayoutEffect,
    useRef,
    useState
} from "@webpack/common";

import { controller, formatBytes, usePluginState } from "../controller";
import { PROVIDER_META } from "../settings";
import type { FirewallStatus, ShareProviderId, ShareRecord } from "../types";

const MAX_DL_CYCLE: Array<number | null> = [null, 1, 3, 5, 10];
const TTL_CYCLE: Array<number | null> = [null, 15, 60, 360, 1440];

function fmtRemaining(expiresAt?: number): string | null {
    if (!expiresAt) return null;
    const ms = expiresAt - Date.now();
    if (ms <= 0) return "Expirado";
    const mins = Math.ceil(ms / 60_000);
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    const remM = mins % 60;
    return remM > 0 ? `${hrs}h ${remM}m` : `${hrs}h`;
}

function nextCycleValue(list: Array<number | null>, cur?: number | null): number | null {
    if (!cur) return list[1];
    for (let i = 1; i < list.length; i++) {
        const v = list[i]!;
        if (cur <= v) return list[(i + 1) % list.length];
    }
    return list[0];
}

function fmtTtlChip(ttlMin?: number | null): string {
    if (!ttlMin) return "Sin caducidad";
    if (ttlMin < 60) return `${ttlMin}m`;
    return `${Math.round(ttlMin / 60)}h`;
}

function FirewallBanner({ compact }: { compact?: boolean; }) {
    const [status, setStatus] = useState<FirewallStatus | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let alive = true;
        void controller.checkFirewallStatus().then(res => {
            if (alive) setStatus(res);
        });
        return () => { alive = false; };
    }, []);

    if (!status || !status.supported || status.allowed) return null;

    async function handleAllow() {
        setBusy(true);
        try {
            const next = await controller.allowInFirewall();
            setStatus(next);
            if (next.allowed) {
                showToast({ text: "Firewall de Windows configurado para P2P directo", variant: "success" });
            } else {
                showToast({ text: "No se concedió el permiso en el Firewall (UAC cancelado)", variant: "critical" });
            }
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className={`vc-dp2p-fw-banner${compact ? " compact" : ""}`}>
            <span className="vc-dp2p-fw-text">
                El Firewall de Windows puede bloquear conexiones P2P directas.
            </span>
            <button
                type="button"
                className="vc-dp2p-fw-btn"
                disabled={busy}
                onClick={() => void handleAllow()}
            >
                {busy ? "Esperando UAC…" : "Permitir P2P"}
            </button>
        </div>
    );
}

export function openActiveSharesModal() {
    openModal(modalProps => <ActiveSharesModal modalProps={modalProps} />);
}

const PROVIDER_ORDER: ShareProviderId[] = ["webrtc", "pomf2", "gofile", "vikingfile"];

const SECTION_TITLES: Record<ShareProviderId, string> = {
    cloudflare: "Túnel Cloudflare",
    webrtc: "P2P Directo (Iroh + WebRTC)",
    pomf2: "Pomf2 (Directo)",
    gofile: "Gofile",
    vikingfile: "VikingFile",
    litterbox: "Litterbox"
};

function formatCompactFilename(filename: string): string {
    const trimmed = (filename || "").trim();
    if (!trimmed) return "archivo";
    const dotIdx = trimmed.lastIndexOf(".");
    if (dotIdx > 0 && dotIdx < trimmed.length - 1) {
        const ext = trimmed.slice(dotIdx + 1);
        const base = trimmed.slice(0, dotIdx);
        if (ext.length <= 6) {
            if (base.length <= 6) return trimmed;
            return `${base.slice(0, 6)}...${ext}`;
        }
    }
    if (trimmed.length <= 9) return trimmed;
    return `${trimmed.slice(0, 6)}...`;
}

function UsersCountIcon() {
    return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
            <circle cx="9" cy="7" r="4" />
            <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
            <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
    );
}

interface PopoverFlatItem {
    key: string;
    provider: ShareProviderId;
    filename: string;
    url?: string;
    nameState: "idle" | "uploading" | "active";
    barMode: "solid" | "wave" | "progress" | "empty";
    progressPct?: number;
    indeterminate?: boolean;
    speedBps?: number;
    connectedCount?: number;
    deleteTitle: string;
    onDelete: () => Promise<void>;
}

export function ActiveSharesPopover({
    anchorEl,
    channelId,
    onSendPending,
    onClose
}: {
    anchorEl: HTMLElement | null;
    channelId?: string;
    onSendPending?: () => void;
    onClose: () => void;
}) {
    const state = usePluginState();
    const popRef = useRef<HTMLDivElement | null>(null);
    const [coords, setCoords] = useState<{ right: number; bottom: number; } | null>(null);
    const [busyKey, setBusyKey] = useState<string | null>(null);

    useEffect(() => {
        void controller.refreshDownloads();
    }, []);

    useLayoutEffect(() => {
        if (!anchorEl) {
            setCoords({ right: 18, bottom: 72 });
            return;
        }
        const update = () => {
            const rect = anchorEl.getBoundingClientRect();
            setCoords({
                right: Math.max(8, Math.round(window.innerWidth - rect.right)),
                bottom: Math.max(56, Math.round(window.innerHeight - rect.top + 10))
            });
        };
        update();
        window.addEventListener("resize", update);
        return () => window.removeEventListener("resize", update);
    }, [anchorEl]);

    useEffect(() => {
        const onMouseDown = (e: MouseEvent) => {
            const target = e.target as Node | null;
            if (!target) return;
            if (popRef.current?.contains(target)) return;
            if (anchorEl?.contains(target)) return;
            onClose();
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
        };
        document.addEventListener("mousedown", onMouseDown, { capture: true });
        document.addEventListener("keydown", onKeyDown, { capture: true });
        return () => {
            document.removeEventListener("mousedown", onMouseDown, { capture: true });
            document.removeEventListener("keydown", onKeyDown, { capture: true });
        };
    }, [anchorEl, onClose]);

    if (!coords) return null;

    const grouped = new Map<ShareProviderId, PopoverFlatItem[]>();
    for (const p of PROVIDER_ORDER) grouped.set(p, []);

    for (const up of state.activeUploads) {
        if (up.stage === "done" || up.stage === "error") continue;
        const list = grouped.get(up.provider);
        if (!list) continue;
        const pct = up.total > 0 ? Math.min(100, Math.max(0, Math.round((up.loaded / up.total) * 100))) : 0;
        list.push({
            key: `up-${up.taskId}`,
            provider: up.provider,
            filename: up.filename,
            nameState: "uploading",
            barMode: "progress",
            progressPct: pct,
            indeterminate: up.stage === "preparing" || up.stage === "finalizing",
            speedBps: up.speedBps,
            deleteTitle: "Cancelar subida",
            onDelete: async () => {
                await controller.cancelUpload(up.taskId);
            }
        });
    }

    for (const share of state.shares) {
        if (share.status === "revoked" || share.url === "pending://bridge") continue;
        const list = grouped.get(share.provider);
        if (!list) continue;
        const isCloud = share.provider === "gofile" || share.provider === "litterbox" || share.provider === "vikingfile" || share.provider === "pomf2";
        const isCloudflare = share.provider === "cloudflare";
        const isActivelyShared = isCloud
            ? share.status === "active"
            : share.status === "active" && (!isCloudflare || state.tunnel.running);
        const speed = state.speedByShareId[share.id] || 0;
        const connectedCount = !isCloud
            ? Math.max(share.activeDownloaders || 0, share.viewersCount || 0)
            : undefined;
        const hasLiveFlow = !isCloud && isActivelyShared && ((connectedCount ?? 0) > 0 || speed > 0);

        let nameState: PopoverFlatItem["nameState"] = "idle";
        if (share.status === "uploading") nameState = "uploading";
        else if (isActivelyShared) nameState = "active";

        let barMode: PopoverFlatItem["barMode"] = "empty";
        if (isCloud) {
            if (share.status === "active") barMode = "solid";
            else if (share.status === "uploading") barMode = "progress";
        } else if (hasLiveFlow) {
            barMode = "wave";
        } else if (isActivelyShared) {
            barMode = "solid";
        }

        list.push({
            key: `sh-${share.id}`,
            provider: share.provider,
            filename: share.filename,
            url: share.url,
            nameState,
            barMode,
            indeterminate: share.status === "uploading",
            speedBps: speed,
            connectedCount,
            deleteTitle: isCloud
                ? (share.provider === "gofile" ? "Borrar de Gofile y quitar de la lista" : "Quitar de la lista (el enlace en chat se conserva)")
                : "Cortar flujo y borrar mensaje del chat",
            onDelete: async () => {
                await controller.setShareStatus(share.id, "revoked");
            }
        });
    }

    const sections = PROVIDER_ORDER
        .map(provider => ({ provider, items: grouped.get(provider) ?? [] }))
        .filter(sec => sec.items.length > 0);

    const pendingCount = channelId ? (state.pendingByChannel[channelId]?.length ?? 0) : 0;
    const activeDownloads = state.downloads.filter(d => d.stage === "downloading" || d.stage === "probing" || d.stage === "paused");
    const isEmpty = sections.length === 0 && activeDownloads.length === 0;

    return ReactDOM.createPortal(
        <div
            ref={popRef}
            className={`vc-dp2p-quick-pop${isEmpty ? " is-menu" : ""}`}
            style={{ right: `${coords.right}px`, bottom: `${coords.bottom}px` }}
        >
            <FirewallBanner compact />
            {isEmpty ? (
                <div className="vc-dp2p-quick-menu">
                    {channelId && (
                        <>
                            <button
                                type="button"
                                className="vc-dp2p-quick-menu-item"
                                onClick={async () => {
                                    onClose();
                                    const picked = await controller.pickFiles();
                                    if (picked.length) controller.addPendingFiles(channelId, picked);
                                }}
                            >
                                Añadir archivo(s) a la cola
                            </button>
                            <button
                                type="button"
                                className="vc-dp2p-quick-menu-item"
                                onClick={async () => {
                                    onClose();
                                    const zipEntry = await controller.pickFilesAsZip();
                                    if (zipEntry) controller.addPendingFiles(channelId, [zipEntry]);
                                }}
                            >
                                Añadir archivos como .zip
                            </button>
                            <button
                                type="button"
                                className="vc-dp2p-quick-menu-item"
                                onClick={async () => {
                                    onClose();
                                    const folder = await controller.pickFolder();
                                    if (folder) controller.addPendingFiles(channelId, [folder]);
                                }}
                            >
                                Añadir carpeta como .zip
                            </button>
                            {pendingCount > 0 && (
                                <>
                                    <div className="vc-dp2p-quick-menu-sep" />
                                    <button
                                        type="button"
                                        className="vc-dp2p-quick-menu-item"
                                        onClick={() => {
                                            onClose();
                                            onSendPending?.();
                                        }}
                                    >
                                        Enviar ahora ({pendingCount})
                                    </button>
                                    <button
                                        type="button"
                                        className="vc-dp2p-quick-menu-item danger"
                                        onClick={() => {
                                            controller.clearPendingFiles(channelId);
                                            onClose();
                                        }}
                                    >
                                        Vaciar cola
                                    </button>
                                </>
                            )}
                            <div className="vc-dp2p-quick-menu-sep" />
                        </>
                    )}
                    <button
                        type="button"
                        className="vc-dp2p-quick-menu-item"
                        onClick={() => {
                            onClose();
                            openActiveSharesModal();
                        }}
                    >
                        Abrir panel completo
                    </button>
                </div>
            ) : (
                <div className="vc-dp2p-quick-list">
                    {sections.map(sec => {
                        const isLiveSection = sec.provider === "cloudflare" || sec.provider === "webrtc";
                        const sectionPeers = isLiveSection
                            ? sec.items.reduce((acc, it) => acc + (it.connectedCount || 0), 0)
                            : null;
                        return (
                        <div key={sec.provider} className="vc-dp2p-quick-section">
                            <div className="vc-dp2p-quick-sec-head">
                                <span className="vc-dp2p-quick-sec-dot" />
                                <span className="vc-dp2p-quick-sec-title">{SECTION_TITLES[sec.provider]}</span>
                                {sectionPeers !== null && (
                                    <span
                                        className={`vc-dp2p-sec-peers${sectionPeers > 0 ? " has-peers" : ""}`}
                                        title={`Personas conectadas en ${SECTION_TITLES[sec.provider]}: ${sectionPeers}`}
                                    >
                                        <UsersCountIcon />
                                        <span>{sectionPeers}</span>
                                    </span>
                                )}
                                <span className="vc-dp2p-quick-sec-line" />
                            </div>
                            {sec.items.map(item => (
                                <div key={item.key} className="vc-dp2p-flat-row">
                                    <span
                                        className={`vc-dp2p-flat-name is-${item.nameState}${item.url ? " clickable" : ""}`}
                                        title={item.url ? `${item.filename} (clic para copiar enlace)` : item.filename}
                                        onClick={() => {
                                            if (item.url) void copyWithToast(item.url, "Enlace copiado");
                                        }}
                                    >
                                        {formatCompactFilename(item.filename)}
                                    </span>

                                    <div
                                        className="vc-dp2p-flat-bar-wrap"
                                        title={
                                            item.barMode === "wave" && item.speedBps
                                                ? `Enviando (${formatBytes(item.speedBps)}/s)`
                                                : item.barMode === "progress" && typeof item.progressPct === "number"
                                                    ? `Subiendo: ${item.progressPct}%`
                                                    : undefined
                                        }
                                    >
                                        {item.barMode === "wave" ? (
                                            <div className="vc-dp2p-flat-wave" aria-label="Flujo de datos activo">
                                                <svg
                                                    className="vc-dp2p-flat-wave-svg"
                                                    viewBox="0 0 160 14"
                                                    preserveAspectRatio="none"
                                                >
                                                    <path
                                                        className="vc-dp2p-flat-wave-path"
                                                        d="M0 7 Q 5 1, 10 7 T 20 7 T 30 7 T 40 7 T 50 7 T 60 7 T 70 7 T 80 7 T 90 7 T 100 7 T 110 7 T 120 7 T 130 7 T 140 7 T 150 7 T 160 7"
                                                    />
                                                </svg>
                                            </div>
                                        ) : (
                                            <div className="vc-dp2p-flat-bar-track">
                                                {item.barMode === "solid" && (
                                                    <div className="vc-dp2p-flat-bar-fill full" />
                                                )}
                                                {item.barMode === "progress" && (
                                                    <div
                                                        className={`vc-dp2p-flat-bar-fill${item.indeterminate ? " indeterminate" : ""}`}
                                                        style={item.indeterminate ? undefined : { width: `${item.progressPct ?? 0}%` }}
                                                    />
                                                )}
                                            </div>
                                        )}
                                    </div>

                                    {typeof item.connectedCount === "number" && (
                                        <span
                                            className={`vc-dp2p-flat-peers${item.connectedCount > 0 ? " has-peers" : ""}`}
                                            title={`Personas conectadas a este archivo: ${item.connectedCount}`}
                                        >
                                            <UsersCountIcon />
                                            <span>{item.connectedCount}</span>
                                        </span>
                                    )}

                                    <button
                                        type="button"
                                        className="vc-dp2p-flat-del"
                                        disabled={busyKey === item.key}
                                        title={item.deleteTitle}
                                        aria-label={item.deleteTitle}
                                        onClick={async () => {
                                            setBusyKey(item.key);
                                            try {
                                                await item.onDelete();
                                            } finally {
                                                setBusyKey(null);
                                            }
                                        }}
                                    >
                                        ×
                                    </button>
                                </div>
                            ))}
                        </div>
                        );
                    })}
                </div>
            )}
            {activeDownloads.length > 0 && (
                <div className="vc-dp2p-flat-section" style={{ marginTop: sections.length > 0 ? 10 : 0 }}>
                    <div className="vc-dp2p-flat-header">
                        <span className="vc-dp2p-flat-dot" />
                        <span className="vc-dp2p-flat-title">Descargas</span>
                        <span className="vc-dp2p-flat-line" />
                    </div>
                    {activeDownloads.map(dl => {
                        const pct = dl.total > 0 ? Math.min(100, Math.round((dl.loaded / dl.total) * 100)) : 0;
                        return (
                            <div key={dl.taskId} className="vc-dp2p-flat-row">
                                <span
                                    className={`vc-dp2p-flat-name ${dl.stage === "paused" ? "idle" : "uploading"}`}
                                    title={`${dl.filename} • ${dl.threads} hilos`}
                                >
                                    {formatCompactFilename(dl.filename)}
                                </span>
                                <div className="vc-dp2p-flat-bar-wrap" title={`${pct}% • ${dl.speedBps > 0 ? `${formatBytes(dl.speedBps)}/s` : dl.stage}`}>
                                    <div className="vc-dp2p-flat-bar-track">
                                        <div
                                            className={`vc-dp2p-flat-bar-fill${dl.stage === "probing" ? " indeterminate" : ""}`}
                                            style={dl.stage === "probing" ? undefined : { width: `${pct}%` }}
                                        />
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    className="vc-dp2p-flat-del"
                                    title="Cancelar descarga"
                                    aria-label="Cancelar descarga"
                                    onClick={() => void controller.cancelDownload(dl.taskId)}
                                >
                                    ×
                                </button>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>,
        document.body
    );
}

function ActiveSharesModal({ modalProps }: { modalProps: RenderModalProps; }) {
    const state = usePluginState();
    const [busyId, setBusyId] = useState<string | null>(null);
    const [tunnelBusy, setTunnelBusy] = useState(false);
    const [dlUrlInput, setDlUrlInput] = useState("");
    const [dlStarting, setDlStarting] = useState(false);

    useEffect(() => {
        void controller.refreshDownloads();
    }, []);

    async function handleQuickDownload(e: React.FormEvent) {
        e.preventDefault();
        const url = dlUrlInput.trim();
        if (!url || dlStarting) return;
        setDlStarting(true);
        try {
            if (/^https?:\/\/(?:[a-z0-9-]+\.)?gofile\.io\//i.test(url)) {
                await controller.openGofileDownload(url);
            } else if (/^https?:\/\/(?:[a-z0-9-]+\.)?(?:vikingfile\.com|vik1ngf1le\.online)\//i.test(url)) {
                await controller.openVikingFileDownload(url);
            } else {
                await controller.startDownload({ url, threads: 6 });
            }
            setDlUrlInput("");
        } catch (err: any) {
            showToast({ text: err?.message || "No se pudo iniciar la descarga", variant: "critical" });
        } finally {
            setDlStarting(false);
        }
    }

    async function handleStartTunnel() {
        setTunnelBusy(true);
        try {
            await controller.ensureTunnelStarted();
            showToast({ text: "Túnel Cloudflare activo", variant: "success" });
        } catch (err: any) {
            showToast({ text: err?.message || "No se pudo iniciar el túnel", variant: "critical" });
        } finally {
            setTunnelBusy(false);
        }
    }

    async function handleRegenerateTunnel() {
        setTunnelBusy(true);
        try {
            await controller.regenerateTunnel();
            showToast({ text: "Nuevo túnel generado con URL nueva", variant: "success" });
        } catch (err: any) {
            showToast({ text: err?.message || "Error regenerando túnel", variant: "critical" });
        } finally {
            setTunnelBusy(false);
        }
    }

    async function handleStopTunnel() {
        setTunnelBusy(true);
        try {
            await controller.stopTunnel();
            showToast({ text: "Túnel detenido", variant: "success" });
        } finally {
            setTunnelBusy(false);
        }
    }

    async function handleInstallCf() {
        setTunnelBusy(true);
        try {
            await controller.installCloudflared();
            showToast({ text: "cloudflared instalado", variant: "success" });
        } catch (err: any) {
            showToast({ text: err?.message || "Error instalando cloudflared", variant: "critical" });
        } finally {
            setTunnelBusy(false);
        }
    }

    function openSwitchMenu(e: React.MouseEvent, share: ShareRecord) {
        e.preventDefault();
        e.stopPropagation();
        const channelId = getCurrentChannel()?.id;
        const providers: ShareProviderId[] = ["cloudflare", "webrtc", "pomf2", "gofile", "vikingfile"];

        ContextMenuApi.openContextMenu(e, () => (
            <Menu.Menu
                navId="vc-dp2p-switch-provider"
                aria-label="Cambiar método de envío"
                onClose={ContextMenuApi.closeContextMenu}
            >
                <Menu.MenuGroup>
                    {providers.map(p => (
                        <Menu.MenuItem
                            key={p}
                            id={`vc-dp2p-switch-${p}`}
                            label={PROVIDER_META[p].label}
                            action={async () => {
                                setBusyId(share.id);
                                try {
                                    await controller.switchShareProvider(share.id, p, channelId);
                                } catch (err: any) {
                                    showToast({ text: err?.message || "Error cambiando de método", variant: "critical" });
                                } finally {
                                    setBusyId(null);
                                }
                            }}
                        />
                    ))}
                </Menu.MenuGroup>
            </Menu.Menu>
        ));
    }

    return (
        <Modal
            {...modalProps}
            title="DiscordP2P — Envíos activos y Túnel"
            actions={[
                {
                    text: "Añadir archivos (.zip)",
                    variant: "secondary",
                    onClick: async () => {
                        const ch = getCurrentChannel();
                        if (!ch) {
                            showToast({ text: "Abre un canal de texto primero", variant: "critical" });
                            return;
                        }
                        const zipEntry = await controller.pickFilesAsZip();
                        if (zipEntry) {
                            controller.addPendingFiles(ch.id, [zipEntry]);
                            modalProps.onClose();
                        }
                    }
                },
                {
                    text: "Añadir carpeta (.zip)",
                    variant: "secondary",
                    onClick: async () => {
                        const ch = getCurrentChannel();
                        if (!ch) {
                            showToast({ text: "Abre un canal de texto primero", variant: "critical" });
                            return;
                        }
                        const folder = await controller.pickFolder();
                        if (folder) {
                            controller.addPendingFiles(ch.id, [folder]);
                            modalProps.onClose();
                        }
                    }
                },
                {
                    text: "Añadir archivo al chat",
                    variant: "primary",
                    onClick: async () => {
                        const ch = getCurrentChannel();
                        if (!ch) {
                            showToast({ text: "Abre un canal de texto primero", variant: "critical" });
                            return;
                        }
                        const picked = await controller.pickFiles();
                        if (picked.length) {
                            controller.addPendingFiles(ch.id, picked);
                            modalProps.onClose();
                        }
                    }
                },
                {
                    text: "Cerrar",
                    variant: "secondary",
                    onClick: modalProps.onClose
                }
            ]}
        >
            <div className="vc-dp2p-modal">
                <FirewallBanner />
                <div className="vc-dp2p-status-bar">
                    <div className="vc-dp2p-file-info">
                        <div className="vc-dp2p-row-actions">
                            <strong>Túnel Cloudflare</strong>
                            <span className={`vc-dp2p-pill ${state.tunnel.running ? "vc-dp2p-pill-ok" : "vc-dp2p-pill-warn"}`}>
                                {state.tunnel.running ? `Activo (${state.tunnel.mode})` : "Detenido"}
                            </span>
                        </div>
                        <span className="vc-dp2p-file-meta">
                            {state.tunnel.publicUrl || state.tunnel.lastError || "Listo para iniciar al enviar un archivo."}
                        </span>
                    </div>
                    <div className="vc-dp2p-row-actions">
                        {!state.tunnel.cloudflaredInstalled ? (
                            <Button size="xs" variant="primary" onClick={handleInstallCf} disabled={tunnelBusy}>
                                Instalar cloudflared
                            </Button>
                        ) : (
                            <>
                                {!state.tunnel.running ? (
                                    <Button size="xs" variant="primary" onClick={handleStartTunnel} disabled={tunnelBusy}>
                                        Iniciar
                                    </Button>
                                ) : (
                                    <>
                                        <Button size="xs" variant="secondary" onClick={handleRegenerateTunnel} disabled={tunnelBusy}>
                                            Regenerar URL
                                        </Button>
                                        <Button size="xs" variant="dangerSecondary" onClick={handleStopTunnel} disabled={tunnelBusy}>
                                            Detener
                                        </Button>
                                    </>
                                )}
                            </>
                        )}
                    </div>
                </div>

                {state.shares.filter(s => s.status !== "revoked").length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 10, maxHeight: 380, overflowY: "auto" }}>
                        {state.shares.filter(s => s.status !== "revoked").map(share => {
                            const isLocal = share.provider === "cloudflare" || share.provider === "webrtc";
                            const spd = state.speedByShareId[share.id] || 0;
                            const rem = fmtRemaining(share.expiresAt);
                            return (
                                <div className="vc-dp2p-file-row" style={{ flexDirection: "column", alignItems: "stretch" }} key={share.id}>
                                    <div className="vc-dp2p-row-actions" style={{ justifyContent: "space-between" }}>
                                        <div className="vc-dp2p-file-info">
                                            <span className="vc-dp2p-file-name" title={share.filename}>
                                                {share.filename}
                                                {share.fileCount ? ` (${share.fileCount} archivos)` : ""}
                                            </span>
                                            <span className="vc-dp2p-file-meta">
                                                {formatBytes(share.size)} • {PROVIDER_META[share.provider]?.name}
                                                {isLocal && ` • ${share.downloadsCount}${share.maxDownloads ? `/${share.maxDownloads}` : ""} descargas • ${formatBytes(share.bytesServed)} servidos • ${share.activeDownloaders} activas`}
                                                {spd > 0 ? ` • ${formatBytes(spd)}/s` : ""}
                                            </span>
                                        </div>
                                        <div className="vc-dp2p-row-actions">
                                            {share.hasPin && <span className="vc-dp2p-pill">PIN</span>}
                                            {rem && <span className="vc-dp2p-pill">{rem}</span>}
                                            <span className={`vc-dp2p-pill ${share.status === "active" ? "vc-dp2p-pill-ok" : "vc-dp2p-pill-warn"}`}>
                                                {share.status === "active" ? "Activo" : share.status === "paused" ? "Pausado" : share.status}
                                            </span>
                                        </div>
                                    </div>

                                    <div className="vc-dp2p-share-actions">
                                        <Button
                                            size="xs"
                                            variant="primary"
                                            onClick={() => copyWithToast(share.url, "Enlace copiado")}
                                        >
                                            Copiar enlace
                                        </Button>

                                        {isLocal && (
                                            <>
                                                <Button
                                                    size="xs"
                                                    variant="secondary"
                                                    disabled={busyId === share.id}
                                                    onClick={async () => {
                                                        setBusyId(share.id);
                                                        try {
                                                            const updated = await controller.regenerateShareLink(share.id);
                                                            if (updated) await copyWithToast(updated.url, "Nuevo enlace generado y copiado");
                                                        } finally {
                                                            setBusyId(null);
                                                        }
                                                    }}
                                                >
                                                    Nuevo token
                                                </Button>

                                                <Button
                                                    size="xs"
                                                    variant="secondary"
                                                    disabled={busyId === share.id}
                                                    onClick={e => openSwitchMenu(e, share)}
                                                >
                                                    Cambiar método
                                                </Button>

                                                <Button
                                                    size="xs"
                                                    variant="secondary"
                                                    disabled={busyId === share.id}
                                                    onClick={() => controller.setShareStatus(share.id, share.status === "paused" ? "active" : "paused")}
                                                >
                                                    {share.status === "paused" ? "Reanudar" : "Pausar"}
                                                </Button>

                                                <Button
                                                    size="xs"
                                                    variant="secondary"
                                                    disabled={busyId === share.id}
                                                    onClick={async () => {
                                                        setBusyId(share.id);
                                                        try {
                                                            const nextMax = nextCycleValue(MAX_DL_CYCLE, share.maxDownloads);
                                                            await controller.updateSharePolicy(share.id, { maxDownloads: nextMax });
                                                        } finally {
                                                            setBusyId(null);
                                                        }
                                                    }}
                                                >
                                                    {share.maxDownloads ? `Límite: ${share.maxDownloads}x` : "Límite: ∞"}
                                                </Button>

                                                <Button
                                                    size="xs"
                                                    variant="secondary"
                                                    disabled={busyId === share.id}
                                                    onClick={async () => {
                                                        setBusyId(share.id);
                                                        try {
                                                            const curMins = share.expiresAt ? Math.max(1, Math.round((share.expiresAt - Date.now()) / 60_000)) : null;
                                                            const nextTtl = nextCycleValue(TTL_CYCLE, curMins);
                                                            await controller.updateSharePolicy(share.id, {
                                                                expiresAt: nextTtl ? Date.now() + nextTtl * 60_000 : null
                                                            });
                                                        } finally {
                                                            setBusyId(null);
                                                        }
                                                    }}
                                                >
                                                    {fmtTtlChip(share.expiresAt ? Math.max(1, Math.round((share.expiresAt - Date.now()) / 60_000)) : null)}
                                                </Button>
                                            </>
                                        )}

                                        <Button
                                            size="xs"
                                            variant="dangerSecondary"
                                            disabled={busyId === share.id}
                                            onClick={() => controller.setShareStatus(share.id, "revoked")}
                                        >
                                            Revocar
                                        </Button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}

                <div className="vc-dp2p-dl-box">
                    <div className="vc-dp2p-section-label">Descarga directa multi-hilo (Pomf2 / Cloudflare / Gofile / VikingFile)</div>
                    <form className="vc-dp2p-dl-form" onSubmit={e => void handleQuickDownload(e)}>
                        <input
                            type="url"
                            className="vc-dp2p-dl-input"
                            placeholder="Pega un enlace de Pomf2, Cloudflare, Gofile o VikingFile..."
                            value={dlUrlInput}
                            onChange={e => setDlUrlInput(e.target.value)}
                        />
                        <Button size="xs" variant="primary" type="submit" disabled={dlStarting || !dlUrlInput.trim()}>
                            {dlStarting ? "Iniciando..." : "Descargar"}
                        </Button>
                    </form>
                    {state.downloads.length > 0 && (
                        <div className="vc-dp2p-dl-list">
                            {state.downloads.map(dl => {
                                const pct = dl.total > 0 ? Math.min(100, Math.round((dl.loaded / dl.total) * 100)) : 0;
                                const isActive = dl.stage === "downloading" || dl.stage === "probing";
                                const isPaused = dl.stage === "paused";
                                const isDone = dl.stage === "done";
                                return (
                                    <div key={dl.taskId} className="vc-dp2p-dl-item">
                                        <div className="vc-dp2p-dl-head">
                                            <span className="vc-dp2p-file-name" title={dl.filename}>{dl.filename}</span>
                                            <span className="vc-dp2p-pill">
                                                {dl.threads} {dl.threads === 1 ? "hilo" : "hilos"}
                                            </span>
                                        </div>
                                        <div className="vc-dp2p-dl-bar">
                                            <div
                                                className={`vc-dp2p-dl-fill${isDone ? " done" : dl.stage === "error" ? " err" : ""}`}
                                                style={{ width: `${isDone ? 100 : pct}%` }}
                                            />
                                        </div>
                                        <div className="vc-dp2p-dl-foot">
                                            <span className="vc-dp2p-file-meta">
                                                {isDone
                                                    ? `Completado (${formatBytes(dl.loaded)})`
                                                    : dl.stage === "error"
                                                        ? `Error: ${dl.error || "fallo de red"}`
                                                        : `${pct}% • ${formatBytes(dl.loaded)}${dl.total > 0 ? ` / ${formatBytes(dl.total)}` : ""}${dl.speedBps > 0 ? ` • ${formatBytes(dl.speedBps)}/s` : ""}${isPaused ? " • Pausado" : ""}`}
                                            </span>
                                            <div className="vc-dp2p-row-actions">
                                                {isActive && (
                                                    <Button size="xs" variant="secondary" onClick={() => void controller.pauseDownload(dl.taskId)}>
                                                        Pausar
                                                    </Button>
                                                )}
                                                {(isPaused || dl.stage === "error") && (
                                                    <Button size="xs" variant="primary" onClick={() => void controller.resumeDownload(dl.taskId)}>
                                                        Reanudar
                                                    </Button>
                                                )}
                                                {isDone && (
                                                    <Button size="xs" variant="secondary" onClick={() => void controller.revealDownloadedFile(dl.savePath)}>
                                                        Mostrar en carpeta
                                                    </Button>
                                                )}
                                                {!isDone && (
                                                    <Button size="xs" variant="dangerSecondary" onClick={() => void controller.cancelDownload(dl.taskId)}>
                                                        Cancelar
                                                    </Button>
                                                )}
                                                {(isDone || dl.stage === "error" || dl.stage === "cancelled") && (
                                                    <Button size="xs" variant="secondary" onClick={() => void controller.dismissDownload(dl.taskId)}>
                                                        Quitar
                                                    </Button>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>
        </Modal>
    );
}
