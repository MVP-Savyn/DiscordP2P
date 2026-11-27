use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::PathBuf;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::{Arc, OnceLock};

use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{CreateBitmap, DeleteObject};
use windows_sys::Win32::System::Com::CoTaskMemFree;
use windows_sys::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW,
    HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_SZ,
};
use windows_sys::Win32::UI::Controls::Dialogs::{
    GetOpenFileNameW, OFN_ALLOWMULTISELECT, OFN_EXPLORER, OFN_FILEMUSTEXIST, OFN_NOCHANGEDIR,
    OPENFILENAMEW,
};
use windows_sys::Win32::UI::Shell::{
    SHBrowseForFolderW, SHGetPathFromIDListW, ShellExecuteW, Shell_NotifyIconW, BIF_NEWDIALOGSTYLE,
    BIF_RETURNONLYFSDIRS, BROWSEINFOW, NIF_ICON, NIF_INFO, NIF_MESSAGE, NIF_TIP, NIIF_INFO,
    NIM_ADD, NIM_DELETE, NIM_MODIFY, NOTIFYICONDATAW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreateIconIndirect, CreatePopupMenu, CreateWindowExW, DefWindowProcW,
    DestroyIcon, DestroyMenu, DispatchMessageW, GetCursorPos, GetMessageW, PostQuitMessage,
    RegisterClassW, SetForegroundWindow, TrackPopupMenu, TranslateMessage, HICON, ICONINFO,
    MF_CHECKED, MF_SEPARATOR, MF_STRING, MSG, SW_SHOWNORMAL, TPM_BOTTOMALIGN, TPM_LEFTALIGN,
    WM_APP, WM_COMMAND, WM_DESTROY, WM_LBUTTONDBLCLK, WM_LBUTTONUP, WM_RBUTTONUP, WNDCLASSW,
};

use crate::state::{AppState, UI_PORT};

const WM_TRAY: u32 = WM_APP + 1;
const TRAY_ID: u32 = 1;

const ID_SHARE_FILES: usize = 1001;
const ID_SHARE_FOLDER: usize = 1003;
const ID_OPEN_PANEL: usize = 1002;
const ID_PROV_CF: usize = 1010;
const ID_PROV_LB: usize = 1011;
const ID_PROV_GF: usize = 1012;
const ID_REGEN_TUNNEL: usize = 1020;
const ID_AUTOSTART: usize = 1030;
const ID_EXIT: usize = 1099;

static TRAY_HWND: AtomicIsize = AtomicIsize::new(0);
static TRAY_CTX: OnceLock<(Arc<AppState>, tokio::runtime::Handle)> = OnceLock::new();

pub fn to_wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(Some(0)).collect()
}

pub fn open_url(url: &str) {
    let op = to_wide("open");
    let target = to_wide(url);
    unsafe {
        ShellExecuteW(null_mut(), op.as_ptr(), target.as_ptr(), null(), null(), SW_SHOWNORMAL);
    }
}

pub fn copy_to_clipboard(text: &str) {
    if text.is_empty() {
        return;
    }
    const CF_UNICODETEXT: u32 = 13;
    let wide = to_wide(text);
    let byte_len = wide.len() * std::mem::size_of::<u16>();
    unsafe {
        if OpenClipboard(null_mut()) == 0 {
            return;
        }
        EmptyClipboard();
        let hmem = GlobalAlloc(GMEM_MOVEABLE, byte_len);
        if !hmem.is_null() {
            let ptr = GlobalLock(hmem) as *mut u16;
            if !ptr.is_null() {
                std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
                GlobalUnlock(hmem);
                SetClipboardData(CF_UNICODETEXT, hmem);
            }
        }
        CloseClipboard();
    }
}

