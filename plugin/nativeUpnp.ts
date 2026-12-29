import * as dgram from "node:dgram";
import * as http from "node:http";
import * as https from "node:https";
import * as os from "node:os";

import { P2P_RECEIVER_HTML } from "./nativeReceiverHtml";

const SSDP_ADDR = "239.255.255.250";
const SSDP_PORT = 1900;

let p2pServer: http.Server | null = null;
let p2pPort: number | null = null;
let mappedBaseUrl: string | null = null;
let mappedExtPort: number | null = null;
let mappedGateway: { controlUrl: string; serviceType: string; } | null = null;

async function ensurePublicP2PReceiverServer(): Promise<number> {
    if (p2pServer && p2pPort) return p2pPort;

    p2pServer = http.createServer((req, res) => {
        const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        if (pathname === "/health") {
            res.writeHead(200, {
                "Content-Type": "application/json",
                "Access-Control-Allow-Origin": "*",
                "Cache-Control": "no-store"
            });
            res.end(JSON.stringify({ ok: true }));
            return;
        }
        if (pathname === "/p2p" || pathname === "/") {
            res.writeHead(200, {
                "Content-Type": "text/html; charset=utf-8",
                "Cache-Control": "no-store"
            });
            res.end(P2P_RECEIVER_HTML);
            return;
        }
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not found");
    });

    await new Promise<void>((resolve, reject) => {
        p2pServer!.once("error", reject);
        p2pServer!.listen(0, "0.0.0.0", () => {
            const addr = p2pServer!.address();
            if (addr && typeof addr !== "string") {
                p2pPort = addr.port;
            }
            resolve();
        });
    });

    return p2pPort!;
}

function getLocalLanIp(): string | null {
    const nets = os.networkInterfaces();
    for (const addrs of Object.values(nets)) {
        if (!addrs) continue;
        for (const iface of addrs) {
            if (iface.family === "IPv4" && !iface.internal && !iface.address.startsWith("169.254.")) {
                return iface.address;
            }
        }
    }
    return null;
}

function discoverIgdLocation(timeoutMs = 2200): Promise<string | null> {
    const searchTargets = [
        "urn:schemas-upnp-org:device:InternetGatewayDevice:1",
        "urn:schemas-upnp-org:service:WANIPConnection:1",
        "urn:schemas-upnp-org:service:WANPPPConnection:1"
    ];

    return new Promise(resolve => {
        const sock = dgram.createSocket("udp4");
        let done = false;

        const finish = (loc: string | null) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            try { sock.close(); } catch { /* ignore */ }
            resolve(loc);
        };

        const timer = setTimeout(() => finish(null), timeoutMs);

        sock.on("error", () => finish(null));
        sock.on("message", buf => {
            const msg = buf.toString("utf8");
            const match = /^LOCATION:\s*(.+)$/im.exec(msg);
            if (match?.[1]) {
                finish(match[1].trim());
            }
        });

        sock.bind(0, () => {
            for (const st of searchTargets) {
                const payload = Buffer.from(
                    "M-SEARCH * HTTP/1.1\r\n" +
                    `HOST: ${SSDP_ADDR}:${SSDP_PORT}\r\n` +
                    'MAN: "ssdp:discover"\r\n' +
                    "MX: 1\r\n" +
                    `ST: ${st}\r\n\r\n`
                );
                sock.send(payload, 0, payload.length, SSDP_PORT, SSDP_ADDR, () => { /* ignore */ });
            }
        });
    });
}

function httpRequestText(urlStr: string, options?: {
    method?: "GET" | "POST";
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
}): Promise<{ status: number; body: string; }> {
    return new Promise((resolve, reject) => {
        const u = new URL(urlStr);
        const mod = u.protocol === "https:" ? https : http;
        const req = mod.request(
            u,
            {
                method: options?.method ?? "GET",
                headers: options?.headers
            },
            res => {
                const chunks: Buffer[] = [];
                res.on("data", c => chunks.push(Buffer.from(c)));
                res.on("end", () => {
                    resolve({
                        status: res.statusCode ?? 0,
                        body: Buffer.concat(chunks).toString("utf8")
                    });
                });
            }
        );
        req.setTimeout(options?.timeoutMs ?? 3000, () => req.destroy(new Error("Timeout")));
        req.on("error", reject);
        if (options?.body) req.write(options.body);
        req.end();
    });
}

async function resolveWanControlService(locationUrl: string): Promise<{ controlUrl: string; serviceType: string; } | null> {
    const res = await httpRequestText(locationUrl);
    if (res.status < 200 || res.status >= 300) return null;

    const serviceBlocks = res.body.match(/<service\b[\s\S]*?<\/service>/gi) ?? [];
    for (const block of serviceBlocks) {
        const stMatch = /<serviceType>\s*([^<]+)\s*<\/serviceType>/i.exec(block);
        const ctrlMatch = /<controlURL>\s*([^<]+)\s*<\/controlURL>/i.exec(block);
        if (!stMatch || !ctrlMatch) continue;
        const serviceType = stMatch[1].trim();
        if (/WAN(?:IP|PPP)Connection/i.test(serviceType)) {
            return {
                serviceType,
                controlUrl: new URL(ctrlMatch[1].trim(), locationUrl).toString()
            };
        }
    }
    return null;
}

