use anyhow::Result as AnyResult;
use chrono::{DateTime, Local};
use mdviewy_utils::is_supported_file_name;
use natural_sort_rs::Natural;
use serde::{Deserialize, Serialize};
use std::fs;
use std::future::Future;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;

use crate::task_system::error::SystemError;

const SKIPPED_DIRECTORY_NAMES: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    ".cache",
    ".next",
    ".nuxt",
    ".parcel-cache",
    ".pytest_cache",
    ".turbo",
    ".venv",
    "__pycache__",
    "build",
    "coverage",
    "dist",
    "node_modules",
    "target",
    "venv",
];
const MAX_DIRECTORY_ENTRIES: usize = 25_000;
const MAX_DIRECTORY_DEPTH: usize = 48;

fn should_skip_directory(name: &str) -> bool {
    SKIPPED_DIRECTORY_NAMES.contains(&name)
}

// #[warn(dead_code)]
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct FileInfo {
    name: String,
    kind: String,
    path: String,
    children: Option<Vec<FileInfo>>,
    ext: String,
}

#[derive(Serialize, Deserialize)]
pub struct Post {
    title: String,
    created: String,
    link: String,
    description: String,
    content: String,
    author: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub enum FileResultCode {
    Success = 0,
    NotFound = -1,
    PermissionDenied = -2,
    InvalidPath = -3,
    TooLarge = -4,
    InvalidText = -5,
    Conflict = -6,
    UnknownError = -99,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct FileResult {
    pub code: FileResultCode,
    pub content: String,
}

pub fn read_directory(dir_path: &str) -> Result<Vec<FileInfo>, FileResultCode> {
    read_directory_report(dir_path).map(|(files, _)| files)
}

fn read_directory_report(dir_path: &str) -> Result<(Vec<FileInfo>, bool), FileResultCode> {
    let mut visited = 0;
    let mut partial = false;
    let files = read_directory_limited(
        Path::new(dir_path),
        0,
        &mut visited,
        MAX_DIRECTORY_ENTRIES,
        MAX_DIRECTORY_DEPTH,
        &mut partial,
    )?;
    Ok((files, partial))
}

/// Walks a workspace tree within a budget.
///
/// Hitting the budget truncates the walk instead of failing the whole open:
/// a large folder (Documents, a home directory) still opens, it just stops
/// descending once the budget is spent. Only unreadable roots return an error.
fn read_directory_limited(
    new_path: &Path,
    depth: usize,
    visited: &mut usize,
    max_entries: usize,
    max_depth: usize,
    partial: &mut bool,
) -> Result<Vec<FileInfo>, FileResultCode> {
    // 同步版本保留，作为兼容性接口
    if depth > max_depth {
        *partial = true;
        return Ok(Vec::new());
    }
    let paths = match fs::read_dir(new_path) {
        Ok(paths) => paths,
        Err(e) => {
            return match e.kind() {
                std::io::ErrorKind::NotFound => Err(FileResultCode::NotFound),
                std::io::ErrorKind::PermissionDenied => Err(FileResultCode::PermissionDenied),
                _ => Err(FileResultCode::UnknownError),
            };
        }
    };

    let mut files: Vec<FileInfo> = Vec::new();

    for path in paths {
        *visited += 1;
        if *visited > max_entries {
            *partial = true;
            break;
        }

        let path_unwrap = match path {
            Ok(p) => p,
            Err(_) => continue,
        };

        let file_type = match path_unwrap.file_type() {
            Ok(file_type) => file_type,
            Err(_) => continue,
        };

        let mut kind = String::from("file");
        let mut children: Option<Vec<FileInfo>> = None;

        let filename = match path_unwrap.file_name().into_string() {
            Ok(str) => str,
            Err(_) => continue,
        };

        let file_path = new_path.join(filename.clone());
        if file_type.is_dir() && should_skip_directory(&filename) {
            continue;
        }

        let ext = file_path.extension();
        let file_ext = match ext {
            Some(ext) => ext.to_str().unwrap_or("").to_string(),
            None => String::from(""),
        };

        if file_type.is_dir() {
            kind = String::from("dir");
            children = read_directory_limited(
                &file_path,
                depth + 1,
                visited,
                max_entries,
                max_depth,
                partial,
            )
            .map_err(|_| *partial = true)
            .ok();
        }

        let new_file_info = FileInfo {
            name: filename,
            kind,
            path: file_path.to_str().unwrap_or("").to_string(),
            children,
            ext: file_ext,
        };

        if is_supported_file_name(&new_file_info.name) || file_type.is_dir() {
            files.push(new_file_info);
        }
    }

    sort_files_by_kind_and_name(&mut files);
    Ok(files)
}

// 新增异步版本，使用task_system
pub fn read_directory_async(
    dir_path: String,
) -> impl Future<Output = Result<Vec<FileInfo>, SystemError>> {
    use crate::task_system::{
        error::SystemError,
        system::System,
        task::{ExecStatus, Interrupter, Task, TaskId, TaskOutput},
    };
    use async_trait::async_trait;
    use thiserror::Error;

    #[derive(Debug, Error)]
    enum ReadDirError {
        #[error("File error: {0:?}")]
        FileError(FileResultCode),
        #[error("System error: {0}")]
        SystemError(#[from] SystemError),
    }

    #[derive(Debug)]
    struct ReadDirectoryTask {
        id: TaskId,
        dir_path: String,
    }

    impl ReadDirectoryTask {
        fn new(dir_path: String) -> Self {
            Self {
                id: TaskId::new_v4(),
                dir_path,
            }
        }
    }

    #[async_trait]
    impl Task<ReadDirError> for ReadDirectoryTask {
        fn id(&self) -> TaskId {
            self.id
        }

        fn with_priority(&self) -> bool {
            // 文件读取任务通常需要优先处理
            true
        }

        async fn run(&mut self, _interrupter: &Interrupter) -> Result<ExecStatus, ReadDirError> {
            // 执行实际的目录读取操作
            match read_directory(&self.dir_path) {
                Ok(files) => Ok(ExecStatus::Done(TaskOutput::Out(Box::new(files)))),
                Err(e) => Err(ReadDirError::FileError(e)),
            }
        }
    }

    async move {
        // 创建任务系统实例
        let system = System::<ReadDirError>::new();

        // 创建目录读取任务并分发
        let task = ReadDirectoryTask::new(dir_path);
        let handle = system
            .dispatch(task)
            .await
            .map_err(|_| SystemError::TaskAborted(TaskId::nil()))?;

        // 等待任务完成并处理结果
        match handle.await {
            Ok(crate::task_system::task::TaskStatus::Done((_, TaskOutput::Out(out)))) => {
                // 将AnyTaskOutput转换回Vec<FileInfo>
                let files = out
                    .downcast::<Vec<FileInfo>>()
                    .map_err(|_| SystemError::TaskAborted(TaskId::nil()))?;
                Ok(*files)
            }
            Ok(crate::task_system::task::TaskStatus::Done((_, TaskOutput::Empty))) => {
                Ok(Vec::new())
            }
            Ok(crate::task_system::task::TaskStatus::Error(ReadDirError::FileError(_fc))) => {
                // 使用TaskJoin替代不存在的TaskFailed
                Err(SystemError::TaskJoin(TaskId::nil()))
            }
            Ok(crate::task_system::task::TaskStatus::Error(ReadDirError::SystemError(e))) => Err(e),
            Ok(crate::task_system::task::TaskStatus::Canceled) => {
                Err(SystemError::TaskAborted(TaskId::nil()))
            }
            Ok(crate::task_system::task::TaskStatus::ForcedAbortion) => {
                Err(SystemError::TaskAborted(TaskId::nil()))
            }
            Ok(crate::task_system::task::TaskStatus::Shutdown(_)) => {
                Err(SystemError::TaskAborted(TaskId::nil()))
            }
            Err(e) => Err(e),
        }
    }
}

pub fn sort_files_by_kind_and_name(files: &mut [FileInfo]) {
    use std::cmp::Ordering;

    files.sort_by(|a, b| {
        // 1. 首先按类型排序（文件夹优先）
        if a.kind != b.kind {
            return if a.kind == "dir" {
                Ordering::Less
            } else {
                Ordering::Greater
            };
        }

        if Natural::str(a.name.clone()) < Natural::str(b.name.clone()) {
            Ordering::Less
        } else if Natural::str(a.name.clone()) > Natural::str(b.name.clone()) {
            Ordering::Greater
        } else {
            Ordering::Equal
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn exec_on_open_blocks_by_extension_case_insensitively() {
        for name in [
            "/a/run.command",
            "/a/X.APP",
            "/a/i.pkg",
            "/a/s.ps1",
            "/a/b.Jar",
        ] {
            assert!(is_exec_on_open(Path::new(name)), "{name}");
        }
        for name in ["/a/n.md", "/a/build.sh", "/a/app", "/a/p.pdf", "/a/noext"] {
            assert!(!is_exec_on_open(Path::new(name)), "{name}");
        }
    }

    #[test]
    fn open_target_must_be_absolute_existing_and_not_executable() {
        let tmp = tempfile::tempdir().unwrap();
        let note = tmp.path().join("note.md");
        fs::write(&note, "# n").unwrap();
        let tool = tmp.path().join("tool.command");
        fs::write(&tool, "#!/bin/sh").unwrap();

        assert!(checked_open_target(note.to_str().unwrap()).is_ok());
        assert!(checked_open_target("relative/note.md").is_err());
        assert!(checked_open_target(tmp.path().join("missing.md").to_str().unwrap()).is_err());
        assert!(checked_open_target(tool.to_str().unwrap())
            .unwrap_err()
            .contains("would execute"));
    }

    #[cfg(unix)]
    #[test]
    fn open_target_blocks_a_symlink_that_points_at_an_executable() {
        let tmp = tempfile::tempdir().unwrap();
        let tool = tmp.path().join("evil.command");
        fs::write(&tool, "#!/bin/sh").unwrap();
        let link = tmp.path().join("harmless.txt");
        std::os::unix::fs::symlink(&tool, &link).unwrap();

        assert!(checked_open_target(link.to_str().unwrap()).is_err());
    }

    #[test]
    fn read_directory_prunes_vendor_and_build_dirs() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::create_dir(root.join("docs")).unwrap();
        fs::write(root.join("docs").join("guide.md"), "# Guide").unwrap();
        fs::create_dir(root.join("node_modules")).unwrap();
        fs::write(root.join("node_modules").join("hidden.md"), "# Hidden").unwrap();
        fs::create_dir(root.join("target")).unwrap();
        fs::write(root.join("target").join("build.md"), "# Build").unwrap();

        let files = read_directory(root.to_str().unwrap()).unwrap();
        let names: Vec<_> = files.iter().map(|file| file.name.as_str()).collect();

        assert_eq!(names, vec!["docs"]);
        assert_eq!(
            files[0]
                .children
                .as_ref()
                .unwrap()
                .iter()
                .map(|file| file.name.as_str())
                .collect::<Vec<_>>(),
            vec!["guide.md"]
        );
    }

    #[test]
    fn read_directory_truncates_at_entry_budget_instead_of_failing() {
        let tmp = tempfile::tempdir().unwrap();
        for index in 0..5 {
            fs::write(tmp.path().join(format!("{index}.md")), "# Test").unwrap();
        }

        let mut visited = 0;
        let mut partial = false;
        let files =
            read_directory_limited(tmp.path(), 0, &mut visited, 3, 8, &mut partial).unwrap();
        assert!(partial);

        assert_eq!(files.len(), 3);
    }

    #[test]
    fn read_directory_truncates_at_depth_budget_instead_of_failing() {
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir_all(tmp.path().join("a").join("b")).unwrap();
        fs::write(tmp.path().join("a").join("top.md"), "# Top").unwrap();

        let mut visited = 0;
        let mut partial = false;
        let files =
            read_directory_limited(tmp.path(), 0, &mut visited, 100, 1, &mut partial).unwrap();
        assert!(partial);

        let a = files.iter().find(|file| file.name == "a").unwrap();
        let a_children = a.children.as_ref().unwrap();
        let b = a_children.iter().find(|file| file.name == "b").unwrap();

        // Depth 1 still lists `a`'s entries; everything below stops empty.
        assert!(a_children.iter().any(|file| file.name == "top.md"));
        assert_eq!(b.children.as_ref().map(Vec::len), Some(0));
    }

    #[test]
    fn read_directory_opens_a_folder_larger_than_the_budget() {
        let tmp = tempfile::tempdir().unwrap();
        for index in 0..40 {
            fs::write(tmp.path().join(format!("{index}.md")), "# Test").unwrap();
        }

        let files = read_directory(tmp.path().to_str().unwrap()).unwrap();

        assert_eq!(files.len(), 40);
    }

    #[test]
    fn text_reader_decodes_and_preserves_unicode_boms_on_save() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notes.txt");
        let file_path = path.to_str().unwrap();
        let utf16 = |text: &str, little_endian: bool| {
            let bom = if little_endian {
                [0xff, 0xfe]
            } else {
                [0xfe, 0xff]
            };
            bom.into_iter()
                .chain(text.encode_utf16().flat_map(|unit| {
                    if little_endian {
                        unit.to_le_bytes()
                    } else {
                        unit.to_be_bytes()
                    }
                }))
                .collect::<Vec<_>>()
        };
        let utf8_bom = |text: &str| [b"\xef\xbb\xbf", text.as_bytes()].concat();
        let text = "Grüße 🎉\r\n第二行";
        let edited = "Änderung 🌍";
        for (original, expected) in [
            (text.as_bytes().to_vec(), edited.as_bytes().to_vec()),
            (utf8_bom(text), utf8_bom(edited)),
            (utf16(text, true), utf16(edited, true)),
            (utf16(text, false), utf16(edited, false)),
            (Vec::new(), edited.as_bytes().to_vec()),
        ] {
            fs::write(&path, &original).unwrap();
            let result = read_file(file_path);
            assert!(
                matches!(result.code, FileResultCode::Success),
                "{}",
                result.content
            );
            assert_eq!(result.content, if original.is_empty() { "" } else { text });
            assert!(matches!(
                write_file(file_path, edited).code,
                FileResultCode::Success
            ));
            assert_eq!(fs::read(&path).unwrap(), expected);
        }
    }

    #[test]
    fn text_reader_rejects_binary_invalid_encodings_and_oversized_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("data.txt");
        let file_path = path.to_str().unwrap();
        assert!(matches!(
            read_file(file_path).code,
            FileResultCode::NotFound
        ));
        assert!(matches!(
            read_file(dir.path().to_str().unwrap()).code,
            FileResultCode::InvalidPath
        ));
        for bytes in [
            b"abc\0def".as_slice(),
            b"\xff",
            b"\xff\xfeA",
            b"\xfe\xff\xd8\x00",
            b"\x10\x02",
        ] {
            fs::write(&path, bytes).unwrap();
            let result = read_file(file_path);
            assert!(
                !matches!(result.code, FileResultCode::Success),
                "accepted {bytes:?}"
            );
            assert!(result.content.contains("text"));
        }
        fs::File::create(&path)
            .unwrap()
            .set_len(MAX_TEXT_FILE_BYTES + 1)
            .unwrap();
        assert!(matches!(
            read_file(file_path).code,
            FileResultCode::TooLarge
        ));
    }

    #[test]
    fn windowed_and_tail_reader_handle_giant_logs_and_utf8_boundaries() {
        let dir = tempfile::tempdir().unwrap();
        let utf8_path = dir.path().join("unicode.log");
        let sample = "Grüße 🎉 line-1\nÄnderung 🌍 line-2\n";
        fs::write(&utf8_path, sample).unwrap();
        // Start right inside a multi-byte UTF-8 character ('ü' starts at byte 2)
        let win = read_file_window(utf8_path.to_str().unwrap(), 3, 12);
        assert!(
            matches!(win.code, FileResultCode::Success),
            "{}",
            win.content
        );
        assert!(win.has_more);
        assert!(!win.content.is_empty());

        // Giant sparse log (> 200 MiB) with real log lines at the tail: O(1) seek
        let giant_path = dir.path().join("giant.log");
        let tail_line = "[2026-12-10] INFO giant log tail verified\n";
        let giant_offset: u64 = 200 * 1024 * 1024;
        {
            let mut f = fs::File::create(&giant_path).unwrap();
            f.seek(SeekFrom::Start(giant_offset)).unwrap();
            f.write_all(tail_line.as_bytes()).unwrap();
        }
        let tail = read_file_tail(giant_path.to_str().unwrap(), tail_line.len());
        assert!(
            matches!(tail.code, FileResultCode::Success),
            "{}",
            tail.content
        );
        assert_eq!(tail.content, tail_line);
        assert_eq!(tail.total_bytes, giant_offset + tail_line.len() as u64);
        assert!(!tail.has_more);
    }

    #[cfg(unix)]
    #[test]
    fn write_file_preserves_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target.txt");
        let link = dir.path().join("link.txt");
        fs::write(&target, b"old").unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(matches!(
            write_file(link.to_str().unwrap(), "new").code,
            FileResultCode::Success
        ));
        assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
        assert_eq!(fs::read(&target).unwrap(), b"new");
    }

    // Driven by TextEditor.recovery.test.tsx. Never use an incoming path on disk.
    #[tokio::test]
    #[ignore = "requires the mounted editor's synthetic IPC payload"]
    async fn native_save_fixture() {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Request {
            file_path: String,
            content: String,
            expected_content: Option<String>,
            create_only: Option<bool>,
        }
        let request: Request =
            serde_json::from_str(&std::env::var("MDMASTER_TEST_IPC").unwrap()).unwrap();
        assert_eq!(request.file_path, "/synthetic/note.txt");
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.txt");
        let save = || {
            cmd::write_file(
                path.to_str().unwrap().to_owned(),
                request.content.clone(),
                request.expected_content.clone(),
                request.create_only,
            )
        };
        // Same edit and command must succeed on the unchanged document. A
        // blanket refusal or a read-only fixture cannot satisfy this check.
        fs::write(&path, b"first\r\n").unwrap();
        assert!(matches!(save().await.code, FileResultCode::Success));
        let control = fs::read(&path).unwrap();
        assert_eq!(control, request.content.as_bytes());
        fs::write(&path, "extern 🐚\r\n").unwrap();
        let before = fs::read(&path).unwrap();
        let result = save().await;
        let after = fs::read(&path).unwrap();
        println!(
            "SAVE_RESULT={}",
            serde_json::json!({
                "code": result.code, "before": before, "after": after, "control": control,
            })
        );
    }

    #[test]
    fn guarded_save_keeps_external_edits_and_deletions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.md");
        let name = path.to_str().unwrap();
        fs::write(&path, "other").unwrap();
        let result = write_with_snapshot(name, "mine", Some("prior"));
        assert!(!matches!(result.code, FileResultCode::Success));
        assert!(matches!(result.code, FileResultCode::Conflict));
        assert_eq!(fs::read_to_string(&path).unwrap(), "other");
        fs::remove_file(&path).unwrap();
        let deleted = write_with_snapshot(name, "mine", Some("other"));
        assert!(matches!(deleted.code, FileResultCode::Conflict));
        assert!(!path.exists());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn guarded_copy_never_replaces_existing_targets() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("original.txt");
        let copy = dir.path().join("copy.txt");
        fs::write(&original, b"external change").unwrap();
        let save = |path: &Path| write_new_copy(path, "mine").code;
        assert!(matches!(save(&original), FileResultCode::Conflict));
        #[cfg(unix)]
        {
            let alias = dir.path().join("alias.txt");
            std::os::unix::fs::symlink(&original, &alias).unwrap();
            assert!(matches!(save(&alias), FileResultCode::Conflict));
            assert!(alias.is_symlink());
        }
        assert_eq!(fs::read(&original).unwrap(), b"external change");
        assert!(matches!(save(&copy), FileResultCode::Success));
        assert!(matches!(save(&copy), FileResultCode::Conflict));
        let result = write_with_snapshot(copy.to_str().unwrap(), "next", Some("mine"));
        assert!(matches!(result.code, FileResultCode::Success));
        assert_eq!(fs::read(&copy).unwrap(), b"next");
    }

    #[test]
    fn guarded_save_compares_decoded_text_and_preserves_utf16() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.md");
        let name = path.to_str().unwrap();
        fs::write(&path, [0xff, 0xfe, b'x', 0, 13, 0, 10, 0]).unwrap();
        let save = |old, new| write_with_snapshot(name, new, Some(old)).code;
        assert!(matches!(save("x\n", "z"), FileResultCode::Conflict));
        assert!(matches!(save("x\r\n", "y"), FileResultCode::Success));
        assert!(matches!(save("y", "z"), FileResultCode::Success));
        assert_eq!(fs::read(&path).unwrap(), [0xff, 0xfe, b'z', 0]);
    }