pub fn pick_files_native() -> Vec<String> {
    let mut buf: Vec<u16> = vec![0u16; 65536];
    let title = to_wide("Seleccionar archivo(s) para DiscordP2P");
    let filter = to_wide("Todos los archivos (*.*)\0*.*\0");
    let mut ofn: OPENFILENAMEW = unsafe { std::mem::zeroed() };
    ofn.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
    ofn.lpstrFilter = filter.as_ptr();
    ofn.lpstrFile = buf.as_mut_ptr();
    ofn.nMaxFile = buf.len() as u32;
    ofn.lpstrTitle = title.as_ptr();
    ofn.Flags = OFN_EXPLORER | OFN_ALLOWMULTISELECT | OFN_FILEMUSTEXIST | OFN_NOCHANGEDIR;

    let ok = unsafe { GetOpenFileNameW(&mut ofn) };
    if ok == 0 {
        return Vec::new();
    }

    // Parse double-null-terminated multi-select string
    let mut parts: Vec<String> = Vec::new();
    let mut start = 0usize;
    for i in 0..buf.len() {
        if buf[i] == 0 {
            if i == start {
                break;
            }
            parts.push(String::from_utf16_lossy(&buf[start..i]));
            start = i + 1;
        }
    }

    if parts.is_empty() {
        return Vec::new();
    }
    if parts.len() == 1 {
        return parts;
    }
    let dir = PathBuf::from(&parts[0]);
    parts[1..]
        .iter()
        .map(|name| dir.join(name).to_string_lossy().to_string())
        .collect()
}

pub fn pick_folder_native() -> Option<String> {
    let title = to_wide("Seleccionar carpeta para compartir como .zip (DiscordP2P)");
    let mut display_name = [0u16; 260];
    let mut bi: BROWSEINFOW = unsafe { std::mem::zeroed() };
    bi.pszDisplayName = display_name.as_mut_ptr();
    bi.lpszTitle = title.as_ptr();
    bi.ulFlags = BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE;

    unsafe {
        let pidl = SHBrowseForFolderW(&mut bi);
        if pidl.is_null() {
            return None;
        }
        let mut path_buf = [0u16; 4096];
        let ok = SHGetPathFromIDListW(pidl, path_buf.as_mut_ptr());
        CoTaskMemFree(pidl as *const _);
        if ok == 0 {
            return None;
        }
        let len = path_buf.iter().position(|&c| c == 0).unwrap_or(0);
        if len == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&path_buf[..len]))
    }
}

pub fn is_autostart_enabled() -> bool {
    let subkey = to_wide(r"Software\Microsoft\Windows\CurrentVersion\Run");
    let val_name = to_wide("DiscordP2P");
    let mut hkey: HKEY = null_mut();
    unsafe {
        if RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_READ, &mut hkey) != 0 {
            return false;
        }
        let mut size: u32 = 0;
        let res = RegQueryValueExW(hkey, val_name.as_ptr(), null_mut(), null_mut(), null_mut(), &mut size);
        RegCloseKey(hkey);
        res == 0 && size > 0
    }
}

pub fn set_autostart(enabled: bool) {
    let subkey = to_wide(r"Software\Microsoft\Windows\CurrentVersion\Run");
    let val_name = to_wide("DiscordP2P");
    let mut hkey: HKEY = null_mut();
    unsafe {
        if RegCreateKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            0,
            null_mut(),
            0,
            KEY_WRITE,
            null(),
            &mut hkey,
            null_mut(),
        ) != 0
        {
            return;
        }
        if enabled {
            if let Ok(exe) = std::env::current_exe() {
                let cmd = format!("\"{}\" --silent", exe.to_string_lossy());
                let wide = to_wide(&cmd);
                let byte_len = (wide.len() * 2) as u32;
                RegSetValueExW(
                    hkey,
                    val_name.as_ptr(),
                    0,
                    REG_SZ,
                    wide.as_ptr() as *const u8,
                    byte_len,
                );
            }
        } else {
            RegDeleteValueW(hkey, val_name.as_ptr());
        }
        RegCloseKey(hkey);
    }
}

