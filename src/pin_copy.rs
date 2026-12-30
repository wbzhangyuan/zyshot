use super::{error, Builder, Result, Window};
use tauri::Manager;

fn label(pin: &str) -> String {
    format!("copy-{pin}")
}

pub fn prepare(pin: &Window) -> Result<()> {
    prepare_panel(pin, label(pin.label()), None)
}

fn prepare_panel(pin: &Window, name: String, text: Option<&str>) -> Result<()> {
    if pin.get_webview_window(&name).is_some() {
        return Ok(());
    }
    let builder = Builder::new(
        pin.app_handle(),
        &name,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("")
    .inner_size(if text.is_some() { 336. } else { 32. }, 32.)
    .decorations(false)
    .resizable(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false)
    .focused(false)
    .focusable(text.is_some())
    .accept_first_mouse(true)
    .disable_drag_drop_handler();
    let builder = if let Some(text) = text {
        builder.initialization_script(format!("window.pinSource = {};", serde_json::json!(text)))
    } else {
        builder
    };
    #[cfg(windows)]
    let builder = builder.owner(pin).map_err(error)?;
    let bar = builder.build().map_err(error)?;
    if pin.get_webview_window(pin.label()).is_none() {
        bar.destroy().map_err(error)?;
    }
    Ok(())
}

// The button never receives OCR data. Its owner resolves the current selection.
pub fn notify(bar: &Window, op: &str) -> Result<()> {
    if let Some(owner) = bar.label().strip_prefix("copy-") {
        if let Some(pin) = bar.get_webview_window(owner) {
            return pin
                .eval(match op {
                    "copy_ready" => "window.pinCopyReady()",
                    "translate_selected" => "window.pinMenuAction('toolTranslate')",
                    _ => "window.pinMenuAction('toolTextCopy')",
                })
                .map_err(error);
        }
        bar.destroy().map_err(error)?;
    }
    Ok(())
}

// A separate child for each translation keeps late results and resize events
// from a previous selection from affecting the next one.
fn translation_label(pin: &str, id: u32) -> String {
    format!("translation-{pin}-{id}")
}

pub fn open_translation(pin: &Window, id: u32, text: &str) -> Result<()> {
    prepare_panel(pin, translation_label(pin.label(), id), Some(text))
}

pub fn translation_event(child: &str, app: &tauri::AppHandle, height: u32) -> Result<()> {
    if let Some((owner, id)) = child
        .strip_prefix("translation-")
        .and_then(|s| s.split_once('-'))
    {
        if let (Some(pin), Ok(id)) = (app.get_webview_window(owner), id.parse::<u32>()) {
            pin.eval(format!("window.pinTranslationSize({id},{height})"))
                .map_err(error)?;
        }
    }
    Ok(())
}

pub fn position_translation(
    pin: &Window,
    id: u32,
    anchor: Option<(f64, f64, f64, u32)>,
) -> Result<()> {
    let Some(panel) = pin.get_webview_window(&translation_label(pin.label(), id)) else {
        return Ok(());
    };
    let Some((right, top, bottom, height)) = anchor else {
        return panel.destroy().map_err(error);
    };
    place(
        pin,
        &panel,
        right,
        top,
        bottom,
        336.,
        height.clamp(32, 360) as f64,
        false,
    )
}

pub fn close(app: &tauri::AppHandle, pin: &str) {
    let prefix = format!("translation-{pin}-");
    for (name, panel) in app.webview_windows() {
        if name.starts_with(&prefix) {
            let _ = panel.destroy();
        }
    }
    if let Some(bar) = app.get_webview_window(&label(pin)) {
        let _ = bar.destroy();
    }
}

pub fn position(pin: &Window, anchor: Option<(f64, f64, f64, bool)>) -> Result<()> {
    let Some(bar) = pin.get_webview_window(&label(pin.label())) else {
        return Ok(());
    };
    let Some((right, top, bottom, english)) = anchor else {
        return bar.hide().map_err(error);
    };
    // 26 pt per icon, a 4 pt gap and a 3 pt frame on each side.
    let width = if english { 62. } else { 32. };
    bar.eval("window.pinPanelStatus('')").map_err(error)?;
    bar.set_ignore_cursor_events(false).map_err(error)?;
    place(pin, &bar, right, top, bottom, width, 32., false)
}

pub fn position_notice(pin: &Window, message: &str, width: u32) -> Result<()> {
    let Some(bar) = pin.get_webview_window(&label(pin.label())) else {
        return Ok(());
    };
    let width = width.clamp(100, 320) as f64;
    let height =
        pin.inner_size().map_err(error)?.height as f64 / pin.scale_factor().map_err(error)?;
    bar.eval(format!(
        "window.pinPanelStatus({})",
        serde_json::json!(message)
    ))
    .map_err(error)?;
    bar.set_ignore_cursor_events(true).map_err(error)?;
    place(pin, &bar, width, 0., height, width, 24., true)
}

fn place(
    pin: &Window,
    bar: &Window,
    right: f64,
    top: f64,
    bottom: f64,
    width: f64,
    height: f64,
    outside: bool,
) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn showPinPanel(
                parent: *mut std::ffi::c_void,
                panel: *mut std::ffi::c_void,
                right: f64,
                top: f64,
                bottom: f64,
                width: f64,
                height: f64,
                outside: bool,
            );
        }
        unsafe {
            showPinPanel(
                pin.ns_window().map_err(error)?,
                bar.ns_window().map_err(error)?,
                right,
                top,
                bottom,
                width,
                height,
                outside,
            )
        }
    }
    #[cfg(windows)]
    {
        let origin = pin.inner_position().map_err(error)?;
        let scale = pin.scale_factor().map_err(error)?;
        let x = origin.x as f64 + right * scale;
        let y = origin.y as f64 + bottom * scale;
        let monitor = pin
            .monitor_from_point(x, y)
            .map_err(error)?
            .or(pin.current_monitor().map_err(error)?);
        let Some(monitor) = monitor else {
            return bar.hide().map_err(error);
        };
        let area = monitor.work_area();
        let left = area.position.x as f64;
        let upper = area.position.y as f64;
        let dpi = monitor.scale_factor();
        let height = (height * dpi).round().min(area.size.height as f64);
        let width = (width * dpi).round().min(area.size.width as f64);
        let gap = 6. * dpi;
        let max_y = upper + area.size.height as f64 - height;
        let below = y + gap;
        let above = origin.y as f64 + top * scale - gap - height;
        if outside && below > max_y && above < upper {
            return bar.hide().map_err(error);
        }
        let x = (x - width).clamp(left, (left + area.size.width as f64 - width).max(left));
        let y = (if below <= max_y { below } else { above }).clamp(upper, max_y.max(upper));
        bar.set_position(tauri::PhysicalPosition::new(
            x.round() as i32,
            y.round() as i32,
        ))
        .map_err(error)?;
        bar.set_size(tauri::PhysicalSize::new(width as u32, height as u32))
            .map_err(error)?;
        bar.show().map_err(error)?;
    }
    Ok(())
}
