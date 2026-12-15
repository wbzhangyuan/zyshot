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
        let helper = dir.ancestors().nth(3).unwrap().join("zyshot-translate");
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
        cc::Build::new()
            .file("src/mac.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("capture");
        for f in [
            "Vision",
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
