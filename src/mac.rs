use std::{
    ffi::{c_char, c_void, CStr, CString},
    future::Future,
    io::{Read, Seek, SeekFrom, Write},
    path::PathBuf,
    pin::Pin,
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    task::{Context, Poll, Waker},
    time::{Duration, Instant},
};
extern "C" {
    fn capture(display: u32, region: *const i32, len: *mut usize) -> *mut u8;
    fn recognize(data: *const u8, n: usize, len: *mut usize, limit: i32) -> *mut u8;
    fn free(p: *mut c_void);
    fn chooseAsync(
        name: *const c_char,
        parent: *mut c_void,
        is_shot: bool,
        callback: extern "C" fn(*mut c_void, *const c_char),
        ctx: *mut c_void,
    );
    fn displayFor(x: i32, y: i32) -> u32;
    fn allowed() -> bool;
    fn permit() -> bool;
    fn prefersChinese() -> bool;
    fn setDockIcon(visible: bool, main_raw: *mut c_void);
    fn beginShotSession(main_raw: *mut c_void);
    fn focusShot(raw: *mut c_void);
    fn endShotSession();
    fn setShotEscHandler(handler: extern "C" fn());
    fn clearPrevApp();
    fn resizePin(raw: *mut c_void, width: f64, height: f64, anchor_x: f64, anchor_y: f64);
    fn startPinDrag(raw: *mut c_void, offset_x: f64, offset_y: f64);
}
pub fn system_lang() -> &'static str {
    if unsafe { prefersChinese() } {
        "zh"
    } else {
        "en"
    }
}
pub fn set_dock(visible: bool, main_raw: Option<*mut c_void>) {
    unsafe { setDockIcon(visible, main_raw.unwrap_or(std::ptr::null_mut())) }
}
pub fn begin_shot(main_raw: Option<*mut c_void>) {
    unsafe { beginShotSession(main_raw.unwrap_or(std::ptr::null_mut())) }
}
pub fn focus_shot(raw: *mut c_void) {
    unsafe { focusShot(raw) }
}
pub fn end_shot() {
    unsafe { endShotSession() }
}
pub fn set_shot_esc_handler(handler: extern "C" fn()) {
    unsafe { setShotEscHandler(handler) }
}
pub fn clear_prev_app() {
    unsafe { clearPrevApp() }
}
pub fn resize_pin(raw: *mut c_void, width: f64, height: f64, anchor_x: f64, anchor_y: f64) {
    unsafe { resizePin(raw, width, height, anchor_x, anchor_y) }
}
pub fn start_pin_drag(raw: *mut c_void, offset_x: f64, offset_y: f64) {
    unsafe { startPinDrag(raw, offset_x, offset_y) }
}
pub fn permission(request: bool) -> bool {
    unsafe {
        if request {
            permit()
        } else {
            allowed()
        }
    }
}
pub fn id(x: i32, y: i32) -> u32 {
    unsafe { displayFor(x, y) }
}
unsafe fn take(p: *mut u8, n: usize) -> Option<Vec<u8>> {
    if p.is_null() {
        return None;
    }
    let data = std::slice::from_raw_parts(p, n).to_vec();
    free(p.cast());
    Some(data)
}
pub fn grab(id: u32, _: [i32; 4]) -> Option<Vec<u8>> {
    let mut n = 0;
    unsafe { take(capture(id, std::ptr::null(), &mut n), n) }
}
pub fn grab_region(id: u32, _: [i32; 4], region: [i32; 4]) -> Option<Vec<u8>> {
    let mut n = 0;
    unsafe { take(capture(id, region.as_ptr(), &mut n), n) }
}
pub fn ocr(p: &[u8]) -> Option<String> {
    let started = Instant::now();
    let mut n = 0;
    let offline = tesseract_paths();
    // Allow the independent engine time to finish when Vision stalls.
    let limit = if offline.is_some() { 10 } else { 28 };
    let response = unsafe { take(recognize(p.as_ptr(), p.len(), &mut n, limit), n) };
    response
        .and_then(|data| String::from_utf8(data).ok())
        .or_else(|| {
            let offline = offline.and_then(|(engine, data)| {
                ocr_with_tesseract(p, started, engine, data).ok().flatten()
            });
            if offline.as_deref().is_some_and(|rows| rows != "[]") {
                return offline;
            }
            ocr_in_fresh_process(p, started).ok().flatten().or(offline)
        })
}

fn ocr_binary_dir() -> std::io::Result<PathBuf> {
    let binary = std::env::current_exe()?;
    let dir = binary
        .parent()
        .and_then(|dir| {
            if dir.ends_with("deps") {
                dir.parent()
            } else {
                Some(dir)
            }
        })
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::NotFound, "OCR helper directory"))?;
    Ok(dir.to_path_buf())
}