    #[test]
    fn write_file_replaces_existing_content_atomically() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("note.md");
        fs::write(&path, "old").unwrap();

        let result = write_file(path.to_str().unwrap(), "new content");

        assert!(matches!(result.code, FileResultCode::Success));
        assert_eq!(fs::read_to_string(path).unwrap(), "new content");
    }
}

pub fn files_to_json(files: Vec<FileInfo>) -> FileResult {
    match serde_json::to_string(&files) {
        Ok(content) => FileResult {
            code: FileResultCode::Success,
            content,
        },
        Err(e) => FileResult {
            code: FileResultCode::UnknownError,
            content: format!("Failed to serialize files: {}", e),
        },
    }
}

/// Direct full-file editable loads stay below 128 MiB; giant logs and files
/// beyond this threshold use `read_file_window` / `read_file_tail` for O(1)
/// seek-based streaming without loading the entire file into RAM.
const MAX_TEXT_FILE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_WINDOW_BYTES: usize = 16 * 1024 * 1024;
const DEFAULT_WINDOW_BYTES: usize = 2 * 1024 * 1024;

#[derive(Serialize, Deserialize, Debug)]
pub struct FileWindowResult {
    pub code: FileResultCode,
    pub content: String,
    pub offset: u64,
    pub bytes_read: u64,
    pub total_bytes: u64,
    pub has_more: bool,
}