async function soapAction(
    controlUrl: string,
    serviceType: string,
    action: string,
    innerXml: string
): Promise<{ ok: boolean; body: string; }> {
    const body =
        '<?xml version="1.0"?>' +
        '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
        "<s:Body>" +
        `<u:${action} xmlns:u="${serviceType}">${innerXml}</u:${action}>` +
        "</s:Body></s:Envelope>";

    const res = await httpRequestText(controlUrl, {
        method: "POST",
        headers: {
            "Content-Type": 'text/xml; charset="utf-8"',
            "SOAPAction": `"${serviceType}#${action}"`,
            "Content-Length": String(Buffer.byteLength(body))
        },
        body
    });
    return { ok: res.status >= 200 && res.status < 300, body: res.body };
}

function isPrivateIpv4(ip: string): boolean {
    if (ip.startsWith("10.") || ip.startsWith("127.") || ip.startsWith("192.168.")) return true;
    const m = /^172\.(\d+)\./.exec(ip);
    if (m) {
        const second = Number(m[1]);
        if (second >= 16 && second <= 31) return true;
    }
    if (ip.startsWith("100.")) {
        const second = Number(ip.split(".")[1] || 0);
        if (second >= 64 && second <= 127) return true; // CGNAT 100.64.0.0/10
    }
    return false;
}

export async function ensureAutoUpnpReceiverUrl(): Promise<{ url: string | null; reason?: string; }> {
    if (mappedBaseUrl && p2pServer && p2pPort) {
        return { url: mappedBaseUrl };
    }

    try {
        const port = await ensurePublicP2PReceiverServer();
        const lanIp = getLocalLanIp();
        if (!lanIp) {
            return { url: null, reason: "No se detectó IP local IPv4 en tu red." };
        }

        const location = await discoverIgdLocation();
        if (!location) {
            return { url: null, reason: "Tu router no responde a UPnP para abrir un puerto automático." };
        }

        const svc = await resolveWanControlService(location);
        if (!svc) {
            return { url: null, reason: "El router UPnP no expone WANIPConnection / WANPPPConnection." };
        }

        let extIp = "";
        const ipRes = await soapAction(svc.controlUrl, svc.serviceType, "GetExternalIPAddress", "");
        const ipMatch = /<NewExternalIPAddress>\s*([^<]+)\s*<\/NewExternalIPAddress>/i.exec(ipRes.body);
        if (ipMatch?.[1]) {
            extIp = ipMatch[1].trim();
        }
        if (!extIp || extIp === "0.0.0.0") {
            const extRes = await httpRequestText("https://api.ipify.org", { timeoutMs: 2500 });
            if (extRes.status === 200) extIp = extRes.body.trim();
        }
        if (!extIp || isPrivateIpv4(extIp)) {
            return {
                url: null,
                reason: "Tu conexión parece estar detrás de CGNAT (IP pública compartida por el operador)."
            };
        }

        const extPort = port;
        const mapXml =
            "<NewRemoteHost></NewRemoteHost>" +
            `<NewExternalPort>${extPort}</NewExternalPort>` +
            "<NewProtocol>TCP</NewProtocol>" +
            `<NewInternalPort>${port}</NewInternalPort>` +
            `<NewInternalClient>${lanIp}</NewInternalClient>` +
            "<NewEnabled>1</NewEnabled>" +
            "<NewPortMappingDescription>DiscordP2P</NewPortMappingDescription>" +
            "<NewLeaseDuration>7200</NewLeaseDuration>";

        const addRes = await soapAction(svc.controlUrl, svc.serviceType, "AddPortMapping", mapXml);
        if (!addRes.ok) {
            return { url: null, reason: "El router rechazó la apertura automática del puerto UPnP." };
        }

        mappedGateway = svc;
        mappedExtPort = extPort;
        mappedBaseUrl = `http://${extIp}:${extPort}/p2p`;
        return { url: mappedBaseUrl };
    } catch (err: any) {
        return { url: null, reason: err?.message || "No se pudo configurar el puerto UPnP automático." };
    }
}

export async function closeUpnpP2PServer() {
    if (mappedGateway && mappedExtPort) {
        try {
            await soapAction(
                mappedGateway.controlUrl,
                mappedGateway.serviceType,
                "DeletePortMapping",
                "<NewRemoteHost></NewRemoteHost>" +
                `<NewExternalPort>${mappedExtPort}</NewExternalPort>` +
                "<NewProtocol>TCP</NewProtocol>"
            );
        } catch {
            // ignore cleanup errors
        }
    }
    mappedGateway = null;
    mappedExtPort = null;
    mappedBaseUrl = null;

    if (p2pServer) {
        try { p2pServer.close(); } catch { /* ignore */ }
        p2pServer = null;
        p2pPort = null;
    }
}