pub fn show_tray_balloon(title: &str, msg: &str) {
    let hwnd = TRAY_HWND.load(Ordering::Relaxed) as HWND;
    if hwnd.is_null() {
        return;
    }
    unsafe {
        let mut nid: NOTIFYICONDATAW = std::mem::zeroed();
        nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
        nid.hWnd = hwnd;
        nid.uID = TRAY_ID;
        nid.uFlags = NIF_INFO;
        nid.dwInfoFlags = NIIF_INFO;

        let wt = to_wide(title);
        let tlen = wt.len().min(nid.szInfoTitle.len() - 1);
        nid.szInfoTitle[..tlen].copy_from_slice(&wt[..tlen]);

        let wm = to_wide(msg);
        let mlen = wm.len().min(nid.szInfo.len() - 1);
        nid.szInfo[..mlen].copy_from_slice(&wm[..mlen]);

        Shell_NotifyIconW(NIM_MODIFY, &nid);
    }
}

fn create_brand_icon() -> HICON {
    // 16x16 BGRA programmatic icon: cyan-blue circle with crisp white upload arrow
    const S: usize = 16;
    let mut pixels = vec![0u8; S * S * 4];
    let mut mask = vec![0u8; S * S * 4];

    for y in 0..S {
        for x in 0..S {
            let dx = x as f32 - 7.5;
            let dy = y as f32 - 7.5;
            let dist = (dx * dx + dy * dy).sqrt();
            let idx = (y * S + x) * 4;
            if dist <= 7.4 {
                let t = (x as f32 + y as f32) / 30.0;
                // Blend blurple (#5865F2) -> cyan (#00D4FF)
                let r = (88.0 * (1.0 - t) + 0.0 * t) as u8;
                let g = (101.0 * (1.0 - t) + 212.0 * t) as u8;
                let b = (242.0 * (1.0 - t) + 255.0 * t) as u8;

                let is_arrow = ((x == 7 || x == 8) && (4..=12).contains(&y))
                    || (y == 5 && (6..=9).contains(&x))
                    || (y == 6 && (5..=10).contains(&x))
                    || (y == 7 && (4..=11).contains(&x) && !(6..=9).contains(&x));

                if is_arrow {
                    pixels[idx] = 255;
                    pixels[idx + 1] = 255;
                    pixels[idx + 2] = 255;
                    pixels[idx + 3] = 255;
                } else {
                    pixels[idx] = b;
                    pixels[idx + 1] = g;
                    pixels[idx + 2] = r;
                    pixels[idx + 3] = 255;
                }
            } else {
                mask[idx] = 255;
                mask[idx + 1] = 255;
                mask[idx + 2] = 255;
                mask[idx + 3] = 255;
            }
        }
    }

    unsafe {
        let hbm_color = CreateBitmap(S as i32, S as i32, 1, 32, pixels.as_ptr() as *const _);
        let hbm_mask = CreateBitmap(S as i32, S as i32, 1, 32, mask.as_ptr() as *const _);
        let ii = ICONINFO {
            fIcon: 1,
            xHotspot: 0,
            yHotspot: 0,
            hbmMask: hbm_mask,
            hbmColor: hbm_color,
        };
        let hicon = CreateIconIndirect(&ii);
        DeleteObject(hbm_color);
        DeleteObject(hbm_mask);
        hicon
    }
}