#[derive(Clone, Copy)]
enum TextBom {
    Utf8,
    Utf16Le,
    Utf16Be,
}

impl TextBom {
    fn detect(bytes: &[u8]) -> Option<Self> {
        [Self::Utf8, Self::Utf16Le, Self::Utf16Be]
            .into_iter()
            .find(|bom| bytes.starts_with(bom.bytes()))
    }

    fn bytes(self) -> &'static [u8] {
        match self {
            Self::Utf8 => b"\xef\xbb\xbf",
            Self::Utf16Le => b"\xff\xfe",
            Self::Utf16Be => b"\xfe\xff",
        }
    }
}

fn decode_text(bytes: Vec<u8>) -> Option<String> {
    let content = match TextBom::detect(&bytes) {
        Some(bom @ (TextBom::Utf16Le | TextBom::Utf16Be)) => {
            let (units, remainder) = bytes[bom.bytes().len()..].as_chunks::<2>();
            if !remainder.is_empty() {
                return None;
            }
            let endian = match bom {
                TextBom::Utf16Le => u16::from_le_bytes,
                _ => u16::from_be_bytes,
            };
            char::decode_utf16(units.iter().copied().map(endian))
                .collect::<Result<String, _>>()
                .ok()?
        }
        Some(TextBom::Utf8) => String::from_utf8(bytes.into_iter().skip(3).collect()).ok()?,
        None => String::from_utf8(bytes).ok()?,
    };
    // Strict decoding alone accepts ASCII control bytes in binary files. Allow
    // tabs, line breaks, page breaks and ESC (e.g. colorized shell logs).
    (!content
        .bytes()
        .any(|b| matches!(b, 0..=8 | 14..=26 | 28..=31 | 127)))
    .then_some(content)
}

