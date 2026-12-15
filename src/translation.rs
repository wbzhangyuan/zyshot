use flate2::read::ZlibDecoder;
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    path::Path,
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
type Result<T> = std::result::Result<T, &'static str>;
static BUSY: AtomicBool = AtomicBool::new(false);
const DATA: &[u8] = include_bytes!("../assets/translation/ecdict.bin");
const LICENSE: &str = include_str!("../assets/translation/ECDICT-LICENSE.txt");

pub fn notices() -> String {
    #[cfg(windows)]
    return [
        include_str!("../assets/translation/Notice.txt"),
        include_str!("../assets/translation/HY-License.txt"),
        include_str!("../assets/translation/llama-LICENSE.txt"),
        LICENSE,
    ]
    .join("\n\n");
    #[cfg(not(windows))]
    LICENSE.into()
}

fn terminology(w: &str) -> Option<&'static str> {
    include_str!("../assets/translation/software.tsv")
        .lines()
        .find_map(|s| {
            let (k, v) = s.split_once('\t')?;
            (k == w).then_some(v)
        })
}

fn lookup(word: &str) -> Option<Value> {
    let w = word.to_ascii_lowercase();
    let b = w.as_bytes();
    if !b.first()?.is_ascii_lowercase()
        || !b
            .iter()
            .all(|c| c.is_ascii_lowercase() || matches!(c, b'-' | b'\''))
    {
        return None;
    }
    let idx = (b[0] - b'a') as usize * 27
        + b.get(1)
            .filter(|x| x.is_ascii_lowercase())
            .map_or(0, |x| (x - 96) as usize);
    let offset = |i: usize| {
        703 * 4 + u32::from_le_bytes(DATA[i * 4..i * 4 + 4].try_into().unwrap()) as usize
    };
    let mut part = String::new();
    ZlibDecoder::new(&DATA[offset(idx)..offset(idx + 1)])
        .read_to_string(&mut part)
        .ok()?;
    let row = part.lines().find_map(|row| {
        let (key, rest) = row.split_once('\t')?;
        if key != w {
            return None;
        }
        rest.split_once('\t')
    });
    let term = terminology(&w);
    if row.is_none() && term.is_none() {
        return None;
    }
    let (phonetic, raw) = row.unwrap_or_default();
    let mut defs = Vec::new();
    if let Some(t) = term {
        defs.push(t)
    }
    defs.extend(
        raw.split("\\n")
            .map(str::trim)
            .filter(|s| !s.is_empty() && Some(*s) != term),
    );
    Some(json!({"dictionary":true,"phonetic":phonetic,"text":defs.join("\n")}))
}

// Both engines are one-shot child processes. Capture stdout only. No text in logs or argv.
pub(crate) fn execute(mut cmd: Command, input: Option<&str>, timeout: u64) -> Result<String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut p = cmd
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "engineError")?;
    let mut pipe = p.stdout.take().unwrap();
    let reader = std::thread::spawn(move || {
        let mut out = String::new();
        pipe.read_to_string(&mut out).map(|_| out)
    });
    if let Some(s) = input {
        if p.stdin.take().unwrap().write_all(s.as_bytes()).is_err() {
            let _ = p.kill();
            let _ = p.wait();
            return Err("engineError");
        }
    }
    let start = Instant::now();
    let status = loop {
        match p.try_wait() {
            Ok(Some(code)) => break code,
            Ok(None) if start.elapsed() < Duration::from_secs(timeout) => {
                std::thread::sleep(Duration::from_millis(10))
            }
            _ => {
                let _ = p.kill();
                let _ = p.wait();
                return Err("translateTimeout");
            }
        }
    };
    match status.code() {
        Some(0) => reader
            .join()
            .map_err(|_| "engineError")?
            .map(|s| s.trim().to_owned())
            .map_err(|_| "engineError"),
        #[cfg(target_os = "macos")]
        Some(10) => Err("macOld"),
        #[cfg(target_os = "macos")]
        Some(11) => Err("macMissing"),
        _ => Err("engineError"),
    }
}

#[cfg(target_os = "macos")]
fn apple_command() -> Result<Command> {
    let exe = std::env::current_exe().map_err(|_| "engineError")?;
    let mut dir = exe.parent().ok_or("engineError")?;
    if cfg!(test) && dir.ends_with("deps") {
        dir = dir.parent().unwrap()
    }
    Ok(Command::new(dir.join("zyshot-translate")))
}

