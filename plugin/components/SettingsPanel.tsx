import { PlainSettings } from "@api/Settings";
import { getUserSettingLazy } from "@api/UserSettings";
import { Button } from "@components/Button";
import { Card } from "@components/Card";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { Margins } from "@utils/margins";
import { showToast, useState } from "@webpack/common";

import { controller, Native, usePluginState } from "../controller";
import { FIXED_RPC_CLIENT_ID, settings } from "../settings";
import { openActiveSharesModal } from "./ActiveSharesModal";

const ShowCurrentGame = getUserSettingLazy<boolean>("status", "showCurrentGame");

export function SettingsPanel() {
    const state = usePluginState();
    const [busy, setBusy] = useState(false);
    const [checkingUpdate, setCheckingUpdate] = useState(false);
    const [availableUpdate, setAvailableUpdate] = useState<{ latestVersion: string; installerUrl: string; releaseUrl: string; } | null>(null);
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

    async function handleCheckUpdate() {
        setCheckingUpdate(true);
        try {
            const res = await Native.checkForUpdates();
            if (res.error) {
                showToast({ text: `No se pudo comprobar actualizaciones: ${res.error}`, variant: "critical" });
            } else if (res.hasUpdate) {
                setAvailableUpdate({
                    latestVersion: res.latestVersion,
                    installerUrl: res.installerUrl,
                    releaseUrl: res.releaseUrl
                });
                showToast({ text: `Nueva versión disponible: v${res.latestVersion}`, variant: "success" });
            } else {
                setAvailableUpdate(null);
                showToast({ text: `DiscordP2P está al día (v${res.currentVersion})`, variant: "success" });
            }
        } catch (err: any) {
            showToast({ text: err?.message || "Error comprobando actualizaciones", variant: "critical" });
        } finally {
            setCheckingUpdate(false);
        }
    }

    async function handleRunUpdater() {
        if (!availableUpdate) return;
        setCheckingUpdate(true);
        try {
            showToast({ text: "Descargando instalador de actualización..." });
            const r = await Native.runUpdater(availableUpdate.installerUrl, availableUpdate.releaseUrl);
            showToast({
                text: r.launched
                    ? "Instalador abierto. Completa la actualización en la ventana."
                    : "Se abrió la página de descarga en tu navegador.",
                variant: "success"
            });
        } catch (err: any) {
            showToast({ text: err?.message || "No se pudo lanzar el actualizador", variant: "critical" });
        } finally {
            setCheckingUpdate(false);
        }
    }

    return (
        <Card variant="normal" defaultPadding className={Margins.bottom16}>
            <Heading>Estado de DiscordP2P</Heading>
            <Paragraph className={Margins.top8} style={{ color: "var(--text-muted)" }}>
                100% gratuito sin tarjetas ni servidores de pago: usa Cloudflare Tunnel (oculta tu IP y caduca al reiniciar), Litterbox, Gofile o WebRTC P2P directo.
            </Paragraph>

            <div className="vc-dp2p-row-actions" style={{ marginTop: 12 }}>
                <span className={`vc-dp2p-pill ${state.tunnel.cloudflaredInstalled ? "vc-dp2p-pill-ok" : "vc-dp2p-pill-warn"}`}>
                    cloudflared: {state.tunnel.cloudflaredInstalled ? "Instalado" : "No encontrado"}
                </span>
                <span className={`vc-dp2p-pill ${state.tunnel.running ? "vc-dp2p-pill-ok" : "vc-dp2p-pill-warn"}`}>
                    Túnel: {state.tunnel.running ? state.tunnel.publicUrl : "Detenido"}
                </span>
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

                {state.shares.filter(s => s.status === "active" || s.status === "paused").length > 0 && (
                    <Button size="small" variant="secondary" onClick={openActiveSharesModal}>
                        Envíos activos ({state.shares.filter(s => s.status === "active" || s.status === "paused").length})
                    </Button>
                )}

                {availableUpdate ? (
                    <Button size="small" variant="primary" onClick={handleRunUpdater} disabled={checkingUpdate}>
                        Actualizar a v{availableUpdate.latestVersion}
                    </Button>
                ) : (
                    <Button size="small" variant="secondary" onClick={handleCheckUpdate} disabled={checkingUpdate}>
                        {checkingUpdate ? "Comprobando..." : "Buscar actualizaciones"}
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
