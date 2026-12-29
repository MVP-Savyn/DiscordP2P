import { PlainSettings } from "@api/Settings";
import { getUserSettingLazy } from "@api/UserSettings";
import { Button } from "@components/Button";
import { Card } from "@components/Card";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { Margins } from "@utils/margins";
import { showToast, useEffect, useState } from "@webpack/common";

import { controller, usePluginState } from "../controller";
import { FIXED_RPC_CLIENT_ID, settings } from "../settings";
import type { FirewallStatus } from "../types";
import { openActiveSharesModal } from "./ActiveSharesModal";

const ShowCurrentGame = getUserSettingLazy<boolean>("status", "showCurrentGame");

export function SettingsPanel() {
    const state = usePluginState();
    const [busy, setBusy] = useState(false);
    const [fwStatus, setFwStatus] = useState<FirewallStatus | null>(null);
    const [fwBusy, setFwBusy] = useState(false);

    useEffect(() => {
        let alive = true;
        void controller.checkFirewallStatus().then(res => {
            if (alive) setFwStatus(res);
        });
        return () => { alive = false; };
    }, []);

    async function handleAllowFirewall() {
        setFwBusy(true);
        try {
            const next = await controller.allowInFirewall();
            setFwStatus(next);
            if (next.allowed) {
                showToast({ text: "Firewall de Windows configurado para P2P directo", variant: "success" });
            } else {
                showToast({ text: "No se concedió el permiso en el Firewall (UAC cancelado)", variant: "critical" });
            }
        } finally {
            setFwBusy(false);
        }
    }
    const { enableRichPresence } = settings.use(["enableRichPresence"]);
    const gameActivityEnabled = ShowCurrentGame?.useSetting?.() ?? true;

    const appId = FIXED_RPC_CLIENT_ID;
    const ignorePlugin = PlainSettings.plugins.IgnoreActivities as Record<string, any> | undefined;
    const ignoredIds = String(ignorePlugin?.idsList || "");
    const ignoreWatchingBlocked = Boolean(
        enableRichPresence &&
        ignorePlugin?.enabled &&
        ignorePlugin?.ignoreWatching &&
        !(ignorePlugin?.listMode === 0 && ignoredIds.includes(appId))
    );

    async function handleInstallCf() {
        setBusy(true);
        try {
            await controller.installCloudflared();
            showToast({ text: "cloudflared instalado correctamente", variant: "success" });
        } catch (err: any) {
            showToast({ text: err?.message || "Error descargando cloudflared", variant: "critical" });
        } finally {
            setBusy(false);
        }
    }

    async function handleToggleTunnel() {
        setBusy(true);
        try {
            if (state.tunnel.running) {
                await controller.stopTunnel();
                showToast({ text: "Túnel detenido", variant: "success" });
            } else {
                await controller.ensureTunnelStarted();
                showToast({ text: "Túnel iniciado", variant: "success" });
            }
        } catch (err: any) {
            showToast({ text: err?.message || "Error con el túnel", variant: "critical" });
        } finally {
            setBusy(false);
        }
    }

    return (
        <Card variant="normal" defaultPadding className={Margins.bottom16}>
            <Heading>Estado de DiscordP2P</Heading>
            <Paragraph className={Margins.top8} style={{ color: "var(--text-muted)" }}>
                100% gratuito sin tarjetas ni servidores de pago: usa Cloudflare Tunnel (oculta tu IP y caduca al reiniciar), Pomf2 (vídeo directo), Gofile, VikingFile o WebRTC P2P directo.
            </Paragraph>

            <div className="vc-dp2p-row-actions" style={{ marginTop: 12 }}>
                <span className={`vc-dp2p-pill ${state.tunnel.cloudflaredInstalled ? "vc-dp2p-pill-ok" : "vc-dp2p-pill-warn"}`}>
                    cloudflared: {state.tunnel.cloudflaredInstalled ? "Instalado" : "No encontrado"}
                </span>
                <span className={`vc-dp2p-pill ${state.tunnel.running ? "vc-dp2p-pill-ok" : "vc-dp2p-pill-warn"}`}>
                    Túnel: {state.tunnel.running ? state.tunnel.publicUrl : "Detenido"}
                </span>
                {fwStatus?.supported && fwStatus.allowed && (
                    <span className="vc-dp2p-pill vc-dp2p-pill-ok">
                        Firewall P2P: Permitido ✓
                    </span>
                )}
            </div>

            <div className="vc-dp2p-row-actions" style={{ marginTop: 12 }}>
                {!state.tunnel.cloudflaredInstalled ? (
                    <Button size="small" variant="primary" onClick={handleInstallCf} disabled={busy}>
                        Instalar cloudflared
                    </Button>
                ) : (
                    <Button size="small" variant="secondary" onClick={handleToggleTunnel} disabled={busy}>
                        {state.tunnel.running ? "Detener túnel" : "Probar / Iniciar túnel"}
                    </Button>
                )}

                {fwStatus?.supported && !fwStatus.allowed && (
                    <Button size="small" variant="primary" onClick={handleAllowFirewall} disabled={fwBusy}>
                        {fwBusy ? "Esperando UAC…" : "Permitir en Firewall (P2P)"}
                    </Button>
                )}

                {state.shares.filter(s => s.status === "active" || s.status === "paused").length > 0 && (
                    <Button size="small" variant="secondary" onClick={openActiveSharesModal}>
                        Envíos activos ({state.shares.filter(s => s.status === "active" || s.status === "paused").length})
                    </Button>
                )}
            </div>

            {enableRichPresence && !gameActivityEnabled && (
                <Paragraph className={Margins.top8} style={{ color: "var(--status-danger)" }}>
                    <strong>Aviso:</strong> Tienes desactivada la opción de Discord «Mostrar actividad actual como mensaje de estado», así que el Rich Presence no será visible.
                </Paragraph>
            )}

            {ignoreWatchingBlocked && (
                <Paragraph className={Margins.top8} style={{ color: "var(--status-warning)" }}>
                    <strong>Aviso:</strong> El plugin <strong>IgnoreActivities</strong> está bloqueando actividades de tipo «Viendo» (<code>ignoreWatching</code>). Desactiva esa opción o añade <code>{appId}</code> a su <em>Filter List</em> (Whitelist).
                </Paragraph>
            )}
        </Card>
    );
}
