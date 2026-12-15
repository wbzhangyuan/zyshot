use std::{io::Cursor, path::PathBuf};
use windows::{
    core::{w, PWSTR},
    Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap},
    Media::Ocr::OcrEngine,
    Security::Cryptography::CryptographicBuffer,
    Win32::{Graphics::Gdi::*, UI::Controls::Dialogs::*},
};
#[link(name = "kernel32")]
extern "system" {
    fn GetUserDefaultUILanguage() -> u16;
}
pub fn system_lang() -> &'static str {
    if (unsafe { GetUserDefaultUILanguage() } & 0x03ff) == 0x04 {
        "zh"
    } else {
        "en"
    }
}
pub fn permission(_: bool) -> bool {
    true
}
pub fn id(_: i32, _: i32) -> u32 {
    0
}
pub fn grab(_: u32, [x, y, width, height]: [i32; 4]) -> Option<Vec<u8>> {
    let mut info = BITMAPINFO::default();
    info.bmiHeader = BITMAPINFOHEADER {
        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: width,
        biHeight: -height,
        biPlanes: 1,
        biBitCount: 32,
        ..Default::default()
    };
    let mut ptr = std::ptr::null_mut();
    let mut rgba = unsafe {
        let dc = GetDC(None);
        if dc.is_invalid() {
            return None;
        }
        let mem = CreateCompatibleDC(Some(dc));
        let bmp = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut ptr, None, 0);
        let result = bmp.ok().and_then(|bmp| {
            let old = SelectObject(mem, bmp.into());
            let ok = BitBlt(
                mem,
                0,
                0,
                width,
                height,
                Some(dc),
                x,
                y,
                SRCCOPY | CAPTUREBLT,
            )
            .is_ok();
            let _ = GdiFlush();
            let data = (ok && !ptr.is_null()).then(|| {
                std::slice::from_raw_parts(ptr.cast::<u8>(), width as usize * height as usize * 4)
                    .to_vec()
            });
            let _ = SelectObject(mem, old);
            let _ = DeleteObject(bmp.into());
            data
        });
        let _ = DeleteDC(mem);
        let _ = ReleaseDC(None, dc);
        result?
    };
    for p in rgba.chunks_exact_mut(4) {
        p.swap(0, 2);
        p[3] = 255;
    }
    let mut out = Cursor::new(vec![]);
    image::RgbaImage::from_raw(width as u32, height as u32, rgba)?
        .write_to(&mut out, image::ImageFormat::Png)
        .ok()?;
    Some(out.into_inner())
}
pub fn grab_region(id: u32, screen: [i32; 4], [x, y, w, h]: [i32; 4]) -> Option<Vec<u8>> {
    grab(id, [screen[0] + x, screen[1] + y, w, h])
}
pub fn path(name: &str) -> Option<PathBuf> {
    let mut buf = [0u16; 32768];
    for (a, b) in buf.iter_mut().zip(name.encode_utf16()) {
        *a = b
    }
    let mut dlg = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        lpstrFile: PWSTR(buf.as_mut_ptr()),
        nMaxFile: buf.len() as u32,
        lpstrFilter: w!("PNG\0*.png\0\0"),
        lpstrDefExt: w!("png"),
        Flags: OFN_OVERWRITEPROMPT | OFN_NOCHANGEDIR | OFN_PATHMUSTEXIST,
        ..Default::default()
    };
    if unsafe { GetSaveFileNameW(&mut dlg) }.as_bool() {
        Some(
            String::from_utf16(&buf[..buf.iter().position(|v| *v == 0)?])
                .ok()?
                .into(),
        )
    } else {
        None
    }
}
pub fn ocr(p: &[u8]) -> Option<String> {
    let mut img = image::load_from_memory(p).ok()?.to_rgba8();
    let (w, h) = img.dimensions();
    for px in img.pixels_mut() {
        px.0.swap(0, 2)
    }
    let buf = CryptographicBuffer::CreateFromByteArray(img.as_raw()).ok()?;
    let bitmap =
        SoftwareBitmap::CreateCopyFromBuffer(&buf, BitmapPixelFormat::Bgra8, w as i32, h as i32)
            .ok()?;
    let result = OcrEngine::TryCreateFromUserProfileLanguages()
        .ok()?
        .RecognizeAsync(&bitmap)
        .ok()?
        .get()
        .ok()?;
    let mut rows = vec![];
    for line in result.Lines().ok()? {
        for word in line.Words().ok()? {
            let r = word.BoundingRect().ok()?;
            rows.push(serde_json::json!([
                word.Text().ok()?.to_string(),
                r.X / w as f32,
                r.Y / h as f32,
                r.Width / w as f32,
                r.Height / h as f32
            ]));
        }
    }
    Some(serde_json::json!(rows).to_string())
}