#[cfg(target_os = "macos")]
fn apple(text: Option<&str>) -> Result<String> {
    let mut cmd = apple_command()?;
    if text.is_none() {
        cmd.arg("--status");
    }
    execute(cmd, text, 30)
}
pub fn state(_path: &Path) -> Value {
    #[cfg(target_os = "macos")]
    return json!({"status":apple(None).err().unwrap_or("ready")});
    #[cfg(windows)]
    crate::model::state(_path)
}
pub fn translate(_path: &Path, input: &str) -> Result<Value> {
    if input.len() > 16000 {
        return Err("translateLong");
    }
    let text = input.split_whitespace().collect::<Vec<_>>().join(" ");
    if !text.bytes().any(|b| b.is_ascii_alphabetic()) {
        return Err("selectEnglish");
    }
    if text.chars().count() > 1200 {
        return Err("translateLong");
    }
    let word = text.trim_matches(|c: char| !c.is_alphanumeric());
    if let Some(definition) = lookup(word) {
        return Ok(definition);
    }
    let _guard = EngineGuard::acquire()?;
    #[cfg(target_os = "macos")]
    let out = apple(Some(&text))?;
    #[cfg(windows)]
    let out = crate::model::infer(_path, &text)?;
    if out.is_empty() {
        return Err("engineError");
    }
    Ok(json!({"dictionary":false,"text":out}))
}

struct EngineGuard;
impl EngineGuard {
    fn acquire() -> Result<Self> {
        if BUSY.swap(true, Ordering::SeqCst) {
            Err("translateBusy")
        } else {
            Ok(Self)
        }
    }
}
impl Drop for EngineGuard {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst)
    }
}

// One session per group instead of starting a new helper for every line.
#[cfg(target_os = "macos")]
fn lines(_path: &Path, inputs: &[&str]) -> Result<Vec<Option<String>>> {
    let mut cmd = apple_command()?;
    cmd.arg("--lines");
    let data = serde_json::to_string(inputs).map_err(|_| "engineError")?;
    let out = execute(cmd, Some(&data), 30)?;
    serde_json::from_str(&out).map_err(|_| "engineError")
}

#[cfg(windows)]
fn lines(path: &Path, inputs: &[&str]) -> Result<Vec<Option<String>>> {
    inputs
        .iter()
        .map(|text| crate::model::infer(path, text).map(Some))
        .collect()
}

pub fn area(path: &Path, inputs: Vec<String>) -> Result<Value> {
    if inputs.len() > 16 || inputs.iter().any(|s| s.chars().count() > 1200) {
        return Err("translateLong");
    }
    let mut result = vec![Value::Null; inputs.len()];
    let mut pending = Vec::new();
    for (i, s) in inputs.iter().enumerate() {
        if !s.bytes().any(|b| b.is_ascii_alphabetic()) {
            continue;
        }
        if let Some(term) = terminology(&s.to_ascii_lowercase()) {
            result[i] = json!({"text":term.split('，').next()});
        } else {
            pending.push((i, s.as_str()));
        }
    }
    if !pending.is_empty() {
        let _guard = EngineGuard::acquire()?;
        let translated = lines(path, &pending.iter().map(|(_, s)| *s).collect::<Vec<_>>());
        for (index, (i, s)) in pending.iter().enumerate() {
            let output = translated
                .as_ref()
                .ok()
                .and_then(|r| r.get(index))
                .and_then(Option::as_deref);
            result[*i] =
                if let Some(text) = output.filter(|v| !v.trim().is_empty() && v.trim() != *s) {
                    json!({"text":text})
                } else if let Some(entry) = lookup(s) {
                    entry
                } else {
                    json!({"error":translated.as_ref().err().copied().unwrap_or("engineError")})
                };
        }
    }
    Ok(Value::Array(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn offline_words() {
        for (w, t) in [
            ("Copy", "复制"),
            ("paste", "粘贴"),
            ("login", "登录"),
            ("charge", "充电"),
            ("sign-in", "登录"),
            ("children", "孩子"),
            ("apple", "苹果"),
            ("running", "跑"),
            ("API", "应用程序"),
            ("Export.", "导出"),
        ] {
            let d = translate(Path::new(""), w).unwrap();
            assert_eq!(d["dictionary"], true);
            assert!(d["text"].as_str().unwrap().contains(t), "{w}");
        }
        assert!(lookup("two words").is_none());
        assert_eq!(translate(Path::new(""), "中文 2048"), Err("selectEnglish"));
        assert_eq!(
            translate(Path::new(""), &"a".repeat(1201)),
            Err("translateLong")
        );
    }
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "needs installed Apple languages"]
    fn installed_apple() {
        let results = area(
            Path::new(""),
            vec![
                "Copy".into(),
                "Please sign in to continue".into(),
                "The meeting was called off".into(),
            ],
        )
        .unwrap();
        assert_eq!(results[0]["text"], "复制");
        assert!(
            results[1]["text"].as_str().unwrap().contains("登录"),
            "{results}"
        );
        assert!(
            results[2]["text"].as_str().unwrap().contains("取消"),
            "{results}"
        );
        let v = translate(Path::new(""), "Please sign in\nto continue.").unwrap();
        assert!(v["text"].as_str().unwrap().contains("登录"), "{v}");
    }
}
