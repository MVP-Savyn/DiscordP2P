use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use axum::body::Bytes;
use serde::Serialize;
use tokio::io::AsyncReadExt;

#[derive(Debug, Clone)]
pub struct ZipSourceEntry {
    pub abs_path: PathBuf,
    pub rel_path: String,
    pub rel_bytes: Vec<u8>,
    pub size: u64,
    pub mtime_secs: u64,
}

#[derive(Debug, Clone)]
pub struct DirectoryZipPlan {
    #[allow(dead_code)]
    pub folder_path: String,
    pub zip_filename: String,
    pub total_raw_bytes: u64,
    pub total_zip_bytes: u64,
    pub is_zip64: bool,
    pub file_count: usize,
    pub sample_files: Vec<String>,
    pub entries: Vec<ZipSourceEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZipPreviewEntry {
    pub path: String,
    pub size: u64,
    pub compressed_size: u64,
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZipArchiveSummary {
    pub total_files: usize,
    pub total_uncompressed: u64,
    pub entries: Vec<ZipPreviewEntry>,
}

const fn build_crc32_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            if (c & 1) != 0 {
                c = 0xedb88320 ^ (c >> 1);
            } else {
                c >>= 1;
            }
            k += 1;
        }
        table[i] = c;
        i += 1;
    }
    table
}

const CRC32_TABLE: [u32; 256] = build_crc32_table();

pub fn crc32_update(crc: u32, data: &[u8]) -> u32 {
    let mut c = !crc;
    for &b in data {
        c = CRC32_TABLE[((c ^ (b as u32)) & 0xff) as usize] ^ (c >> 8);
    }
    !c
}

fn to_dos_time_date(epoch_secs: u64) -> (u16, u16) {
    // Approximate UTC/DOS date safely without extra chrono crate
    let days_since_epoch = (epoch_secs / 86400) as i64;
    let rem = (epoch_secs % 86400) as u32;
    let hours = ((rem / 3600) & 0x1f) as u16;
    let mins = (((rem % 3600) / 60) & 0x3f) as u16;
    let secs2 = ((rem % 60) / 2) as u16;
    let dos_time = (hours << 11) | (mins << 5) | secs2;

    // Howard Hinnant civil-from-days algorithm
    let z = days_since_epoch + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u16;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u16;
    let final_y = (if m <= 2 { y + 1 } else { y }).clamp(1980, 2107) as u16;
    let dos_date = (((final_y - 1980) & 0x7f) << 9) | ((m & 0x0f) << 5) | (d & 0x1f);
    (dos_time, dos_date)
}

pub fn scan_directory_for_zip(folder_path: &Path) -> Result<DirectoryZipPlan, String> {
    if !folder_path.is_dir() {
        return Err("La ruta seleccionada no es una carpeta.".to_string());
    }
    let root_name = folder_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("carpeta")
        .to_string();

    let mut entries = Vec::new();
    let mut stack = vec![folder_path.to_path_buf()];

    while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for item in rd.flatten() {
            let Ok(ft) = item.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            let p = item.path();
            if ft.is_dir() {
                stack.push(p);
            } else if ft.is_file() {
                if let Ok(meta) = item.metadata() {
                    let rel = p
                        .strip_prefix(folder_path)
                        .unwrap_or(&p)
                        .components()
                        .map(|c| c.as_os_str().to_string_lossy().to_string())
                        .collect::<Vec<_>>()
                        .join("/");
                    let zip_path = format!("{}/{}", root_name, rel);
                    let mtime_secs = meta
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_secs())
                        .unwrap_or(1_700_000_000);
                    entries.push(ZipSourceEntry {
                        abs_path: p,
                        rel_bytes: zip_path.as_bytes().to_vec(),
                        rel_path: zip_path,
                        size: meta.len(),
                        mtime_secs,
                    });
                }
            }
        }
    }

    entries.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));

    let mut total_raw_bytes: u64 = 0;
    let mut std_sum: u64 = 22;
    let mut need64 = entries.len() >= 65535;
    for e in &entries {
        total_raw_bytes = total_raw_bytes.saturating_add(e.size);
        if e.size >= 0xffff_ffff {
            need64 = true;
        }
        let n = e.rel_bytes.len() as u64;
        std_sum = std_sum.saturating_add(30 + n + e.size + 16 + 46 + n);
    }
    if std_sum >= 0xffff_ffff {
        need64 = true;
    }

    let total_zip_bytes = if !need64 {
        std_sum
    } else {
        let mut z64 = 56u64 + 20 + 22;
        for e in &entries {
            let n = e.rel_bytes.len() as u64;
            z64 = z64.saturating_add((30 + n + 20) + e.size + 24 + (46 + n + 28));
        }
        z64
    };

    let sample_files = entries.iter().take(8).map(|e| e.rel_path.clone()).collect();
    let file_count = entries.len();

    Ok(DirectoryZipPlan {
        folder_path: folder_path.to_string_lossy().to_string(),
        zip_filename: format!("{}.zip", root_name),
        total_raw_bytes,
        total_zip_bytes,
        is_zip64: need64,
        file_count,
        sample_files,
        entries,
    })
}