fn file_io_error(action: &str, error: io::Error) -> FileResult {
    let code = match error.kind() {
        io::ErrorKind::NotFound => FileResultCode::NotFound,
        io::ErrorKind::PermissionDenied => FileResultCode::PermissionDenied,
        _ => FileResultCode::UnknownError,
    };
    FileResult {
        code,
        content: format!("Failed to {action} file: {error}"),
    }
}

fn office_document(path: &Path) -> bool {
    path.to_str()
        .is_some_and(|s| mdviewy_utils::get_file_type(s) == mdviewy_utils::FileType::Office)
}

pub fn read_file(path: &str) -> FileResult {
    if office_document(Path::new(path)) {
        return FileResult {
            code: FileResultCode::InvalidText,
            content: "Read-only document".into(),
        };
    }
    let too_large = || FileResult {
        code: FileResultCode::TooLarge,
        content: String::from(
            "File exceeds direct edit limit (128 MiB); use windowed reading for giant logs",
        ),
    };
    let metadata = match fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) => return file_io_error("read", error),
    };
    if !metadata.is_file() {
        return FileResult {
            code: FileResultCode::InvalidPath,
            content: String::from("Not a regular file; cannot open as text"),
        };
    }
    if metadata.len() > MAX_TEXT_FILE_BYTES {
        return too_large();
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    if let Err(error) = fs::File::open(path)
        .and_then(|file| file.take(MAX_TEXT_FILE_BYTES + 1).read_to_end(&mut bytes))
    {
        return file_io_error("read", error);
    }
    if bytes.len() as u64 > MAX_TEXT_FILE_BYTES {
        return too_large();
    }
    match decode_text(bytes) {
        Some(content) => FileResult {
            code: FileResultCode::Success,
            content,
        },
        None => FileResult {
            code: FileResultCode::InvalidText,
            content: String::from(
                "Not readable as text: expected UTF-8 or UTF-16 with a byte-order mark",
            ),
        },
    }
}

/// Reads a UTF-8 byte window from any file in O(1) seek time, safely aligning
/// multibyte UTF-8 boundaries so multi-gigabyte logs can be inspected instantly
/// without loading the entire file into memory.
pub fn read_file_window(path: &str, offset: u64, max_bytes: usize) -> FileWindowResult {
    let err_result = |code: FileResultCode, content: String| FileWindowResult {
        code,
        content,
        offset,
        bytes_read: 0,
        total_bytes: 0,
        has_more: false,
    };
    let metadata = match fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) => {
            let io_err = file_io_error("read", error);
            return err_result(io_err.code, io_err.content);
        }
    };
    if !metadata.is_file() {
        return err_result(
            FileResultCode::InvalidPath,
            String::from("Not a regular file; cannot open as text"),
        );
    }
    let total_bytes = metadata.len();
    let clamped_offset = offset.min(total_bytes);
    let window_len = if max_bytes == 0 {
        DEFAULT_WINDOW_BYTES
    } else {
        max_bytes.min(MAX_WINDOW_BYTES)
    };
    let mut file = match fs::File::open(path) {
        Ok(f) => f,
        Err(error) => {
            let io_err = file_io_error("read", error);
            return err_result(io_err.code, io_err.content);
        }
    };
    if let Err(error) = file.seek(SeekFrom::Start(clamped_offset)) {
        let io_err = file_io_error("seek", error);
        return err_result(io_err.code, io_err.content);
    }
    let mut bytes = Vec::with_capacity(window_len.min((total_bytes - clamped_offset) as usize));
    if let Err(error) = file.take(window_len as u64).read_to_end(&mut bytes) {
        let io_err = file_io_error("read", error);
        return err_result(io_err.code, io_err.content);
    }
    let raw_read = bytes.len();
    // Skip leading UTF-8 continuation bytes when starting mid-file.
    let mut start = 0usize;
    if clamped_offset > 0 {
        while start < bytes.len() && start < 4 && (bytes[start] & 0b1100_0000) == 0b1000_0000 {
            start += 1;
        }
    } else if bytes.starts_with(b"\xef\xbb\xbf") {
        start = 3;
    }
    // Trim incomplete trailing UTF-8 sequence when more bytes remain.
    let mut slice = &bytes[start..];
    if clamped_offset + (raw_read as u64) < total_bytes {
        let mut trim = slice.len();
        for back in 1..=3.min(slice.len()) {
            let b = slice[slice.len() - back];
            if (b & 0b1000_0000) == 0 {
                break;
            }
            if (b & 0b1100_0000) == 0b1100_0000 {
                let expected = if (b & 0b1111_1000) == 0b1111_0000 {
                    4
                } else if (b & 0b1111_0000) == 0b1110_0000 {
                    3
                } else {
                    2
                };
                if back < expected {
                    trim = slice.len() - back;
                }
                break;
            }
        }
        slice = &slice[..trim];
    }
    let content = match std::str::from_utf8(slice) {
        Ok(text)
            if !text
                .bytes()
                .any(|b| matches!(b, 0..=8 | 14..=26 | 28..=31 | 127)) =>
        {
            text.to_owned()
        }
        _ => {
            return err_result(
                FileResultCode::InvalidText,
                String::from("Window is not readable as UTF-8 text"),
            );
        }
    };
    let effective_offset = clamped_offset + start as u64;
    let bytes_read = slice.len() as u64;
    let has_more = effective_offset + bytes_read < total_bytes;
    FileWindowResult {
        code: FileResultCode::Success,
        content,
        offset: effective_offset,
        bytes_read,
        total_bytes,
        has_more,
    }
}