pub(crate) fn helper_path(name: &str) -> std::io::Result<PathBuf> {
    let bin = ocr_binary_dir()?;
    // Bundles carry their helpers next to the executable. A Cargo build
    // uses its build script's output directory, which may be on another path.
    if !bin.ends_with("Contents/MacOS") {
        if let Some(dir) = option_env!("ZYSHOT_DEV_HELPERS") {
            return Ok(PathBuf::from(dir).join(name));
        }
    }
    Ok(bin.join(name))
}

pub(crate) fn ocr_in_fresh_process(p: &[u8], started: Instant) -> std::io::Result<Option<String>> {
    run_ocr_process(Command::new(helper_path("zyshot-ocr")?), p, started)
}

fn tesseract_paths() -> Option<(PathBuf, PathBuf)> {
    let bin = ocr_binary_dir().ok()?;
    let engine = bin.join("zyshot-ocr-fallback");
    let models = bin.join("../Resources/ocr-fallback/tessdata");
    (engine.is_file() && models.is_dir()).then_some((engine, models))
}

fn ocr_with_tesseract(
    p: &[u8],
    started: Instant,
    engine: PathBuf,
    data: PathBuf,
) -> std::io::Result<Option<String>> {
    let image = image::load_from_memory(p)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?
        .into_rgb8();
    let (width, height) = image.dimensions();
    let mut ppm = Vec::with_capacity(image.as_raw().len() + 40);
    write!(&mut ppm, "P6\n{width} {height}\n255\n")?;
    ppm.extend_from_slice(image.as_raw());
    let layout = if height <= 160 && width >= height * 5 {
        "7"
    } else {
        "3"
    };
    let mut command = Command::new(engine);
    command
        .args(["stdin", "stdout", "--tessdata-dir"])
        .arg(data)
        .args(["-l", "eng+chi_sim", "--psm", layout, "tsv"])
        .stderr(Stdio::null());
    let Some(tsv) = run_ocr_process(command, &ppm, started)? else {
        return Ok(None);
    };
    Ok(Some(serde_json::to_string(&tesseract_rows(
        &tsv, width, height,
    ))?))
}

fn tesseract_rows(tsv: &str, width: u32, height: u32) -> Vec<serde_json::Value> {
    tsv.lines()
        .filter_map(|line| {
            let fields: Vec<_> = line.splitn(12, '\t').collect();
            let ["5", _, _, _, _, _, x, y, w, h, _, text] = fields.as_slice() else {
                return None;
            };
            let text = text.trim();
            let (x, y, w, h) = (
                x.parse::<u32>().ok()?,
                y.parse::<u32>().ok()?,
                w.parse::<u32>().ok()?,
                h.parse::<u32>().ok()?,
            );
            if text.is_empty() || w == 0 || h == 0 || x >= width || y >= height {
                return None;
            }
            Some(serde_json::json!([
                text,
                x as f64 / width as f64,
                y as f64 / height as f64,
                w.min(width - x) as f64 / width as f64,
                h.min(height - y) as f64 / height as f64,
            ]))
        })
        .collect()
}

