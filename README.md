# ZyShot (指影截图)

English | [简体中文](README.zh-CN.md)

A lightweight, local-first desktop screenshot, screen pinning, native OCR text selection, and offline English-to-Chinese translation tool for **macOS (Apple Silicon & Intel)** and **Windows (x64 & ARM64)**, built with Tauri 2, Rust, and HTML5 Canvas.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/wbzhangyuan/zyshot)](https://github.com/wbzhangyuan/zyshot/releases)

---

## Preview

### Region capture, character-level OCR selection, and offline EN → ZH translation

![ZyShot capture, OCR selection, and offline translation](docs/images/demo-capture-translate.png)

### Clean settings and local translation configuration

![ZyShot settings window](docs/images/demo-settings.png)

---

## Key Features

- **Fast region capture & annotation**: Global shortcut capture with rectangle, ellipse, arrow, numbered badge, and text annotations, plus double-click quick copy.
- **Scrolling capture**: Real-time stitching with a live preview right next to the selection area, filtering out scrollbars and static sidebars.
- **Always-on-top pinned screenshots**: Pin captures or clipboard images above your workspace with smooth scroll-wheel zooming and context menus.
- **Character-level local OCR selection**: Drag to select and copy text directly from screenshots or pinned images down to a single character (powered by Apple Vision on macOS and WinRT Media OCR on Windows).
- **100% offline English → Chinese translation**:
  - **Built-in dictionary**: Instant offline word lookup powered by ECDICT.
  - **Sentence, region & full-pin translation**: Uses native Apple Translation on macOS 26+, and an optional on-demand local model (Tencent HY-MT1.5 + llama.cpp) on Windows.
  - **Privacy first**: Captures, OCR text, and translations stay completely on your machine without uploading images to remote servers.

---

## Download & Installation

Download prebuilt binaries from [GitHub Releases](https://github.com/wbzhangyuan/zyshot/releases):

- **macOS (Apple Silicon & Intel, macOS 14.0+)**: Download `ZyShot-*-macOS-arm64.dmg` (Apple Silicon) or `ZyShot-*-macOS-x64.dmg` (Intel) and drag `指影截图.app` into `/Applications`.
  - If macOS warns that the app cannot be verified (unsigned/unnotarized open-source build), clear the quarantine attribute and reopen:
    ```bash
    xattr -cr /Applications/指影截图.app
    ```
  - On first capture, grant Screen Recording permission under **System Settings → Privacy & Security → Screen & System Audio Recording**.
- **Windows (x64 & ARM64, Windows 10/11)**: Download `ZyShot-Setup-*-x64.exe` or `ZyShot-Setup-*-arm64.exe` and run the installer (offline sentence translation requires the matching Microsoft Visual C++ Redistributable).

---

## Tech Stack

- **Desktop host & native bridges**: Tauri 2, Rust (Objective-C / Swift bindings for ScreenCaptureKit, Vision, and Apple Translation on macOS; `windows-rs` for GDI, WinRT OCR, and local inference on Windows).
- **UI & canvas editor**: Plain HTML, CSS, JavaScript, and HTML5 Canvas with zero heavy frontend frameworks.
- **System requirements**:
  - macOS: Apple Silicon or Intel, macOS 14.0+ (sentence translation requires macOS 26+ with English & Simplified Chinese system translation languages downloaded).
  - Windows: Windows 10/11 x64 or ARM64 (offline sentence translation requires the Microsoft Visual C++ Redistributable).

---

## Development & Building

### Prerequisites

- Rust toolchain (`cargo` / `rustc`)
- Node.js (for frontend unit tests)
- macOS: Xcode Command Line Tools with macOS 26 SDK (`swiftc`, `clang`, `codesign`)
- Windows: MSVC Build Tools + WebView2

### Run Tests

```bash
# Rust unit tests
cargo test

# Frontend core & i18n unit tests
node --test tests/core.test.js tests/i18n.test.js tests/area.test.js tests/ocr.test.js tests/scroll.test.js
```

### Build & Package

```bash
# Debug build
cargo build

# Release build
cargo build --release

# macOS DMG package (arm64 or x64, ad-hoc signed for local/community builds)
python3 scripts/package-macos.py --arch arm64 --adhoc
python3 scripts/package-macos.py --arch x64 --adhoc

# Windows NSIS installer (x64 or arm64)
npx @tauri-apps/cli@2 build --bundles nsis --target x86_64-pc-windows-msvc -- --locked
npx @tauri-apps/cli@2 build --bundles nsis --target aarch64-pc-windows-msvc -- --locked
```

> macOS packaging builds an offline Tesseract fallback with CMake or uvx and bundles English and Simplified Chinese models. The first build downloads checksum-verified sources and models. OCR runs locally.
>
> To package with a persistent local signing certificate on macOS, set `ZYSHOT_SIGN_CERT` and `ZYSHOT_SIGN_IDENTITY` or place your certificate SHA-1 fingerprint in `~/Library/Application Support/io.github.wbzhangyuan.zyshot/signing.sha1`.

---

## License & Third-Party Notices

- Source code is licensed under the **[MIT License](LICENSE)**.
- Bundled or on-demand third-party components are subject to their respective licenses under `assets/translation/`:
  - **ECDICT** (built-in English-Chinese dictionary): [assets/translation/ECDICT-LICENSE.txt](assets/translation/ECDICT-LICENSE.txt)
  - **Tencent HY-MT1.5** (optional offline translation model on Windows): [assets/translation/HY-License.txt](assets/translation/HY-License.txt) and [assets/translation/Notice.txt](assets/translation/Notice.txt)
  - **llama.cpp** (optional local inference runtime on Windows): [assets/translation/llama-LICENSE.txt](assets/translation/llama-LICENSE.txt)
