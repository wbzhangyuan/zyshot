use std::{
    ffi::{c_char, c_void, CStr, CString},
    path::PathBuf,
};
extern "C" {
    fn capture(display: u32, region: *const i32, len: *mut usize) -> *mut u8;
    fn recognize(data: *const u8, n: usize, len: *mut usize) -> *mut u8;
    fn free(p: *mut c_void);
    fn choose(name: *const c_char) -> *mut c_char;
    fn displayFor(x: i32, y: i32) -> u32;
    fn allowed() -> bool;
    fn permit() -> bool;
    fn prefersChinese() -> bool;
    fn setDockIcon(visible: bool, main_raw: *mut c_void);
    fn beginShotSession(main_raw: *mut c_void);
    fn focusShot(raw: *mut c_void);
    fn endShotSession();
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
    let mut n = 0;
    unsafe { String::from_utf8(take(recognize(p.as_ptr(), p.len(), &mut n), n)?).ok() }
}
pub fn path(name: &str) -> Option<PathBuf> {
    let name = CString::new(name).ok()?;
    unsafe {
        let p = choose(name.as_ptr());
        if p.is_null() {
            return None;
        }
        let s = CStr::from_ptr(p).to_string_lossy().into_owned();
        free(p.cast());
        Some(s.into())
    }
}