pub fn create_zip_channel_stream(
    plan: DirectoryZipPlan,
) -> tokio::sync::mpsc::Receiver<Result<Bytes, std::io::Error>> {
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Bytes, std::io::Error>>(8);
    tokio::spawn(async move {
        let is_z64 = plan.is_zip64;
        let mut offset: u64 = 0;
        let mut cd_recs: Vec<(ZipSourceEntry, u32, u16, u16, u64)> = Vec::with_capacity(plan.entries.len());

        let send_chunk = |tx: &tokio::sync::mpsc::Sender<Result<Bytes, std::io::Error>>,
                          offset: &mut u64,
                          buf: Vec<u8>| {
            *offset += buf.len() as u64;
            let b = Bytes::from(buf);
            let tx_c = tx.clone();
            async move { tx_c.send(Ok(b)).await.is_ok() }
        };

        for entry in plan.entries {
            let lfh_offset = offset;
            let (dos_time, dos_date) = to_dos_time_date(entry.mtime_secs);
            let name_len = entry.rel_bytes.len();
            let extra_len: usize = if is_z64 { 20 } else { 0 };
            let mut lfh = vec![0u8; 30 + name_len + extra_len];
            lfh[0..4].copy_from_slice(&0x04034b50u32.to_le_bytes());
            lfh[4..6].copy_from_slice(&(if is_z64 { 45u16 } else { 20u16 }).to_le_bytes());
            lfh[6..8].copy_from_slice(&0x0808u16.to_le_bytes());
            lfh[8..10].copy_from_slice(&0u16.to_le_bytes());
            lfh[10..12].copy_from_slice(&dos_time.to_le_bytes());
            lfh[12..14].copy_from_slice(&dos_date.to_le_bytes());
            lfh[14..18].copy_from_slice(&0u32.to_le_bytes());
            let sz32 = if is_z64 { 0xffff_ffffu32 } else { entry.size as u32 };
            lfh[18..22].copy_from_slice(&sz32.to_le_bytes());
            lfh[22..26].copy_from_slice(&sz32.to_le_bytes());
            lfh[26..28].copy_from_slice(&(name_len as u16).to_le_bytes());
            lfh[28..30].copy_from_slice(&(extra_len as u16).to_le_bytes());
            lfh[30..30 + name_len].copy_from_slice(&entry.rel_bytes);
            if is_z64 {
                let ex = 30 + name_len;
                lfh[ex..ex + 2].copy_from_slice(&0x0001u16.to_le_bytes());
                lfh[ex + 2..ex + 4].copy_from_slice(&16u16.to_le_bytes());
                lfh[ex + 4..ex + 12].copy_from_slice(&entry.size.to_le_bytes());
                lfh[ex + 12..ex + 20].copy_from_slice(&entry.size.to_le_bytes());
            }
            if !send_chunk(&tx, &mut offset, lfh).await {
                return;
            }

            let mut crc: u32 = 0;
            let mut read_total: u64 = 0;
            if let Ok(mut f) = tokio::fs::File::open(&entry.abs_path).await {
                let mut buf = vec![0u8; 256 * 1024];
                while read_total < entry.size {
                    let max_r = (entry.size - read_total).min(buf.len() as u64) as usize;
                    match f.read(&mut buf[..max_r]).await {
                        Ok(0) => break,
                        Ok(n) => {
                            crc = crc32_update(crc, &buf[..n]);
                            read_total += n as u64;
                            if !send_chunk(&tx, &mut offset, buf[..n].to_vec()).await {
                                return;
                            }
                        }
                        Err(_) => break,
                    }
                }
            }
            while read_total < entry.size {
                let pad_len = (entry.size - read_total).min(64 * 1024) as usize;
                let pad = vec![0u8; pad_len];
                crc = crc32_update(crc, &pad);
                read_total += pad_len as u64;
                if !send_chunk(&tx, &mut offset, pad).await {
                    return;
                }
            }

            if is_z64 {
                let mut dd = vec![0u8; 24];
                dd[0..4].copy_from_slice(&0x08074b50u32.to_le_bytes());
                dd[4..8].copy_from_slice(&crc.to_le_bytes());
                dd[8..16].copy_from_slice(&entry.size.to_le_bytes());
                dd[16..24].copy_from_slice(&entry.size.to_le_bytes());
                if !send_chunk(&tx, &mut offset, dd).await {
                    return;
                }
            } else {
                let mut dd = vec![0u8; 16];
                dd[0..4].copy_from_slice(&0x08074b50u32.to_le_bytes());
                dd[4..8].copy_from_slice(&crc.to_le_bytes());
                dd[8..12].copy_from_slice(&(entry.size as u32).to_le_bytes());
                dd[12..16].copy_from_slice(&(entry.size as u32).to_le_bytes());
                if !send_chunk(&tx, &mut offset, dd).await {
                    return;
                }
            }

            cd_recs.push((entry, crc, dos_time, dos_date, lfh_offset));
        }

        let cd_start = offset;
        let mut cd_size: u64 = 0;
        let total_entries = cd_recs.len();

        for (entry, crc, dos_time, dos_date, lfh_offset) in cd_recs {
            let name_len = entry.rel_bytes.len();
            let extra_len: usize = if is_z64 { 28 } else { 0 };
            let mut cdh = vec![0u8; 46 + name_len + extra_len];
            cdh[0..4].copy_from_slice(&0x02014b50u32.to_le_bytes());
            let ver = if is_z64 { 45u16 } else { 20u16 };
            cdh[4..6].copy_from_slice(&ver.to_le_bytes());
            cdh[6..8].copy_from_slice(&ver.to_le_bytes());
            cdh[8..10].copy_from_slice(&0x0808u16.to_le_bytes());
            cdh[10..12].copy_from_slice(&0u16.to_le_bytes());
            cdh[12..14].copy_from_slice(&dos_time.to_le_bytes());
            cdh[14..16].copy_from_slice(&dos_date.to_le_bytes());
            cdh[16..20].copy_from_slice(&crc.to_le_bytes());
            let sz32 = if is_z64 { 0xffff_ffffu32 } else { entry.size as u32 };
            let off32 = if is_z64 { 0xffff_ffffu32 } else { lfh_offset as u32 };
            cdh[20..24].copy_from_slice(&sz32.to_le_bytes());
            cdh[24..28].copy_from_slice(&sz32.to_le_bytes());
            cdh[28..30].copy_from_slice(&(name_len as u16).to_le_bytes());
            cdh[30..32].copy_from_slice(&(extra_len as u16).to_le_bytes());
            cdh[42..46].copy_from_slice(&off32.to_le_bytes());
            cdh[46..46 + name_len].copy_from_slice(&entry.rel_bytes);
            if is_z64 {
                let ex = 46 + name_len;
                cdh[ex..ex + 2].copy_from_slice(&0x0001u16.to_le_bytes());
                cdh[ex + 2..ex + 4].copy_from_slice(&24u16.to_le_bytes());
                cdh[ex + 4..ex + 12].copy_from_slice(&entry.size.to_le_bytes());
                cdh[ex + 12..ex + 20].copy_from_slice(&entry.size.to_le_bytes());
                cdh[ex + 20..ex + 28].copy_from_slice(&lfh_offset.to_le_bytes());
            }
            cd_size += cdh.len() as u64;
            if !send_chunk(&tx, &mut offset, cdh).await {
                return;
            }
        }

        if is_z64 {
            let z64_eocd_offset = offset;
            let mut z64 = vec![0u8; 56];
            z64[0..4].copy_from_slice(&0x06064b50u32.to_le_bytes());
            z64[4..12].copy_from_slice(&44u64.to_le_bytes());
            z64[12..14].copy_from_slice(&45u16.to_le_bytes());
            z64[14..16].copy_from_slice(&45u16.to_le_bytes());
            z64[24..32].copy_from_slice(&(total_entries as u64).to_le_bytes());
            z64[32..40].copy_from_slice(&(total_entries as u64).to_le_bytes());
            z64[40..48].copy_from_slice(&cd_size.to_le_bytes());
            z64[48..56].copy_from_slice(&cd_start.to_le_bytes());
            if !send_chunk(&tx, &mut offset, z64).await {
                return;
            }

            let mut loc = vec![0u8; 20];
            loc[0..4].copy_from_slice(&0x07064b50u32.to_le_bytes());
            loc[8..16].copy_from_slice(&z64_eocd_offset.to_le_bytes());
            loc[16..20].copy_from_slice(&1u32.to_le_bytes());
            if !send_chunk(&tx, &mut offset, loc).await {
                return;
            }

            let mut eocd = vec![0u8; 22];
            eocd[0..4].copy_from_slice(&0x06054b50u32.to_le_bytes());
            eocd[8..10].copy_from_slice(&0xffffu16.to_le_bytes());
            eocd[10..12].copy_from_slice(&0xffffu16.to_le_bytes());
            eocd[12..16].copy_from_slice(&0xffff_ffffu32.to_le_bytes());
            eocd[16..20].copy_from_slice(&0xffff_ffffu32.to_le_bytes());
            let _ = send_chunk(&tx, &mut offset, eocd).await;
        } else {
            let mut eocd = vec![0u8; 22];
            eocd[0..4].copy_from_slice(&0x06054b50u32.to_le_bytes());
            eocd[8..10].copy_from_slice(&(total_entries as u16).to_le_bytes());
            eocd[10..12].copy_from_slice(&(total_entries as u16).to_le_bytes());
            eocd[12..16].copy_from_slice(&(cd_size as u32).to_le_bytes());
            eocd[16..20].copy_from_slice(&(cd_start as u32).to_le_bytes());
            let _ = send_chunk(&tx, &mut offset, eocd).await;
        }
    });
    rx
}