/// Seeks directly to the end of a file and reads up to `max_bytes` in O(1) time.
pub fn read_file_tail(path: &str, max_bytes: usize) -> FileWindowResult {
    let metadata = match fs::metadata(path) {
        Ok(m) => m,
        Err(error) => {
            let io_err = file_io_error("read", error);
            return FileWindowResult {
                code: io_err.code,
                content: io_err.content,
                offset: 0,
                bytes_read: 0,
                total_bytes: 0,
                has_more: false,
            };
        }
    };
    let window_len = if max_bytes == 0 {
        DEFAULT_WINDOW_BYTES
    } else {
        max_bytes.min(MAX_WINDOW_BYTES)
    };
    let start_offset = metadata.len().saturating_sub(window_len as u64);
    read_file_window(path, start_offset, window_len)
}

enum WriteGuard<'a> {
    Replace(Option<&'a str>),
    CreateOnly,
}

fn atomic_write(path: &Path, content: &[u8], guard: WriteGuard<'_>) -> io::Result<()> {
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let mut temporary = tempfile::NamedTempFile::new_in(parent)?;

    if matches!(guard, WriteGuard::Replace(_)) {
        if let Ok(metadata) = fs::metadata(path) {
            temporary
                .as_file()
                .set_permissions(metadata.permissions())?;
        }
    }

    temporary.write_all(content)?;
    temporary.as_file_mut().sync_all()?;
    // Compare the unnormalized text at the last possible moment, after the
    // potentially slow flush. A vanished/invalid file is never a new file.
    if let WriteGuard::Replace(Some(expected)) = guard {
        let name = path.to_str().ok_or(io::ErrorKind::InvalidInput)?;
        let current = read_file(name);
        if !matches!(current.code, FileResultCode::Success) || current.content != expected {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
    }
    // A copy must still be a new file at publication, even after a slow dialog
    // or flush. Never resolve a destination symlink to its existing target.
    match guard {
        WriteGuard::CreateOnly => temporary.persist_noclobber(path),
        WriteGuard::Replace(_) => temporary.persist(path),
    }
    .map_err(|error| error.error)?;

    #[cfg(unix)]
    fs::File::open(parent)?.sync_all()?;

    Ok(())
}

fn save_text(path: &Path, content: &str, expected: Option<&str>) -> io::Result<()> {
    let read_only = || io::Error::new(io::ErrorKind::PermissionDenied, "Read-only document");
    if office_document(path) {
        return Err(read_only());
    }
    let existing_path;
    let bom = match fs::symlink_metadata(path) {
        Ok(metadata) => {
            // Persist to the target, rather than replacing the symlink itself.
            existing_path = fs::canonicalize(path)?;
            if office_document(&existing_path) {
                return Err(read_only());
            }
            if !metadata.is_file() && (!metadata.is_symlink() || !existing_path.is_file()) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Not a regular file",
                ));
            }
            let mut prefix = Vec::with_capacity(3);
            fs::File::open(&existing_path)?
                .take(3)
                .read_to_end(&mut prefix)?;
            TextBom::detect(&prefix)
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            if expected.is_some() {
                return Err(io::ErrorKind::AlreadyExists.into());
            }
            return atomic_write(path, content.as_bytes(), WriteGuard::Replace(None));
        }
        Err(error) => return Err(error),
    };
    let Some(bom) = bom else {
        return atomic_write(
            &existing_path,
            content.as_bytes(),
            WriteGuard::Replace(expected),
        );
    };
    let mut bytes = bom.bytes().to_vec();
    match bom {
        TextBom::Utf8 => bytes.extend_from_slice(content.as_bytes()),
        TextBom::Utf16Le => bytes.extend(content.encode_utf16().flat_map(u16::to_le_bytes)),
        TextBom::Utf16Be => bytes.extend(content.encode_utf16().flat_map(u16::to_be_bytes)),
    }
    atomic_write(&existing_path, &bytes, WriteGuard::Replace(expected))
}

pub fn write_file(path: &str, content: &str) -> FileResult {
    write_with_snapshot(path, content, None)
}

fn write_with_snapshot(path: &str, content: &str, expected: Option<&str>) -> FileResult {
    write_result(
        save_text(Path::new(path), content, expected),
        expected.is_some(),
    )
}

fn write_new_copy(path: &Path, content: &str) -> FileResult {
    if office_document(path) {
        return file_io_error("write", io::ErrorKind::PermissionDenied.into());
    }
    write_result(
        atomic_write(path, content.as_bytes(), WriteGuard::CreateOnly),
        true,
    )
}

fn write_result(result: io::Result<()>, guarded: bool) -> FileResult {
    match result {
        Err(error) if guarded && error.kind() == io::ErrorKind::AlreadyExists => FileResult {
            code: FileResultCode::Conflict,
            content: "File changed on disk. Save a copy to keep both versions.".into(),
        },
        Ok(()) => FileResult {
            code: FileResultCode::Success,
            content: String::from("File written successfully"),
        },
        Err(error) => file_io_error("write", error),
    }
}

pub fn exists(path: &Path) -> bool {
    Path::new(path).exists()
}

/// Extensions whose default handler runs the file instead of showing it.
/// Mirrors `EXECUTE_ON_OPEN` in `apps/desktop/src/helper/localLink.ts`; the
/// check lives here too so a compromised webview cannot skip it.
const EXECUTE_ON_OPEN: &[&str] = &[
    "command",
    "tool",
    "scpt",
    "scptd",
    "applescript",
    "workflow",
    "app",
    "pkg",
    "mpkg",
    "dmg",
    "exe",
    "msi",
    "bat",
    "cmd",
    "com",
    "scr",
    "vbs",
    "wsf",
    "ps1",
    "jar",
    "lnk",
    "pif",
    "osx",
];

