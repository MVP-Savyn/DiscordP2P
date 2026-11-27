import type { BridgeReadRequest } from "./types";

export interface BridgeIpcTransport {
    pollBridgeRead(): Promise<BridgeReadRequest | null>;
    submitBridgeChunk(reqId: string, data: Uint8Array): Promise<boolean>;
    submitBridgeError(reqId: string, message: string): Promise<boolean>;
}

export class RendererFileBridge {
    private files = new Map<string, File | File[]>();
    private transport: BridgeIpcTransport | null = null;
    private running = false;

    configure(transport: BridgeIpcTransport) {
        this.transport = transport;
    }

    registerFile(shareId: string, file: File | File[]) {
        this.files.set(shareId, file);
        this.ensureLoop();
    }

    getFile(shareId: string): File | File[] | undefined {
        return this.files.get(shareId);
    }

    unregisterFile(shareId: string) {
        this.files.delete(shareId);
    }

    stop() {
        this.running = false;
        this.files.clear();
    }

    private ensureLoop() {
        if (this.running || !this.transport) return;
        this.running = true;
        void this.pollLoop();
    }

    private async pollLoop() {
        while (this.running && this.transport) {
            if (this.files.size === 0) {
                this.running = false;
                return;
            }
            try {
                const req = await this.transport.pollBridgeRead();
                if (!req) continue;
                void this.handleReadRequest(req);
            } catch {
                if (!this.running) return;
                await sleep(500);
            }
        }
    }

    private async handleReadRequest(req: BridgeReadRequest) {
        if (!this.transport) return;
        const stored = this.files.get(req.shareId);
        const file = Array.isArray(stored)
            ? stored[typeof req.entryIndex === "number" ? req.entryIndex : 0]
            : stored;
        if (!file) {
            await this.transport.submitBridgeError(req.reqId, "El archivo ya no está en memoria del navegador.").catch(() => { /* ignore */ });
            return;
        }
        try {
            const buf = await file.slice(req.start, req.end).arrayBuffer();
            await this.transport.submitBridgeChunk(req.reqId, new Uint8Array(buf));
        } catch (err: any) {
            await this.transport.submitBridgeError(req.reqId, err?.message || "Error leyendo slice del archivo").catch(() => { /* ignore */ });
        }
    }
}

function sleep(ms: number) {
    return new Promise(resolve => setTimeout(resolve, ms));
}
