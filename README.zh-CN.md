# 指影截图 / ZyShot

[English](README.md) | 简体中文

基于 Tauri 2 + Rust + Canvas 构建的轻量级跨平台桌面截图、贴图、本地 OCR 与离线英译中工具，支持 **macOS (Apple Silicon / Intel)** 与 **Windows (x64 / ARM64)**。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/wbzhangyuan/zyshot)](https://github.com/wbzhangyuan/zyshot/releases)

---

## 界面预览

### 截图选区、精准 OCR 选字与离线英译中

![指影截图选区与离线翻译演示](docs/images/demo-capture-translate.png)

### 清爽简洁的设置与本地翻译配置

![指影截图设置界面](docs/images/demo-settings.png)

---

## 核心功能

- **区域截图与快捷标注**：自定义全局快捷键一键截屏，支持矩形、椭圆、箭头、序号与文字标注，双击选区可快速复制并退出。
- **滚动长截图**：实时拼接滚动内容，在选区旁直接预览，减少滚动条与侧栏干扰。
- **桌面悬浮贴图**：将截图或剪贴板图片置顶悬浮在屏幕前方，支持滚轮缩放与右键菜单。
- **精准本地 OCR 选字**：直接在截图或贴图上像网页一样逐字符拖选并复制文字（macOS 使用系统 Vision 框架，Windows 使用系统 WinRT Media OCR）。
- **完全离线英译中**：
  - **本地词典**：内置基于 ECDICT 构建的离线词典，单词即选即查；
  - **句子 / 区域 / 整张贴图翻译**：macOS 26+ 调用本机 Apple Translation；Windows 支持按需下载本地翻译模型（Tencent HY-MT1.5 + llama.cpp）离线推理；
  - **本地隐私**：截图内容、识别文字与译文均在本机处理，不上传第三方云端服务器。

---

## 下载与安装

前往 [GitHub Releases](https://github.com/wbzhangyuan/zyshot/releases) 下载对应平台的预编译版本：

- **macOS (Apple Silicon / Intel, macOS 14.0+)**：按芯片下载 `ZyShot-*-macOS-arm64.dmg`（Apple Silicon）或 `ZyShot-*-macOS-x64.dmg`（Intel）镜像，将 `指影截图.app` 拖入「应用程序」即可。
  - 若首次打开时系统提示“无法验证开发者”或“应用已损坏”（未经过 Apple Developer 公证的开源安装包常见提示），可在终端运行以下命令后重新打开：
    ```bash
    xattr -cr /Applications/指影截图.app
    ```
  - 首次截屏需在「系统设置 → 隐私与安全性 → 屏幕与系统音频录制」中勾选允许指影截图。
- **Windows (x64 / ARM64, Windows 10/11)**：按架构下载 `ZyShot-Setup-*-x64.exe` 或 `ZyShot-Setup-*-arm64.exe` 安装程序，双击按向导安装即可（离线整句翻译需安装对应架构的 Microsoft Visual C++ 运行库）。

---

## 技术栈

- **桌面宿主与原生桥接**：Tauri 2、Rust（macOS 通过 Objective-C / Swift 调用 ScreenCaptureKit、Vision、Translation；Windows 通过 `windows-rs` 调用 GDI、WinRT OCR 与本地推理进程）
- **界面与画布编辑**：原生 HTML / CSS / JavaScript + HTML5 Canvas（零重型前端框架依赖）
- **系统要求**：
  - macOS：Apple Silicon 或 Intel，macOS 14.0+（整句本地翻译需 macOS 26+ 并下载系统英中翻译语言包）
  - Windows：Windows 10/11 x64 或 ARM64（本地整句翻译需 Microsoft Visual C++ 运行库）

---

## 本地开发与构建

### 环境依赖

- Rust 工具链（`cargo` / `rustc`）
- Node.js（运行单元测试）
- macOS：含 macOS 26 SDK 的 Xcode Command Line Tools（`swiftc`、`clang`、`codesign`）
- Windows：MSVC Build Tools + WebView2

### 运行测试

```bash
# Rust 单元测试
cargo test

# 前端核心与多语言单元测试
node --test tests/core.test.js tests/i18n.test.js tests/area.test.js tests/ocr.test.js tests/scroll.test.js
```

### 编译与打包

```bash
# 调试构建
cargo build

# 发布构建
cargo build --release

# macOS DMG 打包（支持 arm64 / x64，社区本地体验可用 --adhoc 临时签名）
python3 scripts/package-macos.py --arch arm64 --adhoc
python3 scripts/package-macos.py --arch x64 --adhoc

# Windows NSIS 安装包构建（支持 x64 / arm64）
npx @tauri-apps/cli@2 build --bundles nsis --target x86_64-pc-windows-msvc -- --locked
npx @tauri-apps/cli@2 build --bundles nsis --target aarch64-pc-windows-msvc -- --locked
```

> macOS 打包使用 CMake 或 uvx 构建 Tesseract 备用引擎，并内置英语和简体中文识别模型。首次构建会下载经校验的源码与模型，文字识别在本地完成。
>
> 若使用本机固定签名证书，可通过 `ZYSHOT_SIGN_CERT` 与 `ZYSHOT_SIGN_IDENTITY` 环境变量或 `~/Library/Application Support/io.github.wbzhangyuan.zyshot/signing.sha1` 指定签名身份。

---

## 开源许可与第三方声明

- 本项目源码以 **[MIT License](LICENSE)** 开源。
- 内置或按需下载的第三方组件遵循各自原始许可协议，详见 `assets/translation/` 目录：
  - **ECDICT**（本地英汉词典）：[assets/translation/ECDICT-LICENSE.txt](assets/translation/ECDICT-LICENSE.txt)
  - **Tencent HY-MT1.5**（Windows 可选离线翻译模型）：[assets/translation/HY-License.txt](assets/translation/HY-License.txt) 与 [assets/translation/Notice.txt](assets/translation/Notice.txt)
  - **llama.cpp**（Windows 可选本地推理运行库）：[assets/translation/llama-LICENSE.txt](assets/translation/llama-LICENSE.txt)
