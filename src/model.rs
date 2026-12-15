// Windows offline resources. Only install() is allowed to initiate network access.
#![cfg_attr(not(windows), allow(dead_code))]
use crate::translation::execute;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
};
type Result<T> = std::result::Result<T, &'static str>;
const MODEL: &str = "HY-MT1.5-1.8B-Q4_K_M.gguf";
const URL:&str="https://huggingface.co/tencent/HY-MT1.5-1.8B-GGUF/resolve/265b2e615a7dc9b06c435dc878829ad99a512ba2/HY-MT1.5-1.8B-Q4_K_M.gguf";
const MODEL_HASH: &str = "4383ac0c3c8e476de98ff979c2a3f069f8c4fb385e7860cf2d28da896cc477c7";
#[cfg(all(windows, target_arch = "aarch64"))]
const RUNTIME:&str="https://github.com/ggml-org/llama.cpp/releases/download/b13171/llama-b13171-bin-win-cpu-arm64.zip";
#[cfg(not(all(windows, target_arch = "aarch64")))]
const RUNTIME:&str="https://github.com/ggml-org/llama.cpp/releases/download/b13171/llama-b13171-bin-win-cpu-x64.zip";
#[cfg(all(windows, target_arch = "aarch64"))]
const ZIP_HASH: &str = "ce9979d10ef19cda45ffcec16fe32ccb390ab25b3316ddf2ccf4246cbbd12c98";
#[cfg(not(all(windows, target_arch = "aarch64")))]
const ZIP_HASH: &str = "5d91f747a77f5418ba825ec7f6b7a51c31fdbada720a51ad6ba3c3982525fbef";
#[cfg(all(windows, target_arch = "aarch64"))]
const MANIFEST: &str = include_str!("../assets/translation/runtime-arm64.sha256");
#[cfg(not(all(windows, target_arch = "aarch64")))]
const MANIFEST: &str = include_str!("../assets/translation/runtime.sha256");
#[cfg(all(windows, target_arch = "aarch64"))]
const MARKER: &str = "hy-mt15-b13171-arm64.active";
#[cfg(not(all(windows, target_arch = "aarch64")))]
const MARKER: &str = "hy-mt15-b13171.active";
const SIZE: u64 = 1133080512;
#[cfg(all(windows, target_arch = "aarch64"))]
const ZIP_SIZE: u64 = 13681975;
#[cfg(not(all(windows, target_arch = "aarch64")))]
const ZIP_SIZE: u64 = 25741203;
static ACTIVE: AtomicBool = AtomicBool::new(false);
static RECEIVED: AtomicU64 = AtomicU64::new(0);
fn verify(path: &Path, hash: &str) -> Result<()> {
    let mut f = fs::File::open(path).map_err(|_| "modelMissing")?;
    let mut digest = Sha256::new();
    std::io::copy(&mut f, &mut digest).map_err(|_| "modelCorrupt")?;
    if format!("{:x}", digest.finalize()) != hash {
        return Err("modelCorrupt");
    }
    Ok(())
}
fn check(dir: &Path) -> Result<()> {
    for line in MANIFEST.lines() {
        let (hash, name) = line.split_once(' ').unwrap();
        verify(&dir.join(name), hash)?;
    }
    // Avoid hashing a gigabyte per selection. Always recheck the executable files,
    // and recheck the model on process start, path change or file modification.
    static VERIFIED: std::sync::Mutex<Option<(PathBuf, std::time::SystemTime)>> =
        std::sync::Mutex::new(None);
    let model = dir.join(MODEL);
    let meta = fs::metadata(&model).map_err(|_| "modelMissing")?;
    if meta.len() != SIZE {
        return Err("modelCorrupt");
    }
    let stamp = meta.modified().map_err(|_| "modelCorrupt")?;
    let mut cache = VERIFIED.lock().map_err(|_| "modelCorrupt")?;
    if !cache
        .as_ref()
        .is_some_and(|(p, t)| *p == model && *t == stamp)
    {
        verify(&model, MODEL_HASH)?;
        *cache = Some((model, stamp));
    }
    Ok(())
}
fn installed(root: &Path) -> Result<PathBuf> {
    let name = fs::read_to_string(root.join(MARKER)).map_err(|_| "modelMissing")?;
    if !name.starts_with("hy-") || !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-') {
        return Err("modelCorrupt");
    }
    let dir = root.join(name);
    check(&dir)?;
    Ok(dir)
}
pub fn state(root: &Path) -> Value {
    if ACTIVE.load(SeqCst) {
        let n = RECEIVED.load(SeqCst);
        return json!({"status":if n>=SIZE+ZIP_SIZE{"verifying"}else{"downloading"},"percent":n*100/(SIZE+ZIP_SIZE)});
    }
    json!({"status":installed(root).err().unwrap_or("ready")})
}
fn system(name: &str) -> Result<Command> {
    let base = std::env::var_os("SystemRoot").ok_or("downloadFailed")?;
    Ok(Command::new(
        PathBuf::from(base).join("System32").join(name),
    ))
}
fn fetch(url: &str, path: &Path, size: u64) -> Result<()> {
    use std::process::Stdio;
    let mut cmd = system("curl.exe")?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut out = fs::File::create_new(path).map_err(|_| "downloadFailed")?;
    let mut child = cmd
        .args([
            "-q",
            "-fsSL",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--connect-timeout",
            "20",
            "--max-time",
            "1800",
            "--speed-limit",
            "1024",
            "--speed-time",
            "45",
            url,
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| "downloadFailed")?;
    let mut pipe = child.stdout.take().unwrap();
    let mut remaining = size;
    let mut buf = [0u8; 65536];
    let result = (|| -> Result<()> {
        loop {
            let n = pipe.read(&mut buf).map_err(|_| "downloadFailed")?;
            if n == 0 {
                break;
            }
            remaining = remaining.checked_sub(n as u64).ok_or("modelCorrupt")?;
            out.write_all(&buf[..n]).map_err(|_| "downloadFailed")?;
            RECEIVED.fetch_add(n as u64, SeqCst);
        }
        if remaining != 0 {
            return Err("downloadFailed");
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = child.kill();
    }
    let status = child.wait().map_err(|_| "downloadFailed")?;
    result?;
    if !status.success() {
        return Err("downloadFailed");
    }
    Ok(())
}
pub fn install(root: &Path) -> Result<Value> {
    install_with(root, fetch)
}
fn install_with(root: &Path, fetch: impl Fn(&str, &Path, u64) -> Result<()>) -> Result<Value> {
    if ACTIVE.swap(true, SeqCst) {
        return Err("downloading");
    }
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            RECEIVED.store(0, SeqCst);
            ACTIVE.store(false, SeqCst)
        }
    }
    let _guard = Reset;
    if installed(root).is_err() {
        fs::create_dir_all(root).map_err(|_| "downloadFailed")?;
        let stage = tempfile::Builder::new()
            .prefix("hy-")
            .tempdir_in(root)
            .map_err(|_| "downloadFailed")?;
        let dir = stage.path();
        let tmp = tempfile::tempdir_in(root).map_err(|_| "downloadFailed")?;
        let archive = tmp.path().join("runtime.zip");
        fetch(RUNTIME, &archive, ZIP_SIZE)?;
        verify(&archive, ZIP_HASH)?;
        #[cfg(windows)]
        let mut tar = system("tar.exe")?;
        #[cfg(not(windows))]
        let mut tar = Command::new("/usr/bin/tar");
        tar.arg("-xf")
            .arg(archive)
            .arg("-C")
            .arg(dir)
            .args(MANIFEST.lines().map(|l| l.split_once(' ').unwrap().1));
        execute(tar, None, 90).map_err(|_| "downloadFailed")?;
        fetch(URL, &dir.join(MODEL), SIZE)?;
        check(dir)?;
        let mut marker = tempfile::NamedTempFile::new_in(root).map_err(|_| "downloadFailed")?;
        marker
            .write_all(dir.file_name().unwrap().as_encoded_bytes())
            .map_err(|_| "downloadFailed")?;
        marker
            .persist(root.join(MARKER))
            .map_err(|_| "downloadFailed")?;
        let _ = stage.keep();
    }
    Ok(json!({"status":"ready"}))
}
fn run(exe: &Path, model: &Path, text: &str) -> Result<String> {
    let mut prompt = tempfile::NamedTempFile::new().map_err(|_| "engineError")?;
    write!(prompt,"<｜hy_User｜>将以下文本翻译为简体中文，注意只需要输出翻译后的结果，不要额外解释：\n\n{}<｜hy_Assistant｜>",text.replace("<｜","< ｜")).map_err(|_|"engineError")?;
    let prompt = prompt.into_temp_path();
    let mut cmd = Command::new(exe);
    cmd.current_dir(exe.parent().unwrap())
        .arg("-m")
        .arg(model)
        .arg("-f")
        .arg(&prompt)
        .args([
            "--no-escape",
            "--no-display-prompt",
            "--no-conversation",
            "--no-warmup",
            "--simple-io",
            "--color",
            "off",
            "--temp",
            "0",
            "--ctx-size",
            "4096",
            "--n-predict",
            "1500",
            "--no-context-shift",
        ]);
    let output = execute(cmd, None, 120).map_err(|e| {
        if e == "engineError" {
            "modelRuntime"
        } else {
            e
        }
    })?;
    Ok(output.trim_end_matches("[end of text]").trim().to_owned())
}
pub fn infer(root: &Path, text: &str) -> Result<String> {
    let dir = installed(root)?;
    run(&dir.join("llama-completion.exe"), &dir.join(MODEL), text)
}
#[cfg(test)]
mod tests {
    use super::*;
    // State is shared across all app windows. Keep simulated installs isolated.
    static TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    #[test]
    fn offline_state() {
        let _lock = TEST_LOCK.lock().unwrap();
        let r = tempfile::tempdir().unwrap();
        let root = r.path();
        assert_eq!(state(root)["status"], "modelMissing");
        assert_eq!(infer(root, "Test"), Err("modelMissing"));
        assert_eq!(fs::read_dir(root).unwrap().count(), 0);
        fs::write(root.join(MARKER), "hy-../bad").unwrap();
        assert_eq!(state(root)["status"], "modelCorrupt");
        assert_eq!(verify(&root.join(MARKER), MODEL_HASH), Err("modelCorrupt"));
    }
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires local fixtures"]
    fn downloaded_assets() {
        let _lock = TEST_LOCK.lock().unwrap();
        let b = PathBuf::from(std::env::var_os("BENCH").unwrap());
        let e = PathBuf::from(std::env::var_os("EV").unwrap());
        let test_dir = tempfile::tempdir().unwrap();
        let root = test_dir.path().join("测试 安装");
        let partial = install_with(&root, |_, target, _| {
            fs::write(target, b"partial").unwrap();
            Ok(())
        });
        assert_eq!(partial, Err("modelCorrupt"));
        assert!(!root.join(MARKER).exists());
        let result = install_with(&root, |url, target, size| {
            let file = if url == RUNTIME {
                e.join("win.zip")
            } else {
                assert_eq!(url, URL);
                b.join(MODEL)
            };
            assert_eq!(fs::metadata(&file).unwrap().len(), size);
            fs::copy(file, target).unwrap();
            Ok(())
        })
        .unwrap();
        assert_eq!(result["status"], "ready");
        let dir = installed(&root).unwrap();
        assert_eq!(state(&root)["status"], "ready");
        install_with(&root, |_, _, _| panic!("unnecessary redownload")).unwrap();
        let text = run(
            &b.join("llama-b13171/llama-completion"),
            &dir.join(MODEL),
            "Please sign in to continue.",
        )
        .unwrap();
        assert!(text.contains("登录") && !text.contains("[end"), "{text}");
    }
}