fn run_ocr_process(
    mut command: Command,
    p: &[u8],
    started: Instant,
) -> std::io::Result<Option<String>> {
    const DEADLINE: Duration = Duration::from_secs(28);
    // Run one OCR helper at a time and share the original request deadline.
    static RECOVERY: Mutex<()> = Mutex::new(());
    let _slot = loop {
        if DEADLINE.saturating_sub(started.elapsed()) < Duration::from_secs(2) {
            return Ok(None);
        }
        match RECOVERY.try_lock() {
            Ok(slot) => break slot,
            Err(std::sync::TryLockError::Poisoned(err)) => break err.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => {
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    };

    // Anonymous files keep large inputs and results off bounded pipes and leave no path.
    let mut input = tempfile::tempfile()?;
    input.write_all(p)?;
    input.seek(SeekFrom::Start(0))?;
    let mut output = tempfile::tempfile()?;
    let mut child = command
        .stdin(Stdio::from(input))
        .stdout(Stdio::from(output.try_clone()?))
        .spawn()?;
    loop {
        if let Some(status) = child.try_wait()? {
            if !status.success() {
                return Ok(None);
            }
            output.seek(SeekFrom::Start(0))?;
            let mut result = String::new();
            output.read_to_string(&mut result)?;
            return Ok(Some(result));
        }
        if started.elapsed() >= DEADLINE {
            let _ = child.kill();
            let _ = child.wait();
            return Ok(None);
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}
struct OneShotState<T> {
    value: Option<T>,
    closed: bool,
    waker: Option<Waker>,
}
struct OneShotSender<T> {
    state: Arc<Mutex<OneShotState<T>>>,
    sent: bool,
}
impl<T> OneShotSender<T> {
    fn send(mut self, value: T) {
        self.sent = true;
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.value = Some(value);
        state.closed = true;
        if let Some(waker) = state.waker.take() {
            waker.wake();
        }
    }
}
impl<T> Drop for OneShotSender<T> {
    fn drop(&mut self) {
        if !self.sent {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            state.closed = true;
            if let Some(waker) = state.waker.take() {
                waker.wake();
            }
        }
    }
}
struct OneShotReceiver<T>(Arc<Mutex<OneShotState<T>>>);
impl<T> Future for OneShotReceiver<T> {
    type Output = Option<T>;
    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(value) = state.value.take() {
            Poll::Ready(Some(value))
        } else if state.closed {
            Poll::Ready(None)
        } else {
            state.waker = Some(cx.waker().clone());
            Poll::Pending
        }
    }
}
fn oneshot<T>() -> (OneShotSender<T>, OneShotReceiver<T>) {
    let state = Arc::new(Mutex::new(OneShotState {
        value: None,
        closed: false,
        waker: None,
    }));
    (
        OneShotSender {
            state: Arc::clone(&state),
            sent: false,
        },
        OneShotReceiver(state),
    )
}
extern "C" fn on_choose(ctx: *mut c_void, path: *const c_char) {
    if ctx.is_null() {
        return;
    }
    let tx = unsafe { Box::from_raw(ctx.cast::<OneShotSender<Option<PathBuf>>>()) };
    let selected = if path.is_null() {
        None
    } else {
        Some(PathBuf::from(
            unsafe { CStr::from_ptr(path) }
                .to_string_lossy()
                .into_owned(),
        ))
    };
    tx.send(selected);
}
pub async fn path(window: &tauri::WebviewWindow, name: &str, is_shot: bool) -> Option<PathBuf> {
    let name = CString::new(name).ok()?;
    let (tx, rx) = oneshot::<Option<PathBuf>>();
    let win = window.clone();
    let scheduled = window.run_on_main_thread(move || {
        let Ok(parent) = win.ns_window() else {
            return;
        };
        let ctx = Box::into_raw(Box::new(tx)).cast::<c_void>();
        unsafe { chooseAsync(name.as_ptr(), parent, is_shot, on_choose, ctx) };
    });
    if scheduled.is_err() {
        return None;
    }
    rx.await.flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tesseract_rows_keep_only_selectable_word_boxes() {
        let rows = tesseract_rows(
            "4\t1\t1\t1\t1\t0\t10\t20\t70\t20\t-1\t\n5\t1\t1\t1\t1\t1\t20\t10\t30\t15\t99\t你好\n5\t1\t1\t1\t1\t2\t80\t10\t35\t20\t99\tHello",
            100,
            50,
        );
        assert_eq!(
            rows,
            vec![
                serde_json::json!(["你好", 0.2, 0.2, 0.3, 0.3]),
                serde_json::json!(["Hello", 0.8, 0.2, 0.2, 0.4]),
            ]
        );
    }

    #[test]
    #[ignore = "requires the built offline OCR runtime"]
    fn independent_ocr_recovers_fixture() {
        let runtime = PathBuf::from(std::env::var_os("ZYSHOT_OCR_TEST_RUNTIME").unwrap());
        let result = ocr_with_tesseract(
            include_bytes!("../tests/order.png"),
            Instant::now(),
            runtime.join("bin/tesseract"),
            runtime.join("share/tessdata"),
        )
        .unwrap()
        .expect("independent OCR must return text");
        let rows: Vec<serde_json::Value> = serde_json::from_str(&result).unwrap();
        assert!(rows.iter().any(|row| {
            row[0].as_str().is_some_and(|s| s.contains("20481"))
                && row[3].as_f64().is_some_and(|w| w > 0.0)
                && row[4].as_f64().is_some_and(|h| h > 0.0)
        }));
    }

    #[test]
    fn oneshot_delivers_path_and_handles_cancel_or_drop() {
        tauri::async_runtime::block_on(async {
            let (tx, rx) = oneshot::<Option<PathBuf>>();
            let ctx = Box::into_raw(Box::new(tx)).cast::<c_void>();
            let sample = CString::new("/tmp/zyshot-test.png").unwrap();
            on_choose(ctx, sample.as_ptr());
            assert_eq!(rx.await.flatten(), Some(PathBuf::from("/tmp/zyshot-test.png")));

            let (tx, rx) = oneshot::<Option<PathBuf>>();
            let ctx = Box::into_raw(Box::new(tx)) as usize;
            std::thread::spawn(move || {
                on_choose(ctx as *mut c_void, std::ptr::null());
            });
            assert_eq!(rx.await.flatten(), None);

            let (tx, rx) = oneshot::<Option<PathBuf>>();
            drop(tx);
            assert_eq!(rx.await.flatten(), None);

            let (tx, rx) = oneshot::<Option<PathBuf>>();
            drop(rx);
            let ctx = Box::into_raw(Box::new(tx)).cast::<c_void>();
            on_choose(ctx, std::ptr::null());
        });
    }
}