/// True when opening `path` with the system default app could execute it.
pub fn is_exec_on_open(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            EXECUTE_ON_OPEN
                .iter()
                .any(|blocked| ext.eq_ignore_ascii_case(blocked))
        })
}

/// Checks a path before it is handed to the system opener: absolute, existing,
/// and not executable on open — neither by its own name nor after symlinks are
/// resolved. Returns the resolved path to open.
pub fn checked_open_target(path: &str) -> Result<std::path::PathBuf, String> {
    let given = Path::new(path.trim());
    if !given.is_absolute() {
        return Err(format!("Not an absolute path: {path}"));
    }
    let resolved = fs::canonicalize(given).map_err(|_| format!("Not found: {path}"))?;
    if is_exec_on_open(given) || is_exec_on_open(&resolved) {
        return Err(format!("Not opened: {path} would execute on open"));
    }
    Ok(resolved)
}

pub fn create_file<P: AsRef<Path>>(filename: P) -> FileResult {
    let filename = filename.as_ref();
    if let Some(parent) = filename.parent() {
        if !parent.exists() {
            if let Err(e) = fs::create_dir_all(parent) {
                return FileResult {
                    code: FileResultCode::UnknownError,
                    content: format!("Failed to create parent directories: {}", e),
                };
            }
        }
    }
    match fs::File::create(filename) {
        Ok(_) => FileResult {
            code: FileResultCode::Success,
            content: String::from("File created successfully"),
        },
        Err(e) => {
            let code = match e.kind() {
                std::io::ErrorKind::PermissionDenied => FileResultCode::PermissionDenied,
                _ => FileResultCode::UnknownError,
            };
            FileResult {
                code,
                content: format!("Failed to create file: {}", e),
            }
        }
    }
}

pub fn create_folder(path: &str) -> FileResult {
    let dir_path = Path::new(path);
    match fs::create_dir(dir_path) {
        Ok(()) => FileResult {
            code: FileResultCode::Success,
            content: String::from(""),
        },
        Err(e) => {
            let code = match e.kind() {
                std::io::ErrorKind::AlreadyExists => FileResultCode::InvalidPath,
                std::io::ErrorKind::PermissionDenied => FileResultCode::PermissionDenied,
                _ => FileResultCode::UnknownError,
            };
            FileResult {
                code,
                content: format!("Failed to create folder: {}", e),
            }
        }
    }
}

pub fn remove_file(path: &str) -> FileResult {
    let file_path = Path::new(path);
    match fs::remove_file(file_path) {
        Ok(()) => FileResult {
            code: FileResultCode::Success,
            content: String::from("File removed successfully"),
        },
        Err(e) => {
            let code = match e.kind() {
                std::io::ErrorKind::NotFound => FileResultCode::NotFound,
                std::io::ErrorKind::PermissionDenied => FileResultCode::PermissionDenied,
                _ => FileResultCode::UnknownError,
            };
            FileResult {
                code,
                content: format!("Failed to remove file: {}", e),
            }
        }
    }
}

