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
import type { ShareProviderId, ShareRecord } from "../types";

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

export function openActiveSharesModal() {
    openModal(modalProps => <ActiveSharesModal modalProps={modalProps} />);
}

export function ActiveSharesPopover({
    anchorEl,
    channelId,
    onClose
}: {
    anchorEl: HTMLElement | null;
    channelId?: string;
    onClose: () => void;
}) {
    const state = usePluginState();
    const popRef = useRef<HTMLDivElement | null>(null);
    const [coords, setCoords] = useState<{ right: number; bottom: number; } | null>(null);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [tunnelBusy, setTunnelBusy] = useState(false);

    useLayoutEffect(() => {
        if (!anchorEl) {
            setCoords({ right: 18, bottom: 72 });
            return;
        }
        const update = () => {
            const rect = anchorEl.getBoundingClientRect();
            setCoords({
                right: Math.max(12, window.innerWidth - rect.right),
                bottom: Math.max(56, window.innerHeight - rect.top + 8)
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

    const visibleShares = state.shares.filter(s => s.status !== "revoked").slice(0, 8);

    async function toggleTunnel() {
        setTunnelBusy(true);
        try {
            if (!state.tunnel.cloudflaredInstalled) {
                await controller.installCloudflared();
                showToast({ text: "cloudflared instalado", variant: "success" });
            } else if (state.tunnel.running) {
                await controller.regenerateTunnel();
                showToast({ text: "URL del túnel regenerada", variant: "success" });
            } else {
                await controller.ensureTunnelStarted();
                showToast({ text: "Túnel Cloudflare activo", variant: "success" });
            }
        } catch (err: any) {
            showToast({ text: err?.message || "Error con el túnel", variant: "critical" });
        } finally {
            setTunnelBusy(false);
        }
    }

    return ReactDOM.createPortal(
        <div
            ref={popRef}
            className="vc-dp2p-quick-pop"
            style={{ right: `${coords.right}px`, bottom: `${coords.bottom}px` }}
        >
            <div className="vc-dp2p-quick-head">
                <div className="vc-dp2p-quick-title-wrap">
                    <span className={`vc-dp2p-quick-dot ${state.tunnel.running ? "ok" : "off"}`} />
                    <span className="vc-dp2p-quick-title">
                        {state.tunnel.running ? "Túnel activo" : "Túnel detenido"}
                    </span>
                </div>
                <div className="vc-dp2p-quick-head-btns">
                    <button
                        type="button"
                        className="vc-dp2p-quick-mini-btn"
                        disabled={tunnelBusy}
                        onClick={() => void toggleTunnel()}
                    >
                        {!state.tunnel.cloudflaredInstalled
                            ? "Instalar"
                            : state.tunnel.running
                                ? "Nueva URL"
                                : "Iniciar"}
                    </button>
                    <button
                        type="button"
                        className="vc-dp2p-quick-mini-btn primary"
                        onClick={() => {
                            onClose();
                            openActiveSharesModal();
                        }}
                    >
                        Panel completo
                    </button>
                </div>
            </div>

            {channelId && (
                <div className="vc-dp2p-quick-actions-top">
                    <button
                        type="button"
                        className="vc-dp2p-quick-top-btn"
                        onClick={async () => {
                            const picked = await controller.pickFiles();
                            if (picked.length) {
                                controller.addPendingFiles(channelId, picked);
                                onClose();
                            }
                        }}
                    >
                        + Archivo(s)
                    </button>
                    <button
                        type="button"
                        className="vc-dp2p-quick-top-btn"
                        onClick={async () => {
                            const folder = await controller.pickFolder();
                            if (folder) {
                                controller.addPendingFiles(channelId, [folder]);
                                onClose();
                            }
                        }}
                    >
                        + Carpeta (.zip)
                    </button>
                </div>
            )}

            {visibleShares.length > 0 && (
                <div className="vc-dp2p-quick-list">
                    {visibleShares.map(share => {
                        const isLocal = share.provider === "cloudflare" || share.provider === "webrtc";
                        const spd = state.speedByShareId[share.id] || 0;
                        const rem = fmtRemaining(share.expiresAt);
                        return (
                            <div key={share.id} className="vc-dp2p-quick-row">
                                <div className="vc-dp2p-quick-row-main">
                                    <div className="vc-dp2p-quick-row-name" title={share.filename}>
                                        {share.filename}
                                    </div>
                                    <div className="vc-dp2p-quick-badges">
                                        <span>{formatBytes(share.size)}</span>
                                        <span>{PROVIDER_META[share.provider]?.name}</span>
                                        {spd > 0 && (
                                            <span className="vc-dp2p-badge-speed">{formatBytes(spd)}/s</span>
                                        )}
                                        {isLocal && (
                                            <span>
                                                {share.downloadsCount}
                                                {share.maxDownloads ? `/${share.maxDownloads}` : ""} dl
                                            </span>
                                        )}
                                        {share.hasPin && <span className="vc-dp2p-badge-pin">PIN</span>}
                                        {rem && <span className="vc-dp2p-badge-ttl">{rem}</span>}
                                    </div>
                                </div>
                                <div className="vc-dp2p-quick-row-btns">
                                    <button
                                        type="button"
                                        className="vc-dp2p-quick-mini-btn primary"
                                        title="Copiar enlace"
                                        onClick={() => void copyWithToast(share.url, "Enlace copiado")}
                                    >
                                        Copiar
                                    </button>
                                    {isLocal && (
                                        <>
                                            <button
                                                type="button"
                                                className="vc-dp2p-quick-mini-btn"
                                                disabled={busyId === share.id}
                                                title={share.status === "paused" ? "Reanudar" : "Pausar"}
                                                onClick={async () => {
                                                    setBusyId(share.id);
                                                    try {
                                                        await controller.setShareStatus(share.id, share.status === "paused" ? "active" : "paused");
                                                    } finally {
                                                        setBusyId(null);
                                                    }
                                                }}
                                            >
                                                {share.status === "paused" ? "Reanudar" : "Pausar"}
                                            </button>
                                            <button
                                                type="button"
                                                className="vc-dp2p-quick-mini-btn"
                                                disabled={busyId === share.id}
                                                title="Cambiar límite de descargas"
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
                                                {share.maxDownloads ? `${share.maxDownloads}x` : "∞x"}
                                            </button>
                                            <button
                                                type="button"
                                                className="vc-dp2p-quick-mini-btn"
                                                disabled={busyId === share.id}
                                                title="Cambiar caducidad"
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
                                                {rem || "∞h"}
                                            </button>
                                        </>
                                    )}
                                    <button
                                        type="button"
                                        className="vc-dp2p-quick-mini-btn danger"
                                        disabled={busyId === share.id}
                                        title="Revocar"
                                        onClick={async () => {
                                            setBusyId(share.id);
                                            try {
                                                await controller.setShareStatus(share.id, "revoked");
                                            } finally {
                                                setBusyId(null);
                                            }
                                        }}
                                    >
                                        ×
                                    </button>
                                </div>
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
        const providers: ShareProviderId[] = ["cloudflare", "webrtc", "litterbox", "gofile"];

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
            </div>
        </Modal>
    );
}