fn read_u16_le(b: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([b[off], b[off + 1]])
}
fn read_u32_le(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}
fn read_u64_le(b: &[u8], off: usize) -> u64 {
    u64::from_le_bytes([
        b[off], b[off + 1], b[off + 2], b[off + 3], b[off + 4], b[off + 5], b[off + 6], b[off + 7],
    ])
}

pub fn inspect_zip_central_directory(file_path: &Path, max_entries: usize) -> Option<ZipArchiveSummary> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(file_path).ok()?;
    let file_size = f.metadata().ok()?.len();
    if file_size < 22 {
        return None;
    }

    let tail_len = file_size.min(65557) as usize;
    f.seek(SeekFrom::Start(file_size - tail_len as u64)).ok()?;
    let mut tail = vec![0u8; tail_len];
    f.read_exact(&mut tail).ok()?;

    let mut eocd_rel = None;
    for i in (0..=tail_len - 22).rev() {
        if read_u32_le(&tail, i) == 0x06054b50 {
            eocd_rel = Some(i);
            break;
        }
    }
    let eocd_rel = eocd_rel?;

    let mut total_files = read_u16_le(&tail, eocd_rel + 10) as u64;
    let mut cd_size = read_u32_le(&tail, eocd_rel + 12) as u64;
    let mut cd_offset = read_u32_le(&tail, eocd_rel + 16) as u64;

    if cd_size == 0xffff_ffff || cd_offset == 0xffff_ffff || total_files == 0xffff {
        if eocd_rel >= 20 {
            let loc = eocd_rel - 20;
            if read_u32_le(&tail, loc) == 0x07064b50 {
                let z64_off = read_u64_le(&tail, loc + 8);
                if z64_off + 56 <= file_size {
                    f.seek(SeekFrom::Start(z64_off)).ok()?;
                    let mut z64 = [0u8; 56];
                    f.read_exact(&mut z64).ok()?;
                    if read_u32_le(&z64, 0) == 0x06064b50 {
                        total_files = read_u64_le(&z64, 32);
                        cd_size = read_u64_le(&z64, 40);
                        cd_offset = read_u64_le(&z64, 48);
                    }
                }
            }
        }
    }

    let read_len = cd_size.min(4 * 1024 * 1024) as usize;
    if cd_offset + (read_len as u64) > file_size {
        return None;
    }
    f.seek(SeekFrom::Start(cd_offset)).ok()?;
    let mut cd = vec![0u8; read_len];
    f.read_exact(&mut cd).ok()?;

    let mut entries = Vec::new();
    let mut total_uncompressed: u64 = 0;
    let mut pos = 0usize;
    while pos + 46 <= cd.len() && entries.len() < max_entries {
        if read_u32_le(&cd, pos) != 0x02014b50 {
            break;
        }
        let mut comp_sz = read_u32_le(&cd, pos + 20) as u64;
        let mut uncomp_sz = read_u32_le(&cd, pos + 24) as u64;
        let name_len = read_u16_le(&cd, pos + 28) as usize;
        let extra_len = read_u16_le(&cd, pos + 30) as usize;
        let comment_len = read_u16_le(&cd, pos + 32) as usize;
        let name_start = pos + 46;
        let name_end = name_start + name_len;
        if name_end > cd.len() {
            break;
        }
        let entry_path = String::from_utf8_lossy(&cd[name_start..name_end]).to_string();
        if (comp_sz == 0xffff_ffff || uncomp_sz == 0xffff_ffff) && extra_len >= 4 {
            let mut ex = name_end;
            let ex_end = (name_end + extra_len).min(cd.len());
            while ex + 4 <= ex_end {
                let tag = read_u16_le(&cd, ex);
                let sz = read_u16_le(&cd, ex + 2) as usize;
                if tag == 0x0001 && ex + 4 + sz <= ex_end {
                    let mut p = ex + 4;
                    if uncomp_sz == 0xffff_ffff && p + 8 <= ex + 4 + sz {
                        uncomp_sz = read_u64_le(&cd, p);
                        p += 8;
                    }
                    if comp_sz == 0xffff_ffff && p + 8 <= ex + 4 + sz {
                        comp_sz = read_u64_le(&cd, p);
                    }
                    break;
                }
                ex += 4 + sz;
            }
        }
        let is_dir = entry_path.ends_with('/');
        total_uncompressed = total_uncompressed.saturating_add(uncomp_sz);
        entries.push(ZipPreviewEntry {
            path: entry_path,
            size: uncomp_sz,
            compressed_size: comp_sz,
            is_dir,
        });
        pos = name_end + extra_len + comment_len;
    }

    Some(ZipArchiveSummary {
        total_files: total_files as usize,
        total_uncompressed,
        entries,
    })
}
