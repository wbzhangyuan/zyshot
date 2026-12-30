fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").unwrap() == "macos" {
        println!("cargo:rerun-if-changed=src/translate.swift");
        let swift_arch = match std::env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
            "aarch64" => "arm64",
            "x86_64" => "x86_64",
            other => panic!("unsupported macOS target arch: {other}"),
        };
        let swift_target = format!("{swift_arch}-apple-macos14.0");
        let dir = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        let profile_dir = dir
            .ancestors()
            .find(|p| p.file_name().is_some_and(|n| n == "build"))
            .and_then(|p| p.parent())
            .expect("resolve cargo profile dir from OUT_DIR");
        let helper = profile_dir.join("zyshot-translate");
        assert!(std::process::Command::new("swiftc")
            .args([
                "-parse-as-library",
                "-target",
                &swift_target,
                "-O",
                "src/translate.swift",
                "-o"
            ])
            .arg(helper)
            .status()
            .expect("swiftc")
            .success());
        println!("cargo:rerun-if-changed=src/mac.m");
        println!("cargo:rerun-if-changed=src/ocr.m");
        let mut native = cc::Build::new();
        native
            .file("src/mac.m")
            .file("src/ocr.m")
            .flag("-fobjc-arc")
            .flag("-fblocks");
        assert!(native
            .get_compiler()
            .to_command()
            .args([
                "-fobjc-arc",
                "-fblocks",
                "-DZYSHOT_OCR_HELPER",
                "-framework",
                "Foundation",
                "-framework",
                "Vision",
                "-framework",
                "CoreML",
                "-framework",
                "CoreGraphics",
                "src/ocr.m",
                "-o",
            ])
            .arg(profile_dir.join("zyshot-ocr"))
            .status()
            .expect("build OCR helper")
            .success());
        native.compile("capture");
        for f in [
            "Vision",
            "CoreML",
            "ScreenCaptureKit",
            "AppKit",
            "CoreGraphics",
            "ImageIO",
        ] {
            println!("cargo:rustc-link-lib=framework={f}");
        }
    }
    tauri_build::build()
}
