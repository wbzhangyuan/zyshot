#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#[cfg(any(windows, test))]
mod model;
#[cfg(target_os = "macos")]
#[path = "mac.rs"]
mod os;
#[cfg(windows)]
#[path = "win.rs"]
mod os;
mod pin_copy;
mod translation;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{Cursor, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst},
        Mutex,
    },
};
#[cfg(target_os = "macos")]
use tauri::menu::{PredefinedMenuItem, Submenu};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow as Window,
    WebviewWindowBuilder as Builder,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
type Result<T> = std::result::Result<T, String>;
struct TrayItems {
    capture: MenuItem<tauri::Wry>,
    paste: MenuItem<tauri::Wry>,
    settings: MenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
}
struct State {
    key: Mutex<String>,
    lang: Mutex<String>,
    dock: AtomicBool,
    recording: AtomicBool,
    busy: AtomicBool,
    count: AtomicUsize,
    images: Mutex<HashMap<String, Frame>>,
    active_shot: Mutex<Option<String>>,
    tray: Mutex<Option<TrayItems>>,
}
impl Default for State {
    fn default() -> Self {
        Self {
            key: Mutex::new(String::new()),
            lang: Mutex::new("zh".into()),
            dock: AtomicBool::new(true),
            recording: AtomicBool::new(false),
            busy: AtomicBool::new(false),
            count: AtomicUsize::new(0),
            images: Mutex::new(HashMap::new()),
            active_shot: Mutex::new(None),
            tray: Mutex::new(None),
        }
    }
}
struct Frame {
    screen: u32,
    rect: [i32; 4],
    data: Vec<u8>,
}
fn normalize_lang(s: &str) -> Option<&'static str> {
    match s.trim().to_ascii_lowercase().as_str() {
        "zh" => Some("zh"),
        "en" => Some("en"),
        _ => None,
    }
}
fn resolve_lang(saved: Option<&str>, sys: &str) -> &'static str {
    saved
        .and_then(normalize_lang)
        .unwrap_or_else(|| normalize_lang(sys).unwrap_or("en"))
}
fn lang_of(a: &AppHandle) -> String {
    a.state::<State>().lang.lock().unwrap().clone()
}
fn tr<'a>(lang: &str, zh: &'a str, en: &'a str) -> &'a str {
    if lang == "en" {
        en
    } else {
        zh
    }
}
fn app_name(lang: &str) -> &'static str {
    tr(lang, "指影截图", "ZyShot")
}
fn screens(a: &AppHandle) -> Vec<Window> {
    a.webview_windows()
        .into_values()
        .filter(|w| w.label().starts_with("shot"))
        .collect()
}
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn pick_shot_label<'a>(preferred: Option<&str>, labels: &'a [String]) -> Option<&'a str> {
    if let Some(pref) = preferred {
        if let Some(found) = labels.iter().find(|l| l.as_str() == pref) {
            return Some(found.as_str());
        }
    }
    labels.iter().max().map(String::as_str)
}
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn has_other_shot(labels: &[String], closing: &str) -> bool {
    labels.iter().any(|l| l != closing)
}
fn focus_shot_window(w: &Window) {
    #[cfg(target_os = "macos")]
    if let Ok(raw) = w.ns_window() {
        os::focus_shot(raw);
        return;
    }
    let _ = w.set_focus();
}
fn focus(w: Window) {
    #[cfg(target_os = "macos")]
    os::clear_prev_app();
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
}
fn reopen(a: &AppHandle) {
    if let Some(w) = screens(a).pop() {
        focus_shot_window(&w);
    } else if let Some(w) = a.get_webview_window("main") {
        focus(w)
    }
}
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn cfg(a: &AppHandle) -> Result<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("ZYSHOT_SMOKE_DIR") {
        return Ok(PathBuf::from(dir).join("shortcut"));
    }
    Ok(a.path().app_config_dir().map_err(error)?.join("shortcut"))
}
fn prefs_path(a: &AppHandle) -> Result<PathBuf> {
    Ok(cfg(a)?.with_file_name("prefs.json"))
}
fn load_prefs(path: &Path, sys_lang: &str) -> (String, bool) {
    let parsed = std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok());
    let saved_lang = parsed
        .as_ref()
        .and_then(|v| v.get("lang"))
        .and_then(|v| v.as_str());
    let lang = resolve_lang(saved_lang, sys_lang).to_string();
    let dock = parsed
        .as_ref()
        .and_then(|v| v.get("dock"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    (lang, dock)
}
fn save_prefs(path: &Path, lang: &str, dock: bool) -> Result<()> {
    let data = serde_json::to_vec(&json!({ "lang": lang, "dock": dock })).map_err(error)?;
    atomic(path, &data)
}
fn atomic(path: &Path, data: &[u8]) -> Result<()> {
    let dir = path.parent().ok_or("Invalid directory")?;
    std::fs::create_dir_all(dir).map_err(error)?;
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(error)?;
    file.write_all(data).map_err(error)?;
    file.as_file().sync_all().map_err(error)?;
    file.persist(path).map_err(error)?;
    Ok(())
}
fn capture_menu_text(lang: &str, key: &str) -> String {
    if key.is_empty() {
        tr(lang, "截图     未绑定", "Capture     Unbound").to_string()
    } else if lang == "en" {
        format!("Capture      {key}")
    } else {
        format!("截图      {key}")
    }
}
fn tray_tooltip(lang: &str, key: &str) -> String {
    let name = app_name(lang);
    if key.is_empty() {
        name.to_string()
    } else {
        format!("{name}  {key}")
    }
}
#[cfg(target_os = "macos")]
fn build_app_menu(a: &AppHandle, lang: &str) -> tauri::Result<Menu<tauri::Wry>> {
    let name = app_name(lang);
    let about = MenuItem::with_id(
        a,
        "app-about",
        tr(lang, "关于指影截图", "About ZyShot"),
        true,
        None::<&str>,
    )?;
    let settings = MenuItem::with_id(
        a,
        "app-settings",
        tr(lang, "设置…", "Settings…"),
        true,
        Some("CmdOrCtrl+,"),
    )?;
    let app_menu = Submenu::with_items(
        a,
        name,
        true,
        &[
            &about,
            &PredefinedMenuItem::separator(a)?,
            &settings,
            &PredefinedMenuItem::separator(a)?,
            &PredefinedMenuItem::services(a, Some(tr(lang, "服务", "Services")))?,
            &PredefinedMenuItem::separator(a)?,
            &PredefinedMenuItem::hide(
                a,
                Some(tr(lang, "隐藏指影截图", "Hide ZyShot")),
            )?,
            &PredefinedMenuItem::hide_others(a, Some(tr(lang, "隐藏其他", "Hide Others")))?,
            &PredefinedMenuItem::show_all(a, Some(tr(lang, "全部显示", "Show All")))?,
            &PredefinedMenuItem::separator(a)?,
            &PredefinedMenuItem::quit(
                a,
                Some(tr(lang, "退出指影截图", "Quit ZyShot")),
            )?,
        ],
    )?;
    let capture = MenuItem::with_id(
        a,
        "app-capture",
        tr(lang, "开始截图", "Capture Screen"),
        true,
        None::<&str>,
    )?;
    let paste = MenuItem::with_id(
        a,
        "app-paste",
        tr(lang, "从剪贴板贴图", "Pin from Clipboard"),
        true,
        None::<&str>,
    )?;
    let file_menu = Submenu::with_items(
        a,
        tr(lang, "文件", "File"),
        true,
        &[
            &capture,
            &paste,
            &PredefinedMenuItem::separator(a)?,
            &PredefinedMenuItem::close_window(a, Some(tr(lang, "关闭窗口", "Close Window")))?,
        ],
    )?;
    let edit_menu = Submenu::with_items(
        a,
        tr(lang, "编辑", "Edit"),
        true,
        &[
            &PredefinedMenuItem::undo(a, Some(tr(lang, "撤销", "Undo")))?,
            &PredefinedMenuItem::redo(a, Some(tr(lang, "重做", "Redo")))?,
            &PredefinedMenuItem::separator(a)?,
            &PredefinedMenuItem::cut(a, Some(tr(lang, "剪切", "Cut")))?,
            &PredefinedMenuItem::copy(a, Some(tr(lang, "复制", "Copy")))?,
            &PredefinedMenuItem::paste(a, Some(tr(lang, "粘贴", "Paste")))?,
            &PredefinedMenuItem::select_all(a, Some(tr(lang, "全选", "Select All")))?,
        ],
    )?;
    let window_menu = Submenu::with_items(
        a,
        tr(lang, "窗口", "Window"),
        true,
        &[
            &PredefinedMenuItem::minimize(a, Some(tr(lang, "最小化", "Minimize")))?,
            &PredefinedMenuItem::maximize(a, Some(tr(lang, "缩放", "Zoom")))?,
            &PredefinedMenuItem::separator(a)?,
            &PredefinedMenuItem::bring_all_to_front(
                a,
                Some(tr(lang, "前置全部窗口", "Bring All to Front")),
            )?,
        ],
    )?;
    Menu::with_items(a, &[&app_menu, &file_menu, &edit_menu, &window_menu])
}
fn sync_menus(a: &AppHandle) {
    let s = a.state::<State>();
    let lang = s.lang.lock().unwrap().clone();
    let key = s.key.lock().unwrap().clone();
    if let Some(items) = s.tray.lock().unwrap().as_ref() {
        let _ = items.capture.set_text(capture_menu_text(&lang, &key));
        let _ = items.paste.set_text(tr(&lang, "贴图", "Pin Clipboard"));
        let _ = items.settings.set_text(tr(&lang, "设置", "Settings"));
        let _ = items
            .quit
            .set_text(tr(&lang, "退出指影截图", "Quit ZyShot"));
    }
    if let Some(t) = a.tray_by_id("tray") {
        let _ = t.set_tooltip(Some(tray_tooltip(&lang, &key)));
    }
    if let Some(w) = a.get_webview_window("main") {
        let _ = w.set_title(app_name(&lang));
    }
    #[cfg(target_os = "macos")]
    if let Ok(menu) = build_app_menu(a, &lang) {
        let _ = a.set_menu(menu);
    }
}
fn valid(k: &str) -> bool {
    let mut parts: Vec<_> = k.split('+').collect();
    let last = parts.pop().unwrap();
    let f = last
        .strip_prefix('F')
        .and_then(|n| n.parse::<u8>().ok())
        .is_some_and(|n| (1..=12).contains(&n));
    let letter = last.len() == 1 && last.as_bytes()[0].is_ascii_alphanumeric();
    (f || letter && !parts.is_empty())
        && parts
            .iter()
            .all(|x| matches!(*x, "Ctrl" | "Alt" | "Super" | "Shift"))
        && !matches!(
            k,
            "Alt+F4"
                | "Super+Q"
                | "Ctrl+C"
                | "Super+C"
                | "Ctrl+S"
                | "Super+S"
                | "Ctrl+T"
                | "Super+T"
                | "Ctrl+Z"
                | "Super+Z"
        )
}
fn bind(a: &AppHandle, k: &str, save: bool) -> Result<()> {
    let lang = lang_of(a);
    if !valid(k) {
        return Err(tr(
            &lang,
            "请选择功能键或其他组合键",
            "Choose a function key or modifier combination",
        )
        .into());
    }
    let s = a.state::<State>();
    let mut old = s.key.lock().unwrap();
    if k == *old {
        return Ok(());
    }
    let keys = a.global_shortcut();
    keys.register(k).map_err(|_| {
        tr(
            &lang,
            "快捷键已被占用，原设置未变",
            "Shortcut is already in use; previous setting kept",
        )
    })?;
    if save {
        if let Err(e) = cfg(a).and_then(|p| atomic(&p, k.as_bytes())) {
            let _ = keys.unregister(k);
            return Err(if lang == "en" {
                format!("Failed to save; previous setting kept: {e}")
            } else {
                format!("无法保存，原设置未变：{e}")
            });
        }
    }
    if !old.is_empty() {
        let _ = keys.unregister(old.as_str());
    }
    *old = k.to_string();
    drop(old);
    if let Some(items) = s.tray.lock().unwrap().as_ref() {
        let _ = items.capture.set_text(capture_menu_text(&lang, k));
    }
    if let Some(t) = a.tray_by_id("tray") {
        let _ = t.set_tooltip(Some(tray_tooltip(&lang, k)));
    }
    Ok(())
}
fn place(w: &Window, r: [i32; 4]) -> Result<()> {
    #[cfg(target_os = "macos")]
    if w.label().starts_with("shot") || w.label().starts_with("pin") {
        let lang = lang_of(w.app_handle());
        let s = w.state::<State>();
        let display = s
            .images
            .lock()
            .unwrap()
            .get(w.label())
            .ok_or_else(|| tr(&lang, "会话结束", "Session ended"))?
            .screen;
        if display != 0 {
            extern "C" {
                fn setOverlay(
                    raw: *mut std::ffi::c_void,
                    display: u32,
                    x: i32,
                    y: i32,
                    width: i32,
                    height: i32,
                    is_pin: bool,
                );
            }
            unsafe {
                setOverlay(
                    w.ns_window().map_err(error)?,
                    display,
                    r[0],
                    r[1],
                    r[2],
                    r[3],
                    w.label().starts_with("pin"),
                );
            }
            return Ok(());
        }
    }
    w.set_position(PhysicalPosition::new(r[0], r[1]))
        .map_err(error)?;
    w.set_size(PhysicalSize::new(r[2].max(1) as u32, r[3].max(1) as u32))
        .map_err(error)
}
#[cfg(target_os = "macos")]
fn frame_visibility(w: &Window, ready: bool) -> Result<()> {
    extern "C" {
        fn revealFrame(raw: *mut std::ffi::c_void, ready: bool, shot: bool);
    }
    unsafe {
        revealFrame(
            w.ns_window().map_err(error)?,
            ready,
            w.label().starts_with("shot"),
        );
    }
    Ok(())
}
fn open_frame(a: &AppHandle, kind: &str, f: Frame) -> Result<()> {
    let s = a.state::<State>();
    let lang = lang_of(a);
    let label = format!("{}{}", kind, s.count.fetch_add(1, SeqCst));
    let rect = f.rect;
    s.images.lock().unwrap().insert(label.clone(), f);
    let b = Builder::new(a, &label, tauri::WebviewUrl::App("index.html".into()))
        .title(app_name(&lang))
        .decorations(false)
        .visible(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(kind == "pin")
        .focused(false)
        // Unfocused shot overlays and pinned windows must accept the first mouse press directly.
        .accept_first_mouse(kind == "shot" || kind == "pin")
        .disable_drag_drop_handler();
    let w = b.build().map_err(|e| {
        s.images.lock().unwrap().remove(&label);
        error(e)
    })?;
    if let Err(e) = place(&w, rect) {
        let _ = w.destroy();
        return Err(e);
    }
    // Reveal only after decode and first canvas paint, never at WebView creation.
    #[cfg(target_os = "macos")]
    frame_visibility(&w, false)?;
    Ok(())
}
fn snapshot(a: &AppHandle) -> Result<()> {
    let lang = lang_of(a);
    if !os::permission(true) {
        return Err(tr(
            &lang,
            "请在系统设置 → 隐私与安全性 → 屏幕与系统音频录制中允许指影截图，再重新打开应用。无需麦克风。",
            "Please allow ZyShot in System Settings → Privacy & Security → Screen & System Audio Recording, then reopen the app. Microphone access is not required.",
        )
        .into());
    }
    let mut frames = vec![];
    for m in a.available_monitors().map_err(error)? {
        let p = m.position();
        let z = m.size();
        let r = [p.x, p.y, z.width as i32, z.height as i32];
        let screen = os::id(p.x, p.y);
        let data = os::grab(screen, r).ok_or_else(|| {
            tr(
                &lang,
                "无法截取当前屏幕，请检查权限或切换窗口",
                "Could not capture the screen. Check permissions or switch windows.",
            )
        })?;
        frames.push(Frame {
            screen,
            rect: r,
            data,
        });
    }
    if frames.is_empty() {
        return Err(tr(&lang, "未发现可用屏幕", "No display available").into());
    }
    #[cfg(target_os = "macos")]
    {
        let main_raw = a
            .get_webview_window("main")
            .and_then(|w| w.ns_window().ok());
        os::begin_shot(main_raw);
    }
    for f in frames {
        if let Err(e) = open_frame(a, "shot", f) {
            #[cfg(target_os = "macos")]
            os::end_shot();
            for w in screens(a) {
                let _ = w.destroy();
            }
            return Err(e);
        }
    }
    Ok(())
}
fn start(a: &AppHandle) {
    let s = a.state::<State>();
    if s.recording.load(SeqCst) || s.busy.swap(true, SeqCst) {
        return;
    }
    if let Some(w) = screens(a).pop() {
        focus_shot_window(&w);
        s.busy.store(false, SeqCst);
        return;
    }
    let a = a.clone();
    std::thread::spawn(move || {
        if let Err(e) = snapshot(&a) {
            if let Some(w) = a.get_webview_window("main") {
                focus(w.clone());
                let _ = w.eval(format!("notice({})", json!(e)));
            }
        }
        a.state::<State>().busy.store(false, SeqCst);
    });
}
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn anchored_pin_rect(
    x: f64,
    y: f64,
    cur_w: f64,
    cur_h: f64,
    new_w: f64,
    new_h: f64,
    anchor_x: f64,
    anchor_y: f64,
) -> [i32; 4] {
    let ax = anchor_x.clamp(0.0, 1.0);
    let ay = anchor_y.clamp(0.0, 1.0);
    let nw = new_w.round().max(1.0);
    let nh = new_h.round().max(1.0);
    let nx = (x + cur_w * ax - nw * ax).round() as i32;
    let ny = (y + cur_h * ay - nh * ay).round() as i32;
    [nx, ny, nw as i32, nh as i32]
}
fn pin_rect(base: [i32; 4], offset: [i32; 2], w: u32, h: u32) -> [i32; 4] {
    let [x, y, bw, bh] = base;
    let dx = offset[0].clamp(0, bw - 1);
    let dy = offset[1].clamp(0, bh - 1);
    let scale = ((bw - dx) as f64 / w as f64)
        .min((bh - dy) as f64 / h as f64)
        .min(1.);
    [
        x + dx,
        y + dy,
        ((w as f64 * scale).round() as i32).max(1),
        ((h as f64 * scale).round() as i32).max(1),
    ]
}
fn pin(a: &AppHandle, data: Vec<u8>, origin: Option<(u32, [i32; 4], [i32; 2])>) -> Result<()> {
    let (w, h) = image::ImageReader::new(Cursor::new(&data))
        .with_guessed_format()
        .map_err(error)?
        .into_dimensions()
        .map_err(error)?;
    if let Some((screen, base, offset)) = origin {
        return open_frame(
            a,
            "pin",
            Frame {
                screen,
                rect: pin_rect(base, offset, w, h),
                data,
            },
        );
    }
    let scale = (900. / w as f64).min(750. / h as f64).min(1.);
    open_frame(
        a,
        "pin",
        Frame {
            screen: 0,
            rect: [
                80,
                100,
                (w as f64 * scale) as i32,
                (h as f64 * scale) as i32,
            ],
            data,
        },
    )
}
fn show_pin_menu(window: &Window, arg: Value) -> Result<()> {
    let (x, y, items): (f64, f64, Vec<(String, String)>) =
        serde_json::from_value(arg).map_err(error)?;
    let menu = Menu::new(window).map_err(error)?;
    for (action, title) in items {
        // Menu events are app-wide, so each command carries its originating pin.
        let id = format!("{}:{action}", window.label());
        let item = MenuItem::with_id(window, id, title, true, None::<&str>).map_err(error)?;
        menu.append(&item).map_err(error)?;
    }
    window
        .popup_menu_at(&menu, tauri::LogicalPosition::new(x, y))
        .map_err(error)
}
fn menu_action(a: &AppHandle, id: &str) {
    if let Some((label, action)) = id
        .split_once(':')
        .filter(|(label, _)| label.starts_with("pin"))
    {
        if let Some(pin) = a.get_webview_window(label) {
            let _ = pin.eval(format!("window.pinMenuAction({})", json!(action)));
        }
        return;
    }
    match id {
        "capture" | "app-capture" => start(a),
        "settings" | "app-settings" => reopen(a),
        #[cfg(target_os = "macos")]
        "app-about" => {
            if let Some(shot) = screens(a).pop() {
                focus_shot_window(&shot);
            } else if let Some(w) = a.get_webview_window("main") {
                focus(w.clone());
                let _ = w.eval("window.showAbout()");
            }
        }
        "quit" => {
            let w = screens(a).pop().or_else(|| a.get_webview_window("main"));
            if let Some(w) = w {
                focus(w.clone());
                let _ = w.eval("quit()");
            }
        }
        "paste" | "app-paste" if screens(a).is_empty() => {
            let a = a.clone();
            std::thread::spawn(move || {
                let result = (|| -> Option<()> {
                    let i = arboard::Clipboard::new().ok()?.get_image().ok()?;
                    let img = image::RgbaImage::from_raw(
                        i.width as u32,
                        i.height as u32,
                        i.bytes.into_owned(),
                    )?;
                    let mut out = Cursor::new(vec![]);
                    img.write_to(&mut out, image::ImageFormat::Png).ok()?;
                    pin(&a, out.into_inner(), None).ok()
                })();
                if result.is_none() {
                    let lang = lang_of(&a);
                    let msg = tr(
                        &lang,
                        "剪贴板中没有可用图片",
                        "No image available in clipboard",
                    );
                    reopen(&a);
                    if let Some(w) = a.get_webview_window("main") {
                        let _ = w.eval(format!("notice({})", json!(msg)));
                    }
                }
            });
        }
        _ => {}
    }
}
#[tauri::command]
async fn action(window: Window, op: String, arg: Value) -> Result<Value> {
    let a = window.app_handle();
    let s = a.state::<State>();
    let lang = lang_of(a);
    let key = arg.as_str().unwrap_or("");
    match op.as_str() {
        "translate_area" if window.label().starts_with("shot") || window.label().starts_with("pin") => {
            let dir = a.path().app_local_data_dir().map_err(error)?;
            let inputs = serde_json::from_value(arg).map_err(error)?;
            return tauri::async_runtime::spawn_blocking(move || {
                translation::area(&dir, inputs).map_err(str::to_owned)
            }).await.map_err(error)?;
        }
        "translation_license" => return Ok(Value::String(translation::notices())),
        "translation_state" | "translate" => {
            let dir = a.path().app_local_data_dir().map_err(error)?;
            let input = key.to_owned();
            return tauri::async_runtime::spawn_blocking(move || {
                if op == "translation_state" {
                    Ok(translation::state(&dir))
                } else {
                    translation::translate(&dir, &input).map_err(str::to_owned)
                }
            })
            .await
            .map_err(error)?;
        }
        #[cfg(windows)]
        "download_model" if window.label() == "main" && arg == true => {
            let dir = a.path().app_local_data_dir().map_err(error)?;
            return tauri::async_runtime::spawn_blocking(move || {
                model::install(&dir).map_err(str::to_owned)
            })
            .await
            .map_err(error)?;
        }
        "info" => {
            return Ok(
                json!({"key":s.key.lock().unwrap().clone(),"lang":lang,"dock":s.dock.load(SeqCst),"platform":std::env::consts::OS,"arch":std::env::consts::ARCH,"version":a.package_info().version.to_string(),"areaQA":cfg!(debug_assertions)&&std::env::var_os("ZYSHOT_QA_AREA").is_some(),"translationQA":cfg!(debug_assertions)&&std::env::var_os("ZYSHOT_QA_TRANSLATE").is_some(),"bench":cfg!(debug_assertions)&&std::env::var_os("ZYSHOT_QA_BENCH").is_some(),"liveQA":cfg!(debug_assertions)&&std::env::var_os("ZYSHOT_QA_LIVE").is_some(),"firstDrag":cfg!(debug_assertions)&&std::env::var_os("ZYSHOT_QA_FIRST_DRAG").is_some(),"screenTest":cfg!(debug_assertions)&&std::env::var_os("ZYSHOT_QA_SCREENS").is_some(),"access":os::permission(false),"pins":a.webview_windows().keys().filter(|v|v.starts_with("pin")).count()}),
            )
        }
        "ready" if window.label() != "main" => {
            if window.label().starts_with("shot") {
                let mut active = s.active_shot.lock().unwrap();
                if active.is_none() {
                    *active = Some(window.label().to_string());
                }
            }
            #[cfg(target_os = "macos")]
            frame_visibility(&window, true)?;
            #[cfg(not(target_os = "macos"))]
            {
                window.show().map_err(error)?;
                if window.label().starts_with("shot") {
                    let _ = window.set_focus();
                }
            }
        }
        "record" => s.recording.store(arg == true, SeqCst),
        "bind" => bind(a, key, true)?,
        "lang" => {
            let next = normalize_lang(key)
                .ok_or_else(|| tr(&lang, "不支持的语言", "Unsupported language"))?;
            let dock = s.dock.load(SeqCst);
            save_prefs(&prefs_path(a)?, next, dock)?;
            *s.lang.lock().unwrap() = next.to_string();
            sync_menus(a);
            for w in a.webview_windows().into_values() {
                if w.label() != window.label() {
                    let _ = w.eval(format!("window.applyLang?.({})", json!(next)));
                }
            }
        }
        "dock" => {
            let visible = arg
                .as_bool()
                .ok_or_else(|| tr(&lang, "无效参数", "Invalid parameter"))?;
            save_prefs(&prefs_path(a)?, &lang, visible)?;
            s.dock.store(visible, SeqCst);
            #[cfg(target_os = "macos")]
            {
                let main_raw = a
                    .get_webview_window("main")
                    .and_then(|w| w.ns_window().ok());
                os::set_dock(visible, main_raw);
                if visible {
                    sync_menus(a);
                }
            }
        }
        "start" => start(a),
        "select" => {
            for w in screens(a) {
                if w.label() != window.label() {
                    w.destroy().map_err(error)?
                }
            }
            if window.label().starts_with("shot") {
                *s.active_shot.lock().unwrap() = Some(window.label().to_string());
                focus_shot_window(&window);
            }
        }
        "close" => {
            if window.label().starts_with("shot") {
                *s.active_shot.lock().unwrap() = None;
                #[cfg(target_os = "macos")]
                os::end_shot();
                for w in screens(a) {
                    let _ = w.destroy();
                }
            } else {
                window.destroy().map_err(error)?
            }
        }
        "drag" => {
            #[cfg(target_os = "macos")]
            if window.label().starts_with("pin") {
                if let Some([ox, oy]) = serde_json::from_value::<[f64; 2]>(arg).ok() {
                    if ox.is_finite() && oy.is_finite() {
                        os::start_pin_drag(window.ns_window().map_err(error)?, ox, oy);
                        return Ok(Value::Null);
                    }
                }
            }
            window.start_dragging().map_err(error)?
        }
        "pin_translation" if window.label().starts_with("pin") => {
            let (id, text): (u32, String) = serde_json::from_value(arg).map_err(error)?;
            pin_copy::open_translation(&window, id, &text)?;
        }
        "translation_height" if window.label().starts_with("translation-pin") => {
            let height: u32 = serde_json::from_value(arg).map_err(error)?;
            pin_copy::translation_event(window.label(), a, height.max(1))?;
        }
        "translation_position" if window.label().starts_with("pin") => {
            let (id, anchor) = serde_json::from_value(arg).map_err(error)?;
            pin_copy::position_translation(&window, id, anchor)?;
        }
        "copy_prepare" if window.label().starts_with("pin") => pin_copy::prepare(&window)?,
        "copy_position" if window.label().starts_with("pin") => {
            pin_copy::position(&window, serde_json::from_value(arg).map_err(error)?)?
        }
        "copy_notice" if window.label().starts_with("pin") => {
            let (message, width): (String, u32) = serde_json::from_value(arg).map_err(error)?;
            pin_copy::position_notice(&window, &message, width)?;
        }
        "copy_ready" | "copy_selected" | "translate_selected"
            if window.label().starts_with("copy-pin") =>
        {
            pin_copy::notify(&window, &op)?
        }
        "pin_menu" if window.label().starts_with("pin") => show_pin_menu(&window, arg)?,
        "pin_resize" if window.label().starts_with("pin") => {
            let [w, h, ax, ay]: [f64; 4] = serde_json::from_value(arg).map_err(error)?;
            if !w.is_finite()
                || !h.is_finite()
                || !ax.is_finite()
                || !ay.is_finite()
                || w <= 0.0
                || h <= 0.0
            {
                return Err(tr(&lang, "无效尺寸", "Invalid size").into());
            }
            #[cfg(target_os = "macos")]
            {
                os::resize_pin(window.ns_window().map_err(error)?, w, h, ax, ay);
            }
            #[cfg(not(target_os = "macos"))]
            {
                let pos = window.outer_position().map_err(error)?;
                let sz = window.outer_size().map_err(error)?;
                let sf = window.scale_factor().map_err(error)?;
                let r = anchored_pin_rect(
                    pos.x as f64,
                    pos.y as f64,
                    sz.width as f64,
                    sz.height as f64,
                    w * sf,
                    h * sf,
                    ax,
                    ay,
                );
                window
                    .set_position(PhysicalPosition::new(r[0], r[1]))
                    .map_err(error)?;
                window
                    .set_size(PhysicalSize::new(r[2].max(1) as u32, r[3].max(1) as u32))
                    .map_err(error)?;
            }
        }
        #[cfg(debug_assertions)]
        "bounds" if std::env::var_os("ZYSHOT_SMOKE_DIR").is_some() => {
            let window = if key == "translation" {
                let prefix = format!("translation-{}-", window.label());
                let Some(panel) = a.webview_windows().into_values().find(|w| {
                    w.label().starts_with(&prefix) && w.is_visible().unwrap_or(false)
                }) else {
                    return Ok(Value::Null);
                };
                panel
            } else if key == "copy" {
                let Some(bar) = a.get_webview_window(&format!("copy-{}", window.label())) else {
                    return Ok(Value::Null);
                };
                if !bar.is_visible().map_err(error)? {
                    return Ok(Value::Null);
                }
                bar
            } else {
                window
            };
            let pos = window.outer_position().map_err(error)?;
            let sz = window.outer_size().map_err(error)?;
            let on_screen = window.current_monitor().map_err(error)?.is_some();
            return Ok(json!({
                "x": pos.x,
                "y": pos.y,
                "w": sz.width,
                "h": sz.height,
                "onScreen": on_screen
            }));
        }
        "resize" => {
            let mut r: [i32; 4] = serde_json::from_value(arg).map_err(error)?;
            if window.label().starts_with("shot") {
                let base = s
                    .images
                    .lock()
                    .unwrap()
                    .get(window.label())
                    .ok_or_else(|| tr(&lang, "会话结束", "Session ended"))?
                    .rect;
                if r[2] == 0 {
                    r = base
                } else {
                    r[0] += base[0];
                    r[1] += base[1];
                }
            }
            place(&window, r)?
        }
        #[cfg(debug_assertions)]
        "text" if std::env::var_os("ZYSHOT_SMOKE_DIR").is_some() => {
            if std::env::var_os("ZYSHOT_QA_TRANSLATE").is_some() && key.contains("登录") {
                eprintln!("QA translated clipboard OK");
                return Ok(Value::Null);
            }
            if window.label().starts_with("pin") && !key.is_empty() {
                eprintln!("QA pin copy received");
                return Ok(Value::Null);
            }
            if key != "2048" {
                eprintln!("QA FAIL wrong substring");
                return Err("wrong selection".into());
            }
            eprintln!("QA OCR substring 2048");
        }
        "text" => arboard::Clipboard::new()
            .and_then(|mut c| c.set_text(key))
            .map_err(|_| {
                tr(
                    &lang,
                    "文字未复制，请重试",
                    "Could not copy text. Please try again.",
                )
            })?,
        #[cfg(debug_assertions)]
        "qa" if std::env::var_os("ZYSHOT_SMOKE_DIR").is_some() => {
            eprintln!("QA {key}");
            if key == "translate-pin" && window.label().starts_with("pin") {
                let bar = a
                    .get_webview_window(&format!("copy-{}", window.label()))
                    .ok_or("missing copy panel")?;
                bar.eval("document.querySelector('[data-icon=translate]').click()")
                    .map_err(error)?;
            }
            if key == "fixture" {
                let mut data = if std::env::var_os("ZYSHOT_QA_AREA").is_some() {
                    include_bytes!("../tests/area.png").to_vec()
                } else if std::env::var_os("ZYSHOT_QA_TRANSLATE").is_some() {
                    include_bytes!("../tests/english.png").to_vec()
                } else {
                    include_bytes!("../tests/order.png").to_vec()
                };
                if std::env::var_os("ZYSHOT_QA_BENCH").is_some() {
                    let source = image::load_from_memory(&data).map_err(error)?.to_rgba8();
                    let mut area =
                        image::RgbaImage::from_pixel(1920, 1080, image::Rgba([244, 246, 250, 255]));
                    image::imageops::overlay(&mut area, &source, 0, 0);
                    let mut buf = Cursor::new(vec![]);
                    area.write_to(&mut buf, image::ImageFormat::Png)
                        .map_err(error)?;
                    data = buf.into_inner();
                }
                open_frame(
                    a,
                    "shot",
                    Frame {
                        screen: 0,
                        rect: [0, 0, 1280, 760],
                        data,
                    },
                )?
            }
        }
        "exit" => {
            #[cfg(target_os = "macos")]
            os::end_shot();
            a.exit(0);
        }
        _ => return Err(tr(&lang, "未知操作", "Unknown action").into()),
    }
    Ok(Value::Null)
}
#[tauri::command]
async fn frame(window: Window, live: bool, region: Option<[i32; 4]>) -> Result<Response> {
    let lang = lang_of(window.app_handle());
    let (screen, rect) = {
        let s = window.state::<State>();
        let mut all = s.images.lock().unwrap();
        let f = all
            .get_mut(window.label())
            .ok_or_else(|| tr(&lang, "截图已关闭", "Capture closed"))?;
        if !live {
            return Ok(Response::new(std::mem::take(&mut f.data)));
        }
        (f.screen, f.rect)
    };
    let invalid = || tr(&lang, "截图选区无效，请重新框选", "Invalid capture region. Select again.");
    let [x, y, w, h] = region.ok_or_else(invalid)?;
    if !window.label().starts_with("shot")
        || x < 0
        || y < 0
        || w <= 0
        || h <= 0
        || x > rect[2] - w
        || y > rect[3] - h
    {
        return Err(invalid().into());
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        os::grab_region(screen, rect, [x, y, w, h])
    })
    .await
    .map_err(error)?
    .ok_or_else(|| tr(&lang, "采集已中断", "Capture interrupted"))?;
    Ok(Response::new(bytes))
}
#[tauri::command]
async fn output(window: Window, request: Request<'_>) -> Result<String> {
    let lang = lang_of(window.app_handle());
    let InvokeBody::Raw(data) = request.body() else {
        return Err(tr(&lang, "无效图片", "Invalid image").into());
    };
    let op = request
        .headers()
        .get("operation")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let origin = if op == "pin" {
        let offset: [i32; 2] = serde_json::from_str(
            request
                .headers()
                .get("origin-offset")
                .and_then(|h| h.to_str().ok())
                .ok_or_else(|| tr(&lang, "缺少贴图坐标", "Missing pin coordinates"))?,
        )
        .map_err(error)?;
        let s = window.state::<State>();
        let images = s.images.lock().unwrap();
        let f = images
            .get(window.label())
            .ok_or_else(|| tr(&lang, "原窗口已关闭", "Source window closed"))?;
        Some((f.screen, f.rect, offset))
    } else {
        None
    };
    let data = data.clone();
    #[cfg(debug_assertions)]
    if op == "save" && std::env::var_os("ZYSHOT_SMOKE_DIR").is_some() {
        return tauri::async_runtime::spawn_blocking(move || -> Result<String> {
            let path = cfg(window.app_handle())?.with_file_name("annotated.png");
            atomic(&path, &data)?;
            if std::fs::read(&path).map_err(error)? != data {
                return Err("PNG readback failed".into());
            }
            eprintln!("QA PNG roundtrip");
            Ok("ok".into())
        })
        .await
        .map_err(error)?;
    }
    if op == "save" {
        let fmt = tr(
            &lang,
            "指影截图_%Y%m%d_%H%M%S.png",
            "ZyShot_%Y%m%d_%H%M%S.png",
        );
        let name = chrono::Local::now().format(fmt).to_string();
        let is_shot = window.label().starts_with("shot");
        #[cfg(target_os = "macos")]
        let selected = os::path(&window, &name, is_shot).await;
        #[cfg(not(target_os = "macos"))]
        let selected = {
            let _ = is_shot;
            tauri::async_runtime::spawn_blocking(move || os::path(&name))
                .await
                .map_err(error)?
        };
        let Some(p) = selected else {
            return Ok("cancel".into());
        };
        return tauri::async_runtime::spawn_blocking(move || -> Result<String> {
            atomic(&p, &data)?;
            Ok("ok".into())
        })
        .await
        .map_err(error)?;
    }
    tauri::async_runtime::spawn_blocking(move || -> Result<String> {
        match op.as_str() {
            "ocr" => {
                let started = std::time::Instant::now();
                let result = os::ocr(&data);
                #[cfg(debug_assertions)]
                if std::env::var_os("ZYSHOT_SMOKE_DIR").is_some() {
                    eprintln!("QA OCR native {} ms", started.elapsed().as_millis());
                }
                return result.ok_or_else(|| {
                    if started.elapsed().as_secs() >= 28 {
                        tr(
                            &lang,
                            "识别超时，请缩小选区后重试",
                            "Recognition timed out. Select a smaller area and try again.",
                        )
                        .into()
                    } else {
                        tr(&lang, "文字识别失败，请重试", "Text recognition failed. Try again.")
                            .into()
                    }
                });
            }
            "pin" => pin(window.app_handle(), data, origin)?,
            "copy" => {
                let im = image::load_from_memory(&data).map_err(error)?.to_rgba8();
                arboard::Clipboard::new()
                    .and_then(|mut c| {
                        c.set_image(arboard::ImageData {
                            width: im.width() as usize,
                            height: im.height() as usize,
                            bytes: im.into_raw().into(),
                        })
                    })
                    .map_err(|_| {
                        tr(
                            &lang,
                            "图片未复制，请重试或保存 PNG",
                            "Could not copy image. Try again or save as PNG.",
                        )
                    })?
            }
            _ => return Err(tr(&lang, "未知输出", "Unknown output").into()),
        }
        Ok("ok".into())
    })
    .await
    .map_err(error)?
}
#[cfg(target_os = "macos")]
fn watch(a: &AppHandle) {
    static APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();
    extern "C" {
        fn watchSession(f: extern "C" fn(i32));
    }
    extern "C" fn changed(reason: i32) {
        let Some(a) = APP.get() else { return };
        for w in a
            .webview_windows()
            .into_values()
            .filter(|w| w.label().starts_with("pin") || w.label().starts_with("shot"))
        {
            if reason == 0 {
                let _ = w.eval("privacyPause()");
            } else {
                if w.current_monitor().ok().flatten().is_none() {
                    let _ = w.set_position(PhysicalPosition::new(0, 0));
                }
                let _ = w.eval("screenChanged()");
            }
        }
    }
    extern "C" fn on_shot_esc() {
        let Some(a) = APP.get() else { return };
        let shots = screens(a);
        if shots.is_empty() {
            return;
        }
        let labels: Vec<String> = shots.iter().map(|w| w.label().to_string()).collect();
        let preferred = a.state::<State>().active_shot.lock().unwrap().clone();
        if let Some(target_label) = pick_shot_label(preferred.as_deref(), &labels) {
            if let Some(target) = shots.into_iter().find(|w| w.label() == target_label) {
                let _ = target.eval("window.handleShotEscape?.()");
            }
        }
    }
    let _ = APP.set(a.clone());
    os::set_shot_esc_handler(on_shot_esc);
    unsafe { watchSession(changed) }
}
fn main() {
    tauri::Builder::default()
        .manage(State::default())
        .plugin(tauri_plugin_single_instance::init(|a, _, _| reopen(a)))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|a, _, e| {
                    if e.state == ShortcutState::Pressed {
                        start(a)
                    }
                })
                .build(),
        )
        .on_page_load(|w, p| {
            #[cfg(debug_assertions)]
            if std::env::var_os("ZYSHOT_SMOKE_DIR").is_some()
                && matches!(p.event(), tauri::webview::PageLoadEvent::Finished)
            {
                let _ = w.eval(include_str!("../tests/smoke.js"));
            }
            #[cfg(not(debug_assertions))]
            let _ = (w, p);
        })
        .invoke_handler(tauri::generate_handler![action, frame, output])
        .setup(|app| {
            let a = app.handle();
            let (lang, dock) = prefs_path(a)
                .map(|p| load_prefs(&p, os::system_lang()))
                .unwrap_or_else(|_| (os::system_lang().to_string(), true));
            {
                let s = a.state::<State>();
                *s.lang.lock().unwrap() = lang.clone();
                s.dock.store(dock, SeqCst);
            }
            #[cfg(target_os = "macos")]
            {
                if !dock {
                    os::set_dock(false, None);
                }
                watch(a);
                // No screen capture and no permission prompt. Never block menu setup.
                std::thread::spawn(|| {
                    let _ = os::ocr(include_bytes!("../assets/ocr-ready.png"));
                });
            }
            let item = |id: &str, text: &str| MenuItem::with_id(a, id, text, true, None::<&str>);
            let cap = item("capture", &capture_menu_text(&lang, ""))?;
            let paste = item("paste", tr(&lang, "贴图", "Pin Clipboard"))?;
            let settings = item("settings", tr(&lang, "设置", "Settings"))?;
            let quit = item(
                "quit",
                tr(&lang, "退出指影截图", "Quit ZyShot"),
            )?;
            let menu = Menu::with_items(a, &[&cap, &paste, &settings, &quit])?;
            *a.state::<State>().tray.lock().unwrap() = Some(TrayItems {
                capture: cap,
                paste,
                settings,
                quit,
            });
            app.on_menu_event(|a, e| menu_action(a, e.id().as_ref()));
            TrayIconBuilder::with_id("tray")
                .icon(a.default_window_icon().unwrap().clone())
                .menu(&menu)
                .show_menu_on_left_click(!cfg!(windows))
                .on_tray_icon_event(|t, e| {
                    if cfg!(windows)
                        && matches!(
                            e,
                            tauri::tray::TrayIconEvent::Click {
                                button: tauri::tray::MouseButton::Left,
                                button_state: tauri::tray::MouseButtonState::Up,
                                ..
                            }
                        )
                    {
                        start(t.app_handle())
                    }
                })
                .build(a)?;
            let k = cfg(a)
                .ok()
                .and_then(|p| std::fs::read_to_string(p).ok())
                .unwrap_or_else(|| "F3".into());
            let _ = bind(a, &k, false);
            sync_menus(a);
            Ok(())
        })
        .on_window_event(|w, e| match e {
            tauri::WindowEvent::CloseRequested { api, .. } if w.label() == "main" => {
                api.prevent_close();
                w.state::<State>().recording.store(false, SeqCst);
                let _ = w.hide();
            }
            tauri::WindowEvent::CloseRequested { api, .. } if w.label().starts_with("shot") => {
                api.prevent_close();
                if let Some(v) = w.get_webview_window(w.label()) {
                    let _ = v.eval("cancelShot()");
                }
            }
            tauri::WindowEvent::Moved(_) if w.label().starts_with("pin") => {
                if let Some(pin) = w.get_webview_window(w.label()) {
                    let _ = pin.eval("window.positionPinCopy?.()");
                }
            }
            tauri::WindowEvent::Destroyed => {
                if w.label().starts_with("pin") {
                    pin_copy::close(w.app_handle(), w.label());
                } else if w.label().starts_with("translation-pin") {
                    let _ = pin_copy::translation_event(w.label(), w.app_handle(), 0);
                } else if w.label().starts_with("shot") {
                    {
                        let state = w.state::<State>();
                        let mut active = state.active_shot.lock().unwrap();
                        if active.as_deref() == Some(w.label()) {
                            *active = None;
                        }
                    }
                    #[cfg(target_os = "macos")]
                    {
                        let labels: Vec<String> = screens(w.app_handle())
                            .into_iter()
                            .map(|other| other.label().to_string())
                            .collect();
                        if !has_other_shot(&labels, w.label()) {
                            os::end_shot();
                        }
                    }
                }
                w.state::<State>().images.lock().unwrap().remove(w.label());
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("无法启动指影截图")
        .run(|a, e| match e {
            tauri::RunEvent::ExitRequested {
                api, code: None, ..
            } => {
                api.prevent_exit();
                menu_action(a, "quit")
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => reopen(a),
            _ => {}
        });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn anchored_pin_resize_preserves_anchor() {
        // Center anchor: 400x300 at (300, 200) -> center (500, 350), double to 800x600 -> (100, 50)
        assert_eq!(
            anchored_pin_rect(300.0, 200.0, 400.0, 300.0, 800.0, 600.0, 0.5, 0.5),
            [100, 50, 800, 600]
        );
        // Top-left anchor: origin stays fixed
        assert_eq!(
            anchored_pin_rect(-1200.0, 150.0, 400.0, 300.0, 600.0, 450.0, 0.0, 0.0),
            [-1200, 150, 600, 450]
        );
        // Bottom-right anchor: right/bottom corner stays fixed
        assert_eq!(
            anchored_pin_rect(100.0, 100.0, 200.0, 100.0, 100.0, 50.0, 1.0, 1.0),
            [200, 150, 100, 50]
        );
    }
    #[test]
    fn original_pin_position() {
        assert_eq!(
            pin_rect([-1920, 0, 1920, 1080], [250, 340], 1200, 600),
            [-1670, 340, 1200, 600]
        );
        assert_eq!(
            pin_rect([0, 0, 2880, 1800], [420, 420], 880, 480),
            [420, 420, 880, 480]
        );
        assert_eq!(
            pin_rect([0, 0, 2880, 1800], [420, 420], 880, 2760),
            [420, 420, 440, 1380]
        );
    }
    #[test]
    fn key_rules() {
        for k in ["F3", "F12", "Ctrl+Shift+A", "Super+Alt+9"] {
            assert!(valid(k))
        }
        for k in ["F13", "A", "Ctrl", "Alt+F4", "Super+Q", ""] {
            assert!(!valid(k))
        }
    }
    #[test]
    fn atomic_round_trip() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("prefs");
        atomic(&p, b"F3").unwrap();
        atomic(&p, b"Ctrl+Shift+F8").unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "Ctrl+Shift+F8");
        assert!(atomic(&p.join("invalid"), b"F3").is_err());
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "Ctrl+Shift+F8");
    }
    #[test]
    fn prefs_defaults_and_round_trip() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("prefs.json");
        assert_eq!(load_prefs(&p, "zh"), ("zh".into(), true));
        assert_eq!(load_prefs(&p, "en"), ("en".into(), true));
        save_prefs(&p, "en", false).unwrap();
        assert_eq!(load_prefs(&p, "zh"), ("en".into(), false));
        save_prefs(&p, "zh", true).unwrap();
        assert_eq!(load_prefs(&p, "en"), ("zh".into(), true));
    }
    #[test]
    fn shot_selection_and_cleanup_helpers() {
        let two = vec!["shot0".to_string(), "shot1".to_string()];
        let one = vec!["shot0".to_string()];
        let empty: Vec<String> = vec![];
        assert_eq!(pick_shot_label(Some("shot0"), &two), Some("shot0"));
        assert_eq!(pick_shot_label(Some("shot9"), &two), Some("shot1"));
        assert_eq!(pick_shot_label(None, &one), Some("shot0"));
        assert_eq!(pick_shot_label(Some("shot0"), &empty), None);
        assert!(has_other_shot(&two, "shot1"));
        assert!(!has_other_shot(&one, "shot0"));
        assert!(!has_other_shot(&empty, "shot0"));
    }
    #[test]
    fn language_resolution() {
        assert_eq!(resolve_lang(None, "zh"), "zh");
        assert_eq!(resolve_lang(None, "en"), "en");
        assert_eq!(resolve_lang(Some("en"), "zh"), "en");
        assert_eq!(resolve_lang(Some("zh"), "en"), "zh");
        assert_eq!(resolve_lang(Some("fr"), "zh"), "zh");
        assert_eq!(resolve_lang(Some(""), "en"), "en");
    }
    #[test]
    fn vision_fixture() {
        let bytes = include_bytes!("../tests/order.png");
        #[cfg(target_os = "macos")]
        let s = os::ocr_in_fresh_process(bytes, std::time::Instant::now()).unwrap().unwrap();
        #[cfg(not(target_os = "macos"))]
        let s = os::ocr(bytes).unwrap();
        assert!(s.contains("20481"));
        #[cfg(target_os = "macos")]
        {
            let rows: Vec<Value> = serde_json::from_str(&s).unwrap();
            let row = rows
                .iter()
                .find(|r| r[0].as_str().is_some_and(|t| t.contains("20481")))
                .expect("order row missing");
            let text = row[0].as_str().unwrap();
            let glyphs = row[5].as_array().expect("per-char boxes missing");
            assert_eq!(glyphs.len(), text.chars().count());
            let mut prev_x = -1.0_f64;
            for (ch, g) in text.chars().zip(glyphs.iter()) {
                if ch.is_whitespace() {
                    continue;
                }
                let b = g.as_array().expect("glyph box missing");
                let x = b[0].as_f64().unwrap();
                let w = b[2].as_f64().unwrap();
                let h = b[3].as_f64().unwrap();
                assert!(w > 0.0 && h > 0.0);
                assert!(x >= prev_x - 0.002, "non-monotonic char x: {x} < {prev_x}");
                prev_x = x;
            }
        }
    }
}