fn show_context_menu(hwnd: HWND) {
    let Some((state, _)) = TRAY_CTX.get() else { return };
    let cfg = state.config_snapshot();
    let autostart = is_autostart_enabled();

    unsafe {
        let hmenu = CreatePopupMenu();
        if hmenu.is_null() {
            return;
        }
        let add = |flags: u32, id: usize, text: &str| {
            let w = to_wide(text);
            AppendMenuW(hmenu, flags, id, w.as_ptr());
        };

        add(MF_STRING, ID_SHARE_FILES, "Compartir archivo(s)...");
        add(MF_STRING, ID_SHARE_FOLDER, "Compartir carpeta (.zip)...");
        add(MF_STRING, ID_OPEN_PANEL, "Abrir panel de control");
        AppendMenuW(hmenu, MF_SEPARATOR, 0, null());

        let cf_flags = MF_STRING | if cfg.default_provider == "cloudflare" { MF_CHECKED } else { 0 };
        let lb_flags = MF_STRING | if cfg.default_provider == "litterbox" { MF_CHECKED } else { 0 };
        let gf_flags = MF_STRING | if cfg.default_provider == "gofile" { MF_CHECKED } else { 0 };

        add(cf_flags, ID_PROV_CF, "Método: Túnel Cloudflare (Sin límite)");
        add(lb_flags, ID_PROV_LB, &format!("Método: Litterbox ({})", cfg.litterbox_expiry));
        add(gf_flags, ID_PROV_GF, "Método: Gofile");
        AppendMenuW(hmenu, MF_SEPARATOR, 0, null());

        add(MF_STRING, ID_REGEN_TUNNEL, "Regenerar URL del túnel Cloudflare");
        let as_flags = MF_STRING | if autostart { MF_CHECKED } else { 0 };
        add(as_flags, ID_AUTOSTART, "Iniciar con Windows");
        AppendMenuW(hmenu, MF_SEPARATOR, 0, null());
        add(MF_STRING, ID_EXIT, "Salir de DiscordP2P");

        let mut pt = POINT { x: 0, y: 0 };
        GetCursorPos(&mut pt);
        SetForegroundWindow(hwnd);
        TrackPopupMenu(hmenu, TPM_LEFTALIGN | TPM_BOTTOMALIGN, pt.x, pt.y, 0, hwnd, null());
        DestroyMenu(hmenu);
    }
}

