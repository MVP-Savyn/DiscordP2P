import * as fs from "node:fs";
import * as path from "node:path";
import { Readable } from "node:stream";
import * as zlib from "node:zlib";

export interface ZipSourceEntry {
    absPath?: string;
    shareEntryIndex?: number;
    relPath: string;
    relBytes: Buffer;
    size: number;
    mtimeMs: number;
}

export interface DirectoryZipPlan {
    folderPath: string;
    folderName: string;
    zipFilename: string;
    totalRawBytes: number;
    totalZipBytes: number;
    isZip64: boolean;
    fileCount: number;
    sampleFiles: string[];
    entries: ZipSourceEntry[];
}

export interface ZipPreviewEntry {
    path: string;
    size: number;
    compressedSize: number;
    isDir: boolean;
}

export interface ZipDetailedEntry extends ZipPreviewEntry {
    method: number;
    localHeaderOffset: number;
    crc32: number;
}

export interface ZipArchiveSummary {
    totalFiles: number;
    totalUncompressed: number;
    entries: ZipPreviewEntry[];
}

export interface ZipDetailedArchive {
    totalFiles: number;
    totalUncompressed: number;
    entries: ZipDetailedEntry[];
}

// Pure JS IEEE-802.3 CRC32 table (works across every Electron/Node version without relying on Node 22+ zlib.crc32)
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC32_TABLE[i] = c >>> 0;
}