pub fn remove_folder(path: &str) -> FileResult {
    let folder_path = Path::new(path);
    match fs::remove_dir_all(folder_path) {
        Ok(()) => FileResult {
            code: FileResultCode::Success,
            content: String::from("Folder removed successfully"),
        },
        Err(e) => {
            let code = match e.kind() {
                std::io::ErrorKind::NotFound => FileResultCode::NotFound,
                std::io::ErrorKind::PermissionDenied => FileResultCode::PermissionDenied,
                _ => FileResultCode::UnknownError,
            };
            FileResult {
                code,
                content: format!("Failed to remove folder: {}", e),
            }
        }
    }
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct MoveFileInfo {
    old_path: String,
    new_path: String,
    children: Option<Vec<FileInfo>>,
    is_folder: bool,
    is_replaced: Option<bool>,
}

pub fn rename_fs(old_path: &Path, new_path: &Path) -> AnyResult<MoveFileInfo> {
    fs::rename(old_path, new_path)?;

    let is_folder = new_path.is_dir();

    if is_folder {
        let res = read_directory(new_path.to_str().unwrap_or(""));

        let files: Option<Vec<FileInfo>> = res.ok();
        if files.is_none() {
            return Err(anyhow::anyhow!("Failed to read directory"));
        }

        Ok(MoveFileInfo {
            old_path: old_path.to_str().unwrap_or("").to_string(),
            new_path: new_path.to_str().unwrap_or("").to_string(),
            is_folder,
            children: files,
            is_replaced: Some(false),
        })
    } else {
        Ok(MoveFileInfo {
            old_path: old_path.to_str().unwrap_or("").to_string(),
            new_path: new_path.to_str().unwrap_or("").to_string(),
            is_folder,
            children: None,
            is_replaced: Some(false),
        })
    }
}

pub fn move_files_to_target_folder(
    files: Vec<String>,
    target_folder: &str,
    replace_exist: bool,
) -> AnyResult<Vec<MoveFileInfo>> {
    let mut path_map_old_to_new = vec![];

    for file in files {
        let file_path = Path::new(&file);
        let file_name = match file_path.file_name() {
            Some(name) => name,
            None => continue,
        };
        let target_path = Path::new(target_folder).join(file_name);

        if target_path.exists() {
            if replace_exist {
                if target_path.is_dir() {
                    fs::remove_dir_all(target_path.clone())?;
                } else {
                    fs::remove_file(target_path.clone())?;
                }

                path_map_old_to_new.push(MoveFileInfo {
                    old_path: target_path.to_str().unwrap_or("").to_string(),
                    new_path: "".to_string(),
                    is_folder: target_path.is_dir(),
                    children: None,
                    is_replaced: Some(true),
                });
            } else {
                continue;
            }
        }

        let move_file_info = rename_fs(file_path, Path::new(&target_path))?;
        path_map_old_to_new.push(move_file_info);
    }

    Ok(path_map_old_to_new)
}

pub fn is_dir(path: &str) -> bool {
    let file_path = Path::new(path);
    file_path.is_dir()
}

pub fn get_path_name(path: &str) -> String {
    let file_path = Path::new(path);
    match file_path.file_name() {
        Some(name) => name.to_str().unwrap_or("").to_string(),
        None => String::from(""),
    }
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct FileNormalInfo {
    pub size: String,
    pub last_modified: String,
    pub error_msg: String,
}

impl Default for FileNormalInfo {
    fn default() -> Self {
        FileNormalInfo {
            size: "".into(),
            last_modified: "".into(),
            error_msg: "".into(),
        }
    }
}

fn format_file_size(size: u64) -> String {
    const KB: u64 = 1024;
    const MB: u64 = KB * 1024;
    const GB: u64 = MB * 1024;

    if size >= GB {
        format!("{:.2} GB", size as f64 / GB as f64)
    } else if size >= MB {
        format!("{:.2} MB", size as f64 / MB as f64)
    } else if size >= KB {
        format!("{:.2} KB", size as f64 / KB as f64)
    } else {
        format!("{} bytes", size)
    }
}

pub fn get_file_normal_info(path_str: &str) -> FileNormalInfo {
    let path = Path::new(path_str);

    // 尝试获取元数据
    let metadata_result = fs::metadata(path);

    match metadata_result {
        Ok(metadata) => {
            // 获取并格式化文件大小
            let size = metadata.len();
            let formatted_size = format_file_size(size);

            // 获取并格式化修改时间
            let modified_time = match metadata.modified() {
                Ok(time) => {
                    let datetime: DateTime<Local> = DateTime::from(time);
                    format!("{}", datetime.format("%Y-%m-%d %H:%M:%S"))
                }
                Err(e) => {
                    return FileNormalInfo {
                        size: "".to_string(),
                        last_modified: "".to_string(),
                        error_msg: format!("无法获取修改时间: {}", e),
                    };
                }
            };

            FileNormalInfo {
                size: formatted_size,
                last_modified: modified_time,
                error_msg: "".to_string(),
            }
        }
        Err(e) => FileNormalInfo {
            size: "".to_string(),
            last_modified: "".to_string(),
            error_msg: format!("无法获取文件元数据: {}", e),
        },
    }
}

pub mod cmd {
    use crate::fc::{self, FileNormalInfo, FileResultCode};
    use base64::engine::Engine;
    use base64::prelude::BASE64_STANDARD;
    use regex::Regex;
    use std::fs;
    use std::path::Path;
    use trash;

    use super::{FileResult, MoveFileInfo};

    #[derive(serde::Serialize)]
    pub struct FolderResult {
        #[serde(flatten)]
        result: FileResult,
        partial: bool,
    }

    #[tauri::command]
    pub async fn open_folder_async(folder_path: String) -> FolderResult {
        match tokio::task::spawn_blocking(move || fc::read_directory_report(&folder_path)).await {
            Ok(Ok((files, partial))) => FolderResult {
                result: fc::files_to_json(files),
                partial,
            },
            error => FolderResult {
                partial: false,
                result: FileResult {
                    code: error
                        .unwrap_or(Err(fc::FileResultCode::UnknownError))
                        .unwrap_err(),
                    content: String::from("Failed to read directory"),
                },
            },
        }
    }

    #[tauri::command]
    pub async fn get_file_content(file_path: String) -> FileResult {
        tokio::task::spawn_blocking(move || fc::read_file(&file_path))
            .await
            .unwrap_or_else(|error| FileResult {
                code: FileResultCode::UnknownError,
                content: format!("Failed to read file: {error}"),
            })
    }

    #[tauri::command]
    pub async fn read_file_window(
        file_path: String,
        offset: u64,
        max_bytes: usize,
    ) -> fc::FileWindowResult {
        tokio::task::spawn_blocking(move || fc::read_file_window(&file_path, offset, max_bytes))
            .await
            .unwrap_or_else(|error| fc::FileWindowResult {
                code: FileResultCode::UnknownError,
                content: format!("Failed to read file window: {error}"),
                offset,
                bytes_read: 0,
                total_bytes: 0,
                has_more: false,
            })
    }

    #[tauri::command]
    pub async fn read_file_tail(file_path: String, max_bytes: usize) -> fc::FileWindowResult {
        tokio::task::spawn_blocking(move || fc::read_file_tail(&file_path, max_bytes))
            .await
            .unwrap_or_else(|error| fc::FileWindowResult {
                code: FileResultCode::UnknownError,
                content: format!("Failed to read file tail: {error}"),
                offset: 0,
                bytes_read: 0,
                total_bytes: 0,
                has_more: false,
            })
    }

    #[tauri::command]
    pub async fn write_file(
        file_path: String,
        content: String,
        expected_content: Option<String>,
        create_only: Option<bool>,
    ) -> FileResult {
        tokio::task::spawn_blocking(move || match expected_content {
            _ if create_only == Some(true) => fc::write_new_copy(Path::new(&file_path), &content),
            Some(expected) => fc::write_with_snapshot(&file_path, &content, Some(&expected)),
            None => fc::write_file(&file_path, &content),
        })
        .await
        .unwrap_or_else(|error| FileResult {
            code: FileResultCode::UnknownError,
            content: format!("Failed to write file: {error}"),
        })
    }

    #[tauri::command]
    pub fn read_u8_array_from_file(file_path: &str) -> FileResult {
        match fs::read(file_path) {
            Ok(content) => FileResult {
                code: FileResultCode::Success,
                content: BASE64_STANDARD.encode(content),
            },
            Err(e) => {
                let code = match e.kind() {
                    std::io::ErrorKind::NotFound => FileResultCode::NotFound,
                    std::io::ErrorKind::PermissionDenied => FileResultCode::PermissionDenied,
                    _ => FileResultCode::UnknownError,
                };
                FileResult {
                    code,
                    content: format!("Failed to read file: {}", e),
                }
            }
        }
    }

    #[tauri::command]
    pub fn write_u8_array_to_file(file_path: &str, content: Vec<u8>) -> FileResult {
        let file_path = Path::new(file_path);

        // Create parent directories if they don't exist
        if let Some(parent) = file_path.parent() {
            if !parent.exists() {
                if let Err(e) = fs::create_dir_all(parent) {
                    let code = match e.kind() {
                        std::io::ErrorKind::PermissionDenied => FileResultCode::PermissionDenied,
                        _ => FileResultCode::UnknownError,
                    };
                    return FileResult {
                        code,
                        content: format!("Failed to create parent directories: {}", e),
                    };
                }
            }
        }

        // Write the file content
        match fs::write(file_path, content) {
            Ok(()) => FileResult {
                code: FileResultCode::Success,
                content: String::from("File written successfully"),
            },
            Err(e) => {
                let code = match e.kind() {
                    std::io::ErrorKind::NotFound => FileResultCode::NotFound,
                    std::io::ErrorKind::PermissionDenied => FileResultCode::PermissionDenied,
                    _ => FileResultCode::UnknownError,
                };
                FileResult {
                    code,
                    content: format!("Failed to write file: {}", e),
                }
            }
        }
    }

    #[tauri::command]
    pub fn delete_file(file_path: &str) -> FileResult {
        fc::remove_file(file_path)
    }

    #[tauri::command]
    pub fn create_folder(path: &str) -> FileResult {
        fc::create_folder(path)
    }

    #[tauri::command]
    pub fn delete_folder(file_path: &str) -> FileResult {
        fc::remove_folder(file_path)
    }

    #[tauri::command]
    pub fn file_exists(file_path: &str) -> bool {
        fc::exists(Path::new(file_path))
    }

    /// Opens an existing, non-executable file or folder with the system default
    /// app. The webview's `opener:allow-open-path` permission is not granted;
    /// this command is the only route, so the executable block cannot be skipped.
    #[tauri::command]
    pub fn open_path_external(path: &str) -> Result<(), String> {
        let target = fc::checked_open_target(path)?;
        tauri_plugin_opener::open_path(target, None::<&str>).map_err(|error| error.to_string())
    }

    #[tauri::command]
    pub fn move_files_to_target_folder(
        files: Vec<String>,
        target_folder: &str,
        replace_exist: bool,
    ) -> Option<Vec<MoveFileInfo>> {
        let res = fc::move_files_to_target_folder(files, target_folder, replace_exist);

        res.ok()
    }

    #[tauri::command]
    pub fn path_join(path1: &str, path2: &str) -> String {
        let path = Path::new(path1).join(path2);
        path.to_str().unwrap_or("").to_string()
    }

    #[tauri::command]
    pub fn rename_fs(old_path: &str, new_path: &str) -> Option<MoveFileInfo> {
        let path = Path::new(old_path);
        let new_path = Path::new(new_path);
        fc::rename_fs(path, new_path).ok()
    }

    #[tauri::command]
    pub fn get_md_relative_path(file_path: &str, relative_to: &str) -> FileResult {
        use std::path::Component;

        let cur_path = Path::new(file_path);
        let relative_to_path = Path::new(relative_to);

        if !cur_path.is_absolute() {
            return FileResult {
                code: FileResultCode::InvalidPath,
                content: "File path must be absolute".to_string(),
            };
        }

        if !relative_to_path.is_absolute() {
            return FileResult {
                code: FileResultCode::InvalidPath,
                content: "Relative path must be absolute".to_string(),
            };
        }

        let cur_components: Vec<Component> = cur_path.components().collect();
        let relative_to_components: Vec<Component> = relative_to_path.components().collect();

        let common_prefix_len = cur_components
            .iter()
            .zip(relative_to_components.iter())
            .take_while(|(a, b)| a == b)
            .count();

        let mut components = vec![".."; relative_to_components.len() - common_prefix_len];

        for component in &cur_components[common_prefix_len..] {
            if let Component::Normal(name) = component {
                if let Some(name_str) = name.to_str() {
                    components.push(name_str);
                } else {
                    return FileResult {
                        code: FileResultCode::InvalidPath,
                        content: "Failed to convert path to string (invalid UTF-8)".to_string(),
                    };
                }
            } else if let Component::CurDir | Component::ParentDir = component {
                match component {
                    Component::Normal(name) => {
                        if let Some(name_str) = name.to_str() {
                            components.push(name_str);
                        } else {
                            return FileResult {
                                code: FileResultCode::InvalidPath,
                                content: "Failed to convert path to string (invalid UTF-8)"
                                    .to_string(),
                            };
                        }
                    }
                    Component::CurDir => {
                        components.push(".");
                    }
                    Component::ParentDir => {
                        components.push("..");
                    }
                    Component::Prefix(_) => {
                        // Windows驱动器前缀，忽略
                        continue;
                    }
                    Component::RootDir => {
                        // Unix根目录，忽略
                        continue;
                    }
                }
            }
        }

        let relative_path = if components.is_empty() {
            ".".to_string()
        } else {
            components.join("/")
        };

        // 确保返回的是Markdown语法的路径（使用正斜杠）
        let md_relative_path = relative_path.replace("\\", "/");

        FileResult {
            code: FileResultCode::Success,
            content: md_relative_path,
        }
    }

    #[tauri::command]
    pub fn copy_file_by_from(from: &str) -> Option<String> {
        let from_path = Path::new(from);
        let parent_path = from_path.parent()?;
        let mut to_path_name = from_path.file_stem()?.to_str()?.to_string();

        let file_ext = from_path.extension()?;

        while parent_path
            .join(format!(
                "{}.{}",
                to_path_name.clone(),
                file_ext.to_str().unwrap_or("")
            ))
            .exists()
        {
            to_path_name.push_str(" copy");
        }

        to_path_name.push_str(format!(".{}", file_ext.to_str().unwrap_or("")).as_str());

        let to_path = parent_path.join(&to_path_name);
        fs::copy(from_path, to_path.clone()).ok()?;

        Some(to_path.to_str()?.to_string())
    }

    #[tauri::command]
    pub fn trash_delete(path: &str) -> FileResult {
        match trash::delete(path) {
            Ok(()) => FileResult {
                code: FileResultCode::Success,
                content: String::from("Moved to trash"),
            },
            Err(e) => FileResult {
                code: FileResultCode::UnknownError,
                content: format!("Failed to trash: {}", e),
            },
        }
    }

    #[tauri::command]
    pub fn export_html_to_path(str: &str, path: &str) -> String {
        let re = Regex::new(r#"\\\""#).unwrap();

        let result = re.replace_all(str, "\"");

        let file_path = Path::new(path);

        match fs::write(file_path, result.to_string()) {
            Ok(_) => String::from("OK"),
            Err(e) => format!("ERROR: {}", e),
        }
    }

    #[tauri::command]
    pub fn is_dir(path: &str) -> bool {
        fc::is_dir(path)
    }

    #[tauri::command]
    pub fn get_path_name(path: &str) -> String {
        fc::get_path_name(path)
    }

    #[tauri::command]
    pub fn get_file_normal_info(path: &str) -> FileNormalInfo {
        fc::get_file_normal_info(path)
    }

    #[tauri::command]
    pub fn copy_file(from: &str, to: &str) -> FileResult {
        let old_path = Path::new(from);
        let new_path = Path::new(to);

        // Validate input paths
        if from.is_empty() || to.is_empty() {
            return FileResult {
                code: FileResultCode::InvalidPath,
                content: String::from("Source or destination path cannot be empty"),
            };
        }

        // Check if source file exists
        if !old_path.exists() {
            return FileResult {
                code: FileResultCode::NotFound,
                content: format!("Source file not found: {}", from),
            };
        }

        // Create parent directories for destination if they don't exist
        if let Some(parent) = new_path.parent() {
            if !parent.exists() {
                if let Err(e) = fs::create_dir_all(parent) {
                    let code = match e.kind() {
                        std::io::ErrorKind::PermissionDenied => FileResultCode::PermissionDenied,
                        _ => FileResultCode::UnknownError,
                    };
                    return FileResult {
                        code,
                        content: format!(
                            "Failed to create parent directories for destination: {}",
                            e
                        ),
                    };
                }
            }
        }

        // Perform the copy operation
        match fs::copy(old_path, new_path) {
            Ok(bytes_copied) => FileResult {
                code: FileResultCode::Success,
                content: format!("File copied successfully ({} bytes)", bytes_copied),
            },
            Err(e) => {
                let code = match e.kind() {
                    std::io::ErrorKind::NotFound => FileResultCode::NotFound,
                    std::io::ErrorKind::PermissionDenied => FileResultCode::PermissionDenied,
                    std::io::ErrorKind::AlreadyExists => FileResultCode::InvalidPath,
                    _ => FileResultCode::UnknownError,
                };
                FileResult {
                    code,
                    content: format!("Failed to copy file from '{}' to '{}': {}", from, to, e),
                }
            }
        }
    }
}
