use std::path::Path;

const MAX_INPUT: u64 = 32 * 1024 * 1024;
const MAX_PDF: u64 = 64 * 1024 * 1024;
const PROFILE: &str = include_str!("office_preview.xcu");

#[tauri::command]
pub async fn office_preview(file_path: String) -> Result<tauri::ipc::Response, String> {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let permit = SLOTS.acquire().await.map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        convert(Path::new(&file_path))
            .map(tauri::ipc::Response::new)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(not(target_os = "macos"))]
fn convert(_: &Path) -> anyhow::Result<Vec<u8>> {
    anyhow::bail!("unavailable")
}

#[cfg(target_os = "macos")]
fn convert(path: &Path) -> anyhow::Result<Vec<u8>> {
    use anyhow::{bail, ensure};
    use std::fs;
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    ensure!(
        matches!(ext.as_str(), "docx" | "odt" | "doc") && path.is_absolute() && path.is_file(),
        "invalid"
    );
    let source = fs::File::open(path)?;
    ensure!(
        source.metadata()?.is_file() && source.metadata()?.len() <= MAX_INPUT,
        "size"
    );
    let mut bytes = Vec::new();
    source.take(MAX_INPUT + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 <= MAX_INPUT, "size");
    let valid = match ext.as_str() {
        "doc" => bytes.starts_with(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"),
        _ => {
            let entry: &[u8] = if ext == "odt" {
                b"content.xml"
            } else {
                b"word/document.xml"
            };
            bytes.starts_with(b"PK\x03\x04")
                && bytes.windows(entry.len()).any(|w| w == entry)
                && bytes
                    .windows(4)
                    .rev()
                    .take(65558)
                    .any(|w| w == b"PK\x05\x06")
        }
    };
    ensure!(valid, "invalid");
    let office = Path::new("/Applications/LibreOffice.app/Contents/MacOS/soffice");
    ensure!(office.is_file(), "unavailable");
    let temp = tempfile::tempdir()?;
    let dir = temp.path().canonicalize()?;
    let profile = dir.join("profile");
    fs::create_dir_all(profile.join("user"))?;
    fs::write(profile.join("user/registrymodifications.xcu"), PROFILE)?;
    let url = url::Url::from_directory_path(&profile).map_err(|_| anyhow::anyhow!("profile"))?;
    let input = dir.join(format!("input.{ext}"));
    fs::write(&input, bytes)?;
    let pdf = dir.join("input.pdf");
    // Keep local IPC for LibreOffice's private instance but deny outbound IP connections.
    let mut child = Command::new("/usr/bin/sandbox-exec")
        .args([
            "-p",
            r#"(version 1)(allow default)(deny network-outbound (remote ip "*:*"))"#,
        ])
        .arg(office)
        .arg(format!("-env:UserInstallation={url}"))
        .args([
            "--headless",
            "--norestore",
            "--nodefault",
            "--nofirststartwizard",
            "--convert-to",
            "pdf:writer_pdf_Export",
            "--outdir",
        ])
        .arg(&dir)
        .arg(input)
        .current_dir(&dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                ensure!(status.success(), "invalid");
                break;
            }
            Ok(None)
                if started.elapsed() < Duration::from_secs(30)
                    && !pdf.metadata().is_ok_and(|m| m.len() > MAX_PDF) =>
            {
                std::thread::sleep(Duration::from_millis(80))
            }
            result => {
                let _ = child.kill();
                let _ = child.wait();
                result?;
                bail!("limit");
            }
        }
    }
    let mut output = Vec::new();
    fs::File::open(pdf)?
        .take(MAX_PDF + 1)
        .read_to_end(&mut output)?;
    ensure!(output.len() as u64 <= MAX_PDF, "limit");
    ensure!(output.starts_with(b"%PDF-"), "invalid");
    Ok(output)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn rejects_invalid_or_oversized_documents_without_text_fallback() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        for ext in ["doc", "docx", "odt"] {
            let path = dir.path().join(format!("test.{ext}"));
            fs::write(&path, b"PK\x03\x04broken")?;
            assert_eq!(convert(&path).unwrap_err().to_string(), "invalid");
            let name = path.to_str().unwrap();
            assert!(matches!(
                crate::fc::read_file(name).code,
                crate::fc::FileResultCode::InvalidText
            ));
            assert!(!matches!(
                crate::fc::write_file(name, "draft").code,
                crate::fc::FileResultCode::Success
            ));
            assert_eq!(fs::read(&path)?, b"PK\x03\x04broken");
            fs::OpenOptions::new()
                .write(true)
                .open(&path)?
                .set_len(MAX_INPUT + 1)?;
            assert_eq!(convert(&path).unwrap_err().to_string(), "size");
        }
        Ok(())
    }
}