export function crc32Update(crc: number, buf: Buffer): number {
    let c = (crc ^ 0xffffffff) >>> 0;
    for (let i = 0; i < buf.length; i++) {
        c = (CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)) >>> 0;
    }
    return (c ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(ms: number): { dosTime: number; dosDate: number; } {
    const d = new Date(Number.isFinite(ms) && ms > 0 ? ms : Date.now());
    const year = Math.max(1980, Math.min(2107, d.getFullYear()));
    const dosTime = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
    const dosDate = (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
    return { dosTime, dosDate };
}

export function computeZipLayout(entries: Array<{ relBytes: Buffer; size: number; }>): {
    totalZipBytes: number;
    isZip64: boolean;
} {
    let stdSum = 22; // EOCD
    let need64 = entries.length >= 65535;
    for (const e of entries) {
        if (e.size >= 0xffffffff) need64 = true;
        stdSum += 30 + e.relBytes.length + e.size + 16 + 46 + e.relBytes.length;
    }
    if (stdSum >= 0xffffffff) need64 = true;

    if (!need64) {
        return { totalZipBytes: stdSum, isZip64: false };
    }

    let z64Sum = 56 + 20 + 22; // ZIP64 EOCD + Locator + EOCD
    for (const e of entries) {
        z64Sum += (30 + e.relBytes.length + 20) + e.size + 24 + (46 + e.relBytes.length + 28);
    }
    return { totalZipBytes: z64Sum, isZip64: true };
}

export async function scanDirectoryForZip(folderPath: string): Promise<DirectoryZipPlan> {
    const resolvedRoot = path.resolve(folderPath);
    const stat = await fs.promises.stat(resolvedRoot);
    if (!stat.isDirectory()) {
        throw new Error("La ruta seleccionada no es una carpeta.");
    }

    const baseName = path.basename(resolvedRoot) || "carpeta";
    const entries: ZipSourceEntry[] = [];
    const stack: string[] = [resolvedRoot];

    while (stack.length > 0) {
        const dir = stack.pop()!;
        let dirents: fs.Dirent[];
        try {
            dirents = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const ent of dirents) {
            const full = path.join(dir, ent.name);
            if (ent.isSymbolicLink()) continue;
            if (ent.isDirectory()) {
                stack.push(full);
            } else if (ent.isFile()) {
                try {
                    const st = await fs.promises.stat(full);
                    const rel = path.relative(resolvedRoot, full).split(path.sep).join("/");
                    const zipPath = `${baseName}/${rel}`;
                    entries.push({
                        absPath: full,
                        relPath: zipPath,
                        relBytes: Buffer.from(zipPath, "utf8"),
                        size: st.size,
                        mtimeMs: st.mtimeMs
                    });
                } catch {
                    // skip unreadable file
                }
            }
        }
    }

    entries.sort((a, b) => a.relPath.localeCompare(b.relPath));

    let totalRawBytes = 0;
    for (const e of entries) totalRawBytes += e.size;
    const { totalZipBytes, isZip64 } = computeZipLayout(entries);

    return {
        folderPath: resolvedRoot,
        folderName: baseName,
        zipFilename: `${baseName}.zip`,
        totalRawBytes,
        totalZipBytes,
        isZip64,
        fileCount: entries.length,
        sampleFiles: entries.slice(0, 8).map(e => e.relPath),
        entries
    };
}

export function deduplicateZipEntryName(baseName: string, used: Set<string>): string {
    const clean = (baseName || "archivo").replace(/[\\/:*?"<>|]/g, "_").trim() || "archivo";
    const key = clean.toLowerCase();
    if (!used.has(key)) {
        used.add(key);
        return clean;
    }
    const dotIdx = clean.lastIndexOf(".");
    const hasExt = dotIdx > 0 && dotIdx < clean.length - 1;
    const stem = hasExt ? clean.slice(0, dotIdx) : clean;
    const ext = hasExt ? clean.slice(dotIdx) : "";
    let counter = 1;
    while (counter < 10000) {
        const candidate = `${stem} (${counter})${ext}`;
        const candKey = candidate.toLowerCase();
        if (!used.has(candKey)) {
            used.add(candKey);
            return candidate;
        }
        counter++;
    }
    const fallback = `${stem}_${Date.now()}${ext}`;
    used.add(fallback.toLowerCase());
    return fallback;
}

export async function scanFilesForZip(filePaths: string[]): Promise<DirectoryZipPlan> {
    const entries: ZipSourceEntry[] = [];
    const usedNames = new Set<string>();

    for (const rawPath of filePaths) {
        if (!rawPath) continue;
        const resolved = path.resolve(rawPath);
        try {
            const st = await fs.promises.stat(resolved);
            if (!st.isFile()) continue;
            const relPath = deduplicateZipEntryName(path.basename(resolved), usedNames);
            entries.push({
                absPath: resolved,
                relPath,
                relBytes: Buffer.from(relPath, "utf8"),
                size: st.size,
                mtimeMs: st.mtimeMs
            });
        } catch {
            // skip missing or unreadable file
        }
    }

    if (entries.length === 0) {
        throw new Error("No se encontraron archivos válidos para empaquetar.");
    }

    let totalRawBytes = 0;
    for (const e of entries) totalRawBytes += e.size;
    const { totalZipBytes, isZip64 } = computeZipLayout(entries);

    const firstStem = path.basename(entries[0].relPath, path.extname(entries[0].relPath)) || "archivos";
    const zipFilename = entries.length === 1
        ? `${firstStem}.zip`
        : `archivos-${entries.length}.zip`;
    const folderName = entries.length === 1 ? firstStem : `archivos-${entries.length}`;

    return {
        folderPath: "",
        folderName,
        zipFilename,
        totalRawBytes,
        totalZipBytes,
        isZip64,
        fileCount: entries.length,
        sampleFiles: entries.slice(0, 8).map(e => e.relPath),
        entries
    };
}

export function createZipArchiveStream(
    entriesInput: Array<{
        relPath: string;
        size: number;
        mtimeMs?: number;
        absPath?: string;
        shareEntryIndex?: number;
    }>,
    readWebChunk?: (entryIndex: number, start: number, end: number) => Promise<Buffer>,
    onBytesOut?: (chunkLen: number) => void,
    openCustomStream?: (entry: ZipSourceEntry) => Promise<AsyncIterable<Buffer> | null>
): { stream: Readable; totalZipBytes: number; isZip64: boolean; } {
    const entries: ZipSourceEntry[] = entriesInput.map(e => ({
        absPath: e.absPath,
        shareEntryIndex: e.shareEntryIndex,
        relPath: e.relPath,
        relBytes: Buffer.from(e.relPath, "utf8"),
        size: e.size,
        mtimeMs: e.mtimeMs ?? Date.now()
    }));

    const { totalZipBytes, isZip64 } = computeZipLayout(entries);

    async function* generateZipChunks(): AsyncGenerator<Buffer> {
        let offset = 0;
        const cdRecords: Array<{
            entry: ZipSourceEntry;
            crc: number;
            dosTime: number;
            dosDate: number;
            lfhOffset: number;
        }> = [];

        const emit = (buf: Buffer) => {
            offset += buf.length;
            onBytesOut?.(buf.length);
            return buf;
        };

        for (const entry of entries) {
            const lfhOffset = offset;
            const { dosTime, dosDate } = toDosTimeDate(entry.mtimeMs);
            const nameLen = entry.relBytes.length;
            const flags = 0x0808; // bit 3 (Data Descriptor) + bit 11 (UTF-8)
            const extraLen = isZip64 ? 20 : 0;

            const lfh = Buffer.alloc(30 + nameLen + extraLen);
            lfh.writeUInt32LE(0x04034b50, 0);
            lfh.writeUInt16LE(isZip64 ? 45 : 20, 4);
            lfh.writeUInt16LE(flags, 6);
            lfh.writeUInt16LE(0, 8); // method 0: STORE
            lfh.writeUInt16LE(dosTime, 10);
            lfh.writeUInt16LE(dosDate, 12);
            lfh.writeUInt32LE(0, 14); // CRC in DD
            lfh.writeUInt32LE(isZip64 ? 0xffffffff : entry.size, 18);
            lfh.writeUInt32LE(isZip64 ? 0xffffffff : entry.size, 22);
            lfh.writeUInt16LE(nameLen, 26);
            lfh.writeUInt16LE(extraLen, 28);
            entry.relBytes.copy(lfh, 30);
            if (isZip64) {
                const exOff = 30 + nameLen;
                lfh.writeUInt16LE(0x0001, exOff);
                lfh.writeUInt16LE(16, exOff + 2);
                lfh.writeBigUInt64LE(BigInt(entry.size), exOff + 4);
                lfh.writeBigUInt64LE(BigInt(entry.size), exOff + 12);
            }
            yield emit(lfh);

            let crc = 0;
            let bytesReadForEntry = 0;

            if (entry.absPath) {
                const rs = fs.createReadStream(entry.absPath, { highWaterMark: 256 * 1024 });
                for await (const rawChunk of rs) {
                    const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
                    if (buf.length === 0) continue;
                    const remaining = entry.size - bytesReadForEntry;
                    const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
                    if (slice.length > 0) {
                        crc = crc32Update(crc, slice);
                        bytesReadForEntry += slice.length;
                        yield emit(slice);
                    }
                    if (bytesReadForEntry >= entry.size) break;
                }
            } else if (openCustomStream) {
                const custom = await openCustomStream(entry);
                if (custom) {
                    for await (const rawChunk of custom) {
                        const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
                        if (buf.length === 0) continue;
                        const remaining = entry.size - bytesReadForEntry;
                        const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
                        if (slice.length > 0) {
                            crc = crc32Update(crc, slice);
                            bytesReadForEntry += slice.length;
                            yield emit(slice);
                        }
                        if (bytesReadForEntry >= entry.size) break;
                    }
                }
            } else if (readWebChunk && typeof entry.shareEntryIndex === "number") {
                const chunkSize = 1024 * 1024;
                while (bytesReadForEntry < entry.size) {
                    const end = Math.min(bytesReadForEntry + chunkSize, entry.size);
                    const buf = await readWebChunk(entry.shareEntryIndex, bytesReadForEntry, end);
                    if (buf.length === 0) break;
                    crc = crc32Update(crc, buf);
                    bytesReadForEntry += buf.length;
                    yield emit(buf);
                }
            }

            // If file shrank slightly since scan, pad zeros so HTTP Content-Length stays 100% exact
            while (bytesReadForEntry < entry.size) {
                const padLen = Math.min(64 * 1024, entry.size - bytesReadForEntry);
                const pad = Buffer.alloc(padLen);
                crc = crc32Update(crc, pad);
                bytesReadForEntry += padLen;
                yield emit(pad);
            }

            if (isZip64) {
                const dd = Buffer.alloc(24);
                dd.writeUInt32LE(0x08074b50, 0);
                dd.writeUInt32LE(crc >>> 0, 4);
                dd.writeBigUInt64LE(BigInt(entry.size), 8);
                dd.writeBigUInt64LE(BigInt(entry.size), 16);
                yield emit(dd);
            } else {
                const dd = Buffer.alloc(16);
                dd.writeUInt32LE(0x08074b50, 0);
                dd.writeUInt32LE(crc >>> 0, 4);
                dd.writeUInt32LE(entry.size >>> 0, 8);
                dd.writeUInt32LE(entry.size >>> 0, 12);
                yield emit(dd);
            }

            cdRecords.push({ entry, crc: crc >>> 0, dosTime, dosDate, lfhOffset });
        }

        const cdStartOffset = offset;
        let cdSize = 0;

        for (const rec of cdRecords) {
            const nameLen = rec.entry.relBytes.length;
            const extraLen = isZip64 ? 28 : 0;
            const cdh = Buffer.alloc(46 + nameLen + extraLen);
            cdh.writeUInt32LE(0x02014b50, 0);
            cdh.writeUInt16LE(isZip64 ? 45 : 20, 4);
            cdh.writeUInt16LE(isZip64 ? 45 : 20, 6);
            cdh.writeUInt16LE(0x0808, 8);
            cdh.writeUInt16LE(0, 10);
            cdh.writeUInt16LE(rec.dosTime, 12);
            cdh.writeUInt16LE(rec.dosDate, 14);
            cdh.writeUInt32LE(rec.crc, 16);
            cdh.writeUInt32LE(isZip64 ? 0xffffffff : (rec.entry.size >>> 0), 20);
            cdh.writeUInt32LE(isZip64 ? 0xffffffff : (rec.entry.size >>> 0), 24);
            cdh.writeUInt16LE(nameLen, 28);
            cdh.writeUInt16LE(extraLen, 30);
            cdh.writeUInt16LE(0, 32);
            cdh.writeUInt16LE(0, 34);
            cdh.writeUInt16LE(0, 36);
            cdh.writeUInt32LE(0, 38);
            cdh.writeUInt32LE(isZip64 ? 0xffffffff : (rec.lfhOffset >>> 0), 42);
            rec.entry.relBytes.copy(cdh, 46);
            if (isZip64) {
                const exOff = 46 + nameLen;
                cdh.writeUInt16LE(0x0001, exOff);
                cdh.writeUInt16LE(24, exOff + 2);
                cdh.writeBigUInt64LE(BigInt(rec.entry.size), exOff + 4);
                cdh.writeBigUInt64LE(BigInt(rec.entry.size), exOff + 12);
                cdh.writeBigUInt64LE(BigInt(rec.lfhOffset), exOff + 20);
            }
            cdSize += cdh.length;
            yield emit(cdh);
        }

        if (isZip64) {
            const z64EocdOffset = offset;
            const z64Eocd = Buffer.alloc(56);
            z64Eocd.writeUInt32LE(0x06064b50, 0);
            z64Eocd.writeBigUInt64LE(44n, 4);
            z64Eocd.writeUInt16LE(45, 12);
            z64Eocd.writeUInt16LE(45, 14);
            z64Eocd.writeUInt32LE(0, 16);
            z64Eocd.writeUInt32LE(0, 20);
            z64Eocd.writeBigUInt64LE(BigInt(cdRecords.length), 24);
            z64Eocd.writeBigUInt64LE(BigInt(cdRecords.length), 32);
            z64Eocd.writeBigUInt64LE(BigInt(cdSize), 40);
            z64Eocd.writeBigUInt64LE(BigInt(cdStartOffset), 48);
            yield emit(z64Eocd);

            const loc = Buffer.alloc(20);
            loc.writeUInt32LE(0x07064b50, 0);
            loc.writeUInt32LE(0, 4);
            loc.writeBigUInt64LE(BigInt(z64EocdOffset), 8);
            loc.writeUInt32LE(1, 16);
            yield emit(loc);

            const eocd = Buffer.alloc(22);
            eocd.writeUInt32LE(0x06054b50, 0);
            eocd.writeUInt16LE(0xffff, 8);
            eocd.writeUInt16LE(0xffff, 10);
            eocd.writeUInt32LE(0xffffffff, 12);
            eocd.writeUInt32LE(0xffffffff, 16);
            yield emit(eocd);
        } else {
            const eocd = Buffer.alloc(22);
            eocd.writeUInt32LE(0x06054b50, 0);
            eocd.writeUInt16LE(cdRecords.length, 8);
            eocd.writeUInt16LE(cdRecords.length, 10);
            eocd.writeUInt32LE(cdSize >>> 0, 12);
            eocd.writeUInt32LE(cdStartOffset >>> 0, 16);
            yield emit(eocd);
        }
    }

    return {
        stream: Readable.from(generateZipChunks()),
        totalZipBytes,
        isZip64
    };
}

export async function inspectZipDetailed(filePath: string, maxEntries = 5000): Promise<ZipDetailedArchive | null> {
    let fh: fs.promises.FileHandle | null = null;
    try {
        fh = await fs.promises.open(filePath, "r");
        const st = await fh.stat();
        const fileSize = st.size;
        if (fileSize < 22) return null;

        const tailLen = Math.min(65557, fileSize);
        const tailBuf = Buffer.alloc(tailLen);
        await fh.read(tailBuf, 0, tailLen, fileSize - tailLen);

        let eocdRel = -1;
        for (let i = tailLen - 22; i >= 0; i--) {
            if (tailBuf.readUInt32LE(i) === 0x06054b50) {
                eocdRel = i;
                break;
            }
        }
        if (eocdRel < 0) return null;

        let totalFiles = tailBuf.readUInt16LE(eocdRel + 10);
        let cdSize = tailBuf.readUInt32LE(eocdRel + 12);
        let cdOffset = tailBuf.readUInt32LE(eocdRel + 16);

        // Handle ZIP64 Central Directory Locator if present
        if (cdSize === 0xffffffff || cdOffset === 0xffffffff || totalFiles === 0xffff) {
            const locRel = eocdRel - 20;
            if (locRel >= 0 && tailBuf.readUInt32LE(locRel) === 0x07064b50) {
                const z64Offset = Number(tailBuf.readBigUInt64LE(locRel + 8));
                if (z64Offset >= 0 && z64Offset + 56 <= fileSize) {
                    const z64Buf = Buffer.alloc(56);
                    await fh.read(z64Buf, 0, 56, z64Offset);
                    if (z64Buf.readUInt32LE(0) === 0x06064b50) {
                        totalFiles = Number(z64Buf.readBigUInt64LE(32));
                        cdSize = Number(z64Buf.readBigUInt64LE(40));
                        cdOffset = Number(z64Buf.readBigUInt64LE(48));
                    }
                }
            }
        }

        const readCdLen = Math.min(cdSize, 8 * 1024 * 1024);
        if (cdOffset < 0 || cdOffset + readCdLen > fileSize) return null;

        const cdBuf = Buffer.alloc(readCdLen);
        await fh.read(cdBuf, 0, readCdLen, cdOffset);

        const entries: ZipDetailedEntry[] = [];
        let totalUncompressed = 0;
        let pos = 0;
        while (pos + 46 <= cdBuf.length && entries.length < maxEntries) {
            if (cdBuf.readUInt32LE(pos) !== 0x02014b50) break;
            const method = cdBuf.readUInt16LE(pos + 10);
            const crc32 = cdBuf.readUInt32LE(pos + 16);
            let compSize = cdBuf.readUInt32LE(pos + 20);
            let uncompSize = cdBuf.readUInt32LE(pos + 24);
            const nameLen = cdBuf.readUInt16LE(pos + 28);
            const extraLen = cdBuf.readUInt16LE(pos + 30);
            const commentLen = cdBuf.readUInt16LE(pos + 32);
            let localHeaderOffset = cdBuf.readUInt32LE(pos + 42);
            const nameStart = pos + 46;
            const nameEnd = nameStart + nameLen;
            if (nameEnd > cdBuf.length) break;

            const entryPath = cdBuf.subarray(nameStart, nameEnd).toString("utf8");
            if ((compSize === 0xffffffff || uncompSize === 0xffffffff || localHeaderOffset === 0xffffffff) && extraLen >= 4) {
                let exPos = nameEnd;
                const exEnd = Math.min(cdBuf.length, nameEnd + extraLen);
                while (exPos + 4 <= exEnd) {
                    const tag = cdBuf.readUInt16LE(exPos);
                    const sz = cdBuf.readUInt16LE(exPos + 2);
                    if (tag === 0x0001 && exPos + 4 + sz <= exEnd) {
                        let ptr = exPos + 4;
                        if (uncompSize === 0xffffffff && ptr + 8 <= exPos + 4 + sz) {
                            uncompSize = Number(cdBuf.readBigUInt64LE(ptr));
                            ptr += 8;
                        }
                        if (compSize === 0xffffffff && ptr + 8 <= exPos + 4 + sz) {
                            compSize = Number(cdBuf.readBigUInt64LE(ptr));
                            ptr += 8;
                        }
                        if (localHeaderOffset === 0xffffffff && ptr + 8 <= exPos + 4 + sz) {
                            localHeaderOffset = Number(cdBuf.readBigUInt64LE(ptr));
                        }
                        break;
                    }
                    exPos += 4 + sz;
                }
            }

            const isDir = entryPath.endsWith("/");
            totalUncompressed += uncompSize;
            entries.push({
                path: entryPath,
                size: uncompSize,
                compressedSize: compSize,
                isDir,
                method,
                localHeaderOffset,
                crc32
            });
            pos = nameEnd + extraLen + commentLen;
        }

        return { totalFiles, totalUncompressed, entries };
    } catch {
        return null;
    } finally {
        if (fh) await fh.close().catch(() => { /* ignore */ });
    }
}

export async function inspectZipCentralDirectory(filePath: string, maxEntries = 5000): Promise<ZipArchiveSummary | null> {
    const detailed = await inspectZipDetailed(filePath, maxEntries);
    if (!detailed) return null;
    return {
        totalFiles: detailed.totalFiles,
        totalUncompressed: detailed.totalUncompressed,
        entries: detailed.entries.map(e => ({
            path: e.path,
            size: e.size,
            compressedSize: e.compressedSize,
            isDir: e.isDir
        }))
    };
}

export async function openZipEntryStream(
    filePath: string,
    entry: ZipDetailedEntry,
    range?: { start: number; end: number; }
): Promise<{
    stream: Readable;
    supportsRange: boolean;
    contentLength: number;
    rangeStart: number;
    rangeEnd: number;
} | null> {
    if (entry.isDir) return null;
    if (entry.method !== 0 && entry.method !== 8) return null;

    let fh: fs.promises.FileHandle | null = null;
    try {
        fh = await fs.promises.open(filePath, "r");
        const lfh = Buffer.alloc(30);
        const { bytesRead } = await fh.read(lfh, 0, 30, entry.localHeaderOffset);
        if (bytesRead < 30 || lfh.readUInt32LE(0) !== 0x04034b50) return null;
        const nameLen = lfh.readUInt16LE(26);
        const extraLen = lfh.readUInt16LE(28);
        const dataOffset = entry.localHeaderOffset + 30 + nameLen + extraLen;

        if (entry.size === 0) {
            return {
                stream: Readable.from([]),
                supportsRange: entry.method === 0,
                contentLength: 0,
                rangeStart: 0,
                rangeEnd: 0
            };
        }

        if (entry.method === 0) {
            const start = range ? Math.max(0, Math.min(entry.size - 1, range.start)) : 0;
            const end = range ? Math.max(start, Math.min(entry.size - 1, range.end)) : entry.size - 1;
            const stream = fs.createReadStream(filePath, {
                start: dataOffset + start,
                end: dataOffset + end,
                highWaterMark: 256 * 1024
            });
            return {
                stream,
                supportsRange: true,
                contentLength: end - start + 1,
                rangeStart: start,
                rangeEnd: end
            };
        }

        const raw = fs.createReadStream(filePath, {
            start: dataOffset,
            end: dataOffset + Math.max(0, entry.compressedSize - 1),
            highWaterMark: 256 * 1024
        });
        const inflate = zlib.createInflateRaw();
        raw.on("error", err => inflate.destroy(err));
        raw.pipe(inflate);
        return {
            stream: inflate,
            supportsRange: false,
            contentLength: entry.size,
            rangeStart: 0,
            rangeEnd: Math.max(0, entry.size - 1)
        };
    } catch {
        return null;
    } finally {
        if (fh) await fh.close().catch(() => { /* ignore */ });
    }
}