unsafe extern "system" fn wnd_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        WM_TRAY => {
            let ev = (lparam & 0xFFFF) as u32;
            if ev == WM_RBUTTONUP {
                show_context_menu(hwnd);
            } else if ev == WM_LBUTTONUP || ev == WM_LBUTTONDBLCLK {
                open_url(&format!("http://127.0.0.1:{}/", UI_PORT));
            }
            0
        }
        WM_COMMAND => {
            let cmd = wparam & 0xFFFF;
            if let Some((state, handle)) = TRAY_CTX.get() {
                match cmd {
                    ID_OPEN_PANEL => open_url(&format!("http://127.0.0.1:{}/", UI_PORT)),
                    ID_SHARE_FILES => {
                        let st = Arc::clone(state);
                        let h = handle.clone();
                        std::thread::spawn(move || {
                            let files = pick_files_native();
                            if files.is_empty() {
                                return;
                            }
                            let cfg = st.config_snapshot();
                            show_tray_balloon("DiscordP2P", "Preparando enlace y verificando acceso...");
                            let res = h.block_on(crate::server::share_disk_paths(
                                &st,
                                files,
                                &cfg.default_provider,
                                &cfg.litterbox_expiry,
                            ));
                            match res {
                                Ok(recs) if !recs.is_empty() => {
                                    let urls = recs.iter().map(|r| r.url.as_str()).collect::<Vec<_>>().join("\n");
                                    copy_to_clipboard(&urls);
                                    show_tray_balloon(
                                        "Enlace copiado al portapapeles",
                                        "Pégalo en Discord con Ctrl + V",
                                    );
                                }
                                Err(e) => show_tray_balloon("Error en DiscordP2P", &e),
                                _ => {}
                            }
                        });
                    }
                    ID_SHARE_FOLDER => {
                        let st = Arc::clone(state);
                        let h = handle.clone();
                        std::thread::spawn(move || {
                            let Some(folder) = pick_folder_native() else {
                                return;
                            };
                            let cfg = st.config_snapshot();
                            show_tray_balloon("DiscordP2P", "Preparando carpeta en .zip al vuelo...");
                            let res = h.block_on(crate::server::share_disk_paths(
                                &st,
                                vec![folder],
                                &cfg.default_provider,
                                &cfg.litterbox_expiry,
                            ));
                            match res {
                                Ok(recs) if !recs.is_empty() => {
                                    let urls = recs.iter().map(|r| r.url.as_str()).collect::<Vec<_>>().join("\n");
                                    copy_to_clipboard(&urls);
                                    show_tray_balloon(
                                        "Enlace .zip copiado al portapapeles",
                                        "Pégalo en Discord con Ctrl + V",
                                    );
                                }
                                Err(e) => show_tray_balloon("Error en DiscordP2P", &e),
                                _ => {}
                            }
                        });
                    }
                    ID_PROV_CF => {
                        state.update_config(None, Some("cloudflare"));
                    }
                    ID_PROV_LB => {
                        state.update_config(None, Some("litterbox"));
                    }
                    ID_PROV_GF => {
                        state.update_config(None, Some("gofile"));
                    }
                    ID_REGEN_TUNNEL => {
                        let st = Arc::clone(state);
                        handle.spawn(async move {
                            show_tray_balloon("DiscordP2P", "Regenerando Túnel Cloudflare...");
                            let t = crate::tunnel::regenerate_quick_tunnel(&st).await;
                            if let Some(u) = t.public_url {
                                show_tray_balloon("Nuevo túnel activo", &u);
                            } else if let Some(e) = t.last_error {
                                show_tray_balloon("Error en túnel", &e);
                            }
                        });
                    }
                    ID_AUTOSTART => {
                        let cur = is_autostart_enabled();
                        set_autostart(!cur);
                    }
                    ID_EXIT => {
                        state.shutting_down.store(true, Ordering::Relaxed);
                        crate::tunnel::stop_tunnel_sync(state);
                        PostQuitMessage(0);
                    }
                    _ => {}
                }
            }
            0
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

pub fn run_tray_loop(state: Arc<AppState>, rt_handle: tokio::runtime::Handle) {
    let _ = TRAY_CTX.set((Arc::clone(&state), rt_handle));

    unsafe {
        let hinstance = GetModuleHandleW(null());
        let class_name = to_wide("DiscordP2PTrayWindow");
        let wc = WNDCLASSW {
            style: 0,
            lpfnWndProc: Some(wnd_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hinstance,
            hIcon: null_mut(),
            hCursor: null_mut(),
            hbrBackground: null_mut(),
            lpszMenuName: null(),
            lpszClassName: class_name.as_ptr(),
        };
        RegisterClassW(&wc);

        let hwnd = CreateWindowExW(
            0,
            class_name.as_ptr(),
            to_wide("DiscordP2P").as_ptr(),
            0,
            0,
            0,
            0,
            0,
            null_mut(),
            null_mut(),
            hinstance,
            null(),
        );
        if hwnd.is_null() {
            return;
        }
        TRAY_HWND.store(hwnd as isize, Ordering::Relaxed);

        let hicon = create_brand_icon();
        let mut nid: NOTIFYICONDATAW = std::mem::zeroed();
        nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
        nid.hWnd = hwnd;
        nid.uID = TRAY_ID;
        nid.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP;
        nid.uCallbackMessage = WM_TRAY;
        nid.hIcon = hicon;
        let tip = to_wide("DiscordP2P — En segundo plano (clic para abrir)");
        let tlen = tip.len().min(nid.szTip.len() - 1);
        nid.szTip[..tlen].copy_from_slice(&tip[..tlen]);
        Shell_NotifyIconW(NIM_ADD, &nid);

        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        Shell_NotifyIconW(NIM_DELETE, &nid);
        if !hicon.is_null() {
            DestroyIcon(hicon);
        }
        TRAY_HWND.store(0, Ordering::Relaxed);
    }
}
