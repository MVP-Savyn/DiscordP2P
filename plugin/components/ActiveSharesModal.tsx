import { Button } from "@components/Button";
import { Card } from "@components/Card";
import { Paragraph } from "@components/Paragraph";
import { copyWithToast, getCurrentChannel } from "@utils/discord";
import { RenderModalProps } from "@vencord/discord-types";
import { ContextMenuApi, Menu, Modal, openModal, showToast, useState } from "@webpack/common";

import { controller, formatBytes, usePluginState } from "../controller";
import { PROVIDER_META } from "../settings";
import type { ShareProviderId, ShareRecord } from "../types";

export function openActiveSharesModal() {
    openModal(modalProps => <ActiveSharesModal modalProps={modalProps} />);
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
        const channelId = getCurrentChannel()?.id;
        const providers: ShareProviderId[] = ["cloudflare", "webrtc", "litterbox", "gofile"];

        ContextMenuApi.openContextMenu(e, () => (
            <Menu.Menu navId="vc-dp2p-switch-provider" onClose={ContextMenuApi.closeContextMenu}>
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
            </Menu.Menu>
        ));
    }

    return (
        <Modal
            {...modalProps}
            title="DiscordP2P — Envíos activos y Túnel"
            actions={[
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

                {state.shares.length === 0 ? (
                    <Card variant="info" defaultPadding>
                        <Paragraph>No tienes archivos compartidos todavía. Arrastra un archivo grande a cualquier chat o usa el botón de DiscordP2P.</Paragraph>
                    </Card>
                ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 10, maxHeight: 360, overflowY: "auto" }}>
                        {state.shares.map(share => {
                            const isLocal = share.provider === "cloudflare" || share.provider === "webrtc";
                            return (
                                <div className="vc-dp2p-file-row" style={{ flexDirection: "column", alignItems: "stretch" }} key={share.id}>
                                    <div className="vc-dp2p-row-actions" style={{ justifyContent: "space-between" }}>
                                        <div className="vc-dp2p-file-info">
                                            <span className="vc-dp2p-file-name" title={share.filename}>{share.filename}</span>
                                            <span className="vc-dp2p-file-meta">
                                                {formatBytes(share.size)} • {PROVIDER_META[share.provider]?.name}
                                                {isLocal && ` • ${share.downloadsCount} descargas • ${formatBytes(share.bytesServed)} servidos • ${share.activeDownloaders} activas`}
                                            </span>
                                        </div>
                                        <span className={`vc-dp2p-pill ${share.status === "active" ? "vc-dp2p-pill-ok" : "vc-dp2p-pill-warn"}`}>
                                            {share.status === "active" ? "Activo" : share.status === "paused" ? "Pausado" : share.status}
                                        </span>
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
