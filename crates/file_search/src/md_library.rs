//! Folder-scoped Markdown library: one walk, exact-copy grouping, name and content search.
//!
//! Sized for millions of files: paths are stored as a directory tree with names in one
//! string arena, so a query checks each folder once instead of once per file.

use ignore::{DirEntry, WalkBuilder, WalkState};
use regex::bytes::{Regex, RegexBuilder};
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::Hasher;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

pub const MD_EXTENSIONS: &[&str] = &["md", "markdown", "mdx", "mdown", "mkd", "mkdn"];

/// Dependency, build and cache folders: their Markdown is not the user's own writing.
const SKIP_DIR_NAMES: &[&str] = &[
    "node_modules",
    ".git",
    ".hg",
    ".svn",
    "target",
    "venv",
    "__pycache__",
    ".tox",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    "site-packages",
    "dist-packages",
    ".cache",
    ".npm",
    ".pnpm-store",
    ".yarn",
    ".cargo",
    ".rustup",
    ".pyenv",
    ".pub-cache",
    ".gradle",
    ".m2",
    "DerivedData",
    "Pods",
    ".next",
    ".nuxt",
    ".turbo",
    ".svelte-kit",
    ".Trash",
    ".bun",
    ".deno",
    "bower_components",
    ".terraform",
    ".gem",
    ".nvm",
    ".conda",
    "anaconda3",
    "miniconda3",
    "go-build",
];
const SKIP_DIR_PREFIXES: &[&str] = &[".venv", ".cargo-target"];
const SKIP_DIR_SUFFIXES: &[&str] = &[
    ".app",
    ".photoslibrary",
    ".framework",
    ".bundle",
    ".xcarchive",
];
/// Skipped only directly below a scan root.
const SKIP_TOP_LEVEL: &[&str] = &["Library", "go/pkg", "Music/Music", "Movies"];

const MAX_CONTENT_BYTES: u64 = 8 * 1024 * 1024;
/// Copy paths sent per hit; the full count is sent separately.
const MAX_COPIES_LISTED: usize = 5;
const NANOS_PER_SECOND: u64 = 1_000_000_000;
const MAX_TOKENS: usize = 32;
const NONE: u32 = u32::MAX;
const SEP: char = std::path::MAIN_SEPARATOR;

/// One scanned file; the library stores these compactly.
#[derive(Clone, Debug, PartialEq)]
pub struct MdFile {
    pub path: Box<str>,
    pub size: u64,
    /// Nanoseconds since the Unix epoch; used to distinguish edits in the same second.
    pub mtime: u64,
    /// Content hash; 0 = not computed (no same-size sibling).
    pub hash: u64,
    /// Real file behind a symlink, so the link is listed as another location of it.
    pub target: Option<Box<str>>,
}

pub fn is_markdown_name(name: &str) -> bool {
    name.rsplit_once('.')
        .map(|(stem, ext)| {
            !stem.is_empty() && MD_EXTENSIONS.iter().any(|e| ext.eq_ignore_ascii_case(e))
        })
        .unwrap_or(false)
}

fn skipped_name(name: &str) -> bool {
    SKIP_DIR_NAMES.contains(&name)
        || SKIP_DIR_PREFIXES.iter().any(|p| name.starts_with(p))
        || SKIP_DIR_SUFFIXES.iter().any(|s| name.ends_with(s))
}

fn skip_dir(entry: &DirEntry, roots: &[PathBuf]) -> bool {
    skipped_name(&entry.file_name().to_string_lossy())
        || roots.iter().any(|root| {
            entry
                .path()
                .strip_prefix(root)
                .is_ok_and(|rel| SKIP_TOP_LEVEL.iter().any(|top| rel == Path::new(top)))
        })
}

fn allowed_target(path: &Path, roots: &[PathBuf]) -> bool {
    roots.iter().any(|root| {
        path.strip_prefix(root).is_ok_and(|rel| {
            !SKIP_TOP_LEVEL.iter().any(|top| rel.starts_with(top))
                && rel.parent().is_some_and(|dir| {
                    dir.components()
                        .all(|part| !skipped_name(&part.as_os_str().to_string_lossy()))
                })
        })
    })
}

fn mtime(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| u64::try_from(d.as_nanos()).ok())
        .unwrap_or(0)
}

fn to_md_file(entry: &DirEntry, roots: &[PathBuf]) -> Option<MdFile> {
    let ft = entry.file_type()?;
    if ft.is_dir() || !is_markdown_name(&entry.file_name().to_string_lossy()) {
        return None;
    }
    let path = entry.path().to_str()?;
    // The cache is tab/newline separated; such names are vanishingly rare.
    if path.contains(['\t', '\n', '\r']) {
        return None;
    }
    if ft.is_symlink() {
        let target = std::fs::canonicalize(entry.path()).ok()?;
        if !allowed_target(&target, roots) {
            return None;
        }
        let target_str = target
            .to_str()
            .filter(|s| !s.contains(['\t', '\n', '\r']))?;
        let meta = std::fs::metadata(&target).ok()?;
        if !meta.is_file() {
            return None;
        }
        return Some(MdFile {
            path: path.into(),
            size: meta.len(),
            mtime: mtime(&meta),
            hash: 0,
            target: Some(target_str.into()),
        });
    }
    if !ft.is_file() {
        return None;
    }
    let meta = entry.metadata().ok()?;
    Some(MdFile {
        path: path.into(),
        size: meta.len(),
        mtime: mtime(&meta),
        hash: 0,
        target: None,
    })
}

struct Batch<'a> {
    local: Vec<MdFile>,
    sink: &'a Mutex<Vec<MdFile>>,
    found: &'a AtomicUsize,
}

impl Batch<'_> {
    fn flush(&mut self) {
        if self.local.is_empty() {
            return;
        }
        self.found.fetch_add(self.local.len(), Ordering::Relaxed);
        if let Ok(mut sink) = self.sink.lock() {
            sink.append(&mut self.local);
        }
    }
}

impl Drop for Batch<'_> {
    fn drop(&mut self) {
        self.flush();
    }
}

/// Walks `roots` in parallel and appends every Markdown file to `sink` in batches,
/// so a caller can show partial results while the walk runs.
pub fn scan(
    roots: &[PathBuf],
    threads: usize,
    sink: &Mutex<Vec<MdFile>>,
    found: &AtomicUsize,
    cancel: &AtomicBool,
) -> bool {
    let Some(first) = roots.first() else {
        return false;
    };
    if cancel.load(Ordering::Relaxed)
        || roots
            .iter()
            .any(|p| !p.is_dir() || p.canonicalize().ok().as_ref() != Some(p))
    {
        return false;
    }
    let failed = AtomicBool::new(false);
    let mut builder = WalkBuilder::new(first);
    for root in &roots[1..] {
        builder.add(root);
    }
    let filter_roots: Arc<[PathBuf]> = roots.into();
    builder
        .standard_filters(false)
        .follow_links(false)
        .threads(threads.max(1))
        .filter_entry(move |e| {
            !(e.file_type().is_some_and(|t| t.is_dir()) && skip_dir(e, &filter_roots))
        });

    builder.build_parallel().run(|| {
        let mut batch = Batch {
            local: Vec::with_capacity(256),
            sink,
            found,
        };
        let failed = &failed;
        Box::new(move |res| {
            if cancel.load(Ordering::Relaxed) {
                return WalkState::Quit;
            }
            if let Ok(entry) = res {
                if let Some(file) = to_md_file(&entry, roots) {
                    batch.local.push(file);
                    if batch.local.len() >= 256 {
                        batch.flush();
                    }
                }
            } else {
                failed.store(true, Ordering::Relaxed);
                return WalkState::Quit;
            }
            WalkState::Continue
        })
    });
    !failed.load(Ordering::Relaxed) && !cancel.load(Ordering::Relaxed)
}

fn split_dir(path: &str) -> (&str, &str) {
    path.rsplit_once(SEP).unwrap_or(("", path))
}

fn open_regular(path: impl AsRef<Path>) -> std::io::Result<std::fs::File> {
    let path = path.as_ref();
    if path.canonicalize()? != path || !std::fs::metadata(path)?.is_file() {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    let file = std::fs::File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    Ok(file)
}

fn hash_file(entry: &MdFile, cancel: &AtomicBool) -> Option<u64> {
    let mut file = open_regular(&*entry.path).ok()?;
    let meta = file.metadata().ok()?;
    if meta.len() != entry.size || mtime(&meta) != entry.mtime {
        return None;
    }
    let mut hasher = DefaultHasher::new();
    let mut buf = [0; 64 * 1024];
    let mut left = entry.size;
    while left != 0 {
        if cancel.load(Ordering::Relaxed) {
            return None;
        }
        let len = left.min(buf.len() as u64) as usize;
        file.read_exact(&mut buf[..len]).ok()?;
        hasher.write(&buf[..len]);
        left -= len as u64;
    }
    let after = file.metadata().ok()?;
    (after.len() == entry.size && mtime(&after) == entry.mtime).then(|| hasher.finish().max(1))
}

/// Fills content hashes for files that share size with another file. Unchanged
/// files (same size and mtime as in `previous`) reuse the old hash instead of being read.
pub fn fill_hashes(
    files: &mut Vec<MdFile>,
    previous: Option<&Library>,
    threads: usize,
    cancel: &AtomicBool,
) {
    if cancel.load(Ordering::Relaxed) {
        return;
    }
    files.sort_unstable_by(|a, b| a.path.cmp(&b.path));
    files.dedup_by(|a, b| a.path == b.path);
    if let Some(prev) = previous {
        prev.reuse_hashes(files);
    }
    let mut keys: Vec<(u64, u32)> = files
        .iter()
        .enumerate()
        .filter(|(_, f)| f.target.is_none())
        .map(|(i, f)| (f.size, i as u32))
        .collect();
    keys.sort_unstable();
    let mut todo = Vec::new();
    for run in keys.chunk_by(|a, b| a.0 == b.0).filter(|r| r.len() > 1) {
        todo.extend(
            run.iter()
                .map(|k| k.1 as usize)
                .filter(|&i| files[i].hash == 0),
        );
    }
    drop(keys);
    if todo.is_empty() {
        return;
    }
    let next = AtomicUsize::new(0);
    let results: Mutex<Vec<(usize, u64)>> = Mutex::new(Vec::with_capacity(todo.len()));
    let files_ro: &[MdFile] = files;
    std::thread::scope(|s| {
        for _ in 0..threads.clamp(1, todo.len()) {
            s.spawn(|| {
                let mut local = Vec::new();
                while !cancel.load(Ordering::Relaxed) {
                    let k = next.fetch_add(1, Ordering::Relaxed);
                    let Some(&i) = todo.get(k) else { break };
                    local.push((i, hash_file(&files_ro[i], cancel).unwrap_or(0)));
                }
                results.lock().unwrap().extend(local);
            });
        }
    });
    for (i, h) in results.into_inner().unwrap() {
        files[i].hash = h;
    }
}

#[derive(Clone, Copy, Debug)]
struct Span {
    off: u32,
    len: u16,
}

#[derive(Debug)]
struct Dir {
    parent: u32,
    name: Span,
    depth: u16,
    /// How many archive/worktree/data-like folders are on the way here.
    demote: u8,
}

#[derive(Debug)]
struct Entry {
    dir: u32,
    name: Span,
    is_link: bool,
    size: u64,
    mtime: u64,
    hash: u64,
    /// Entry this symlink points to, or NONE.
    link: u32,
}

fn demote_segment(seg: &str) -> u8 {
    let s = seg.to_ascii_lowercase();
    let hit = matches!(
        s.as_str(),
        "archive" | "archives" | "worktrees" | ".wt" | "data" | "tmp" | ".trash"
    ) || s.starts_with("backup")
        || s.contains("-wt-");
    hit as u8
}

#[derive(Debug, Default)]
pub struct Library {
    arena: String,
    /// `arena` with ASCII lowercased: same byte offsets, so spans index both.
    lower: String,
    dirs: Vec<Dir>,
    /// Sorted by full path.
    entries: Vec<Entry>,
    group_of: Vec<u32>,
    /// Each group's members, primary first.
    groups: Vec<Box<[u32]>>,
    /// Primary entry of every document, newest first.
    recent: Vec<u32>,
    pub scanned_at: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum DocKey {
    Single(u32),
    Group(u32),
}

#[derive(Default)]
struct Builder {
    lib: Library,
    dir_ids: HashMap<String, u32>,
}

impl Builder {
    fn span(&mut self, s: &str) -> Span {
        let off = self.lib.arena.len() as u32;
        self.lib.arena.push_str(s);
        Span {
            off,
            len: s.len().min(u16::MAX as usize) as u16,
        }
    }

    fn dir(&mut self, path: &str) -> u32 {
        if let Some(&id) = self.dir_ids.get(path) {
            return id;
        }
        let (parent, name, depth, demote) = match path.rsplit_once(SEP) {
            Some((p, n)) => {
                let pid = self.dir(p);
                let pd = &self.lib.dirs[pid as usize];
                (
                    pid,
                    n,
                    pd.depth + 1,
                    pd.demote.saturating_add(demote_segment(n)),
                )
            }
            None => (NONE, path, 0, demote_segment(path)),
        };
        let name = self.span(name);
        let id = self.lib.dirs.len() as u32;
        self.lib.dirs.push(Dir {
            parent,
            name,
            depth,
            demote,
        });
        self.dir_ids.insert(path.to_string(), id);
        id
    }
}

impl Library {
    pub fn build(mut files: Vec<MdFile>, scanned_at: u64) -> Self {
        files.sort_unstable_by(|a, b| a.path.cmp(&b.path));
        files.dedup_by(|a, b| a.path == b.path);
        let mut targets: HashMap<&str, u32> = files
            .iter()
            .filter_map(|f| f.target.as_deref())
            .map(|t| (t, NONE))
            .collect();
        if !targets.is_empty() {
            for (i, f) in files.iter().enumerate() {
                if let Some(slot) = targets.get_mut(&*f.path) {
                    *slot = i as u32;
                }
            }
        }
        let mut b = Builder::default();
        b.lib.entries.reserve_exact(files.len());
        for f in &files {
            let (dir, name) = split_dir(&f.path);
            let dir = b.dir(dir);
            let name = b.span(name);
            let link = f
                .target
                .as_deref()
                .and_then(|t| targets.get(t).copied())
                .unwrap_or(NONE);
            b.lib.entries.push(Entry {
                dir,
                name,
                is_link: f.target.is_some(),
                size: f.size,
                mtime: f.mtime,
                hash: f.hash,
                link,
            });
        }
        let mut lib = b.lib;
        lib.scanned_at = scanned_at;
        lib.finish();
        lib
    }

    /// Groups exact copies (same size and content) and links with their targets.
    fn finish(&mut self) {
        self.lower = self.arena.to_ascii_lowercase();
        let n = self.entries.len();
        let mut parent: Vec<u32> = (0..n as u32).collect();
        fn find(parent: &mut [u32], mut x: u32) -> u32 {
            while parent[x as usize] != x {
                parent[x as usize] = parent[parent[x as usize] as usize];
                x = parent[x as usize];
            }
            x
        }
        let mut same: HashMap<(u64, u64), u32> = HashMap::new();
        for (i, e) in self.entries.iter().enumerate() {
            let other = if e.link != NONE {
                Some(e.link)
            } else if e.hash != 0 && !e.is_link {
                Some(*same.entry((e.hash, e.size)).or_insert(i as u32))
            } else {
                None
            };
            if let Some(j) = other.filter(|&j| j != i as u32) {
                let (a, b) = (find(&mut parent, i as u32), find(&mut parent, j));
                parent[a as usize] = b;
            }
        }
        drop(same);
        let roots: Vec<u32> = (0..n as u32).map(|i| find(&mut parent, i)).collect();
        drop(parent);
        let mut sizes = vec![0u32; n];
        for &r in &roots {
            sizes[r as usize] += 1;
        }
        let mut gid_of_root = vec![NONE; n];
        let mut members: Vec<Vec<u32>> = Vec::new();
        self.group_of = vec![NONE; n];
        self.recent.clear();
        for i in 0..n {
            let r = roots[i] as usize;
            if sizes[r] == 1 {
                self.recent.push(i as u32);
                continue;
            }
            if gid_of_root[r] == NONE {
                gid_of_root[r] = members.len() as u32;
                members.push(Vec::with_capacity(sizes[r] as usize));
            }
            self.group_of[i] = gid_of_root[r];
            members[gid_of_root[r] as usize].push(i as u32);
        }
        self.groups = members
            .into_iter()
            .map(|mut m| {
                m.sort_by_key(|&i| self.primary_rank(i));
                m.into_boxed_slice()
            })
            .collect();
        self.recent.extend(self.groups.iter().map(|g| g[0]));
        self.recent
            .sort_by_key(|&i| std::cmp::Reverse(self.entries[i as usize].mtime));
    }

    fn text(&self, s: Span) -> &str {
        &self.arena[s.off as usize..s.off as usize + s.len as usize]
    }

    fn lower(&self, s: Span) -> &str {
        &self.lower[s.off as usize..s.off as usize + s.len as usize]
    }

    fn name(&self, e: &Entry) -> &str {
        self.text(e.name)
    }

    fn dir_path(&self, d: u32) -> String {
        let mut chain = Vec::new();
        let mut cur = d;
        while cur != NONE {
            chain.push(cur);
            cur = self.dirs[cur as usize].parent;
        }
        let mut out = String::new();
        for (k, &id) in chain.iter().rev().enumerate() {
            if k > 0 {
                out.push(SEP);
            }
            out.push_str(self.text(self.dirs[id as usize].name));
        }
        out
    }

    pub fn path(&self, i: u32) -> String {
        let e = &self.entries[i as usize];
        let mut p = self.dir_path(e.dir);
        p.push(SEP);
        p.push_str(self.name(e));
        p
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn same_data_as(&self, previous: &Library) -> bool {
        self.entries.len() == previous.entries.len()
            && self.dirs.len() == previous.dirs.len()
            && self
                .dirs
                .iter()
                .zip(&previous.dirs)
                .all(|(a, b)| a.parent == b.parent && self.text(a.name) == previous.text(b.name))
            && self.entries.iter().zip(&previous.entries).all(|(a, b)| {
                (a.dir, a.is_link, a.size, a.mtime, a.hash, a.link)
                    == (b.dir, b.is_link, b.size, b.mtime, b.hash, b.link)
                    && self.name(a) == previous.name(b)
            })
    }

    pub fn doc_count(&self) -> usize {
        self.recent.len()
    }

    pub fn paths(&self) -> impl Iterator<Item = String> + '_ {
        (0..self.entries.len() as u32).map(|i| self.path(i))
    }

    /// Lower is better: real files over links, working copies over archives and worktrees,
    /// then the newest, then the shallowest.
    fn primary_rank(&self, i: u32) -> (bool, u8, std::cmp::Reverse<u64>, u16) {
        let e = &self.entries[i as usize];
        let d = &self.dirs[e.dir as usize];
        (e.is_link, d.demote, std::cmp::Reverse(e.mtime), d.depth)
    }

    fn doc_key(&self, i: u32) -> DocKey {
        match self.group_of[i as usize] {
            NONE => DocKey::Single(i),
            g => DocKey::Group(g),
        }
    }

    fn find(&self, path: &str) -> Option<u32> {
        let mut lo = 0usize;
        let mut hi = self.entries.len();
        while lo < hi {
            let mid = (lo + hi) / 2;
            match self.path(mid as u32).as_str().cmp(path) {
                std::cmp::Ordering::Less => lo = mid + 1,
                std::cmp::Ordering::Greater => hi = mid,
                std::cmp::Ordering::Equal => return Some(mid as u32),
            }
        }
        None
    }

    /// `files` must be sorted by path (as `fill_hashes` leaves them); merge-joins
    /// against the stored entries without building a path map.
    fn reuse_hashes(&self, files: &mut [MdFile]) {
        let mut j = 0usize;
        for (i, e) in self.entries.iter().enumerate() {
            if e.hash == 0 {
                continue;
            }
            let p = self.path(i as u32);
            while j < files.len() && *files[j].path < *p {
                j += 1;
            }
            if j == files.len() {
                break;
            }
            let f = &mut files[j];
            if *f.path == *p && f.size == e.size && f.mtime == e.mtime && f.target.is_none() {
                f.hash = e.hash;
            }
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NameHit {
    pub path: String,
    pub mtime: u64,
    pub size: u64,
    /// Other locations with identical content, best first.
    pub document_key: String,
    pub copies: Vec<String>,
    pub copy_count: usize,
}

fn contains_ci(hay: &str, needle: &str) -> bool {
    if needle.is_ascii() {
        let (h, n) = (hay.as_bytes(), needle.as_bytes());
        n.is_empty()
            || (h.len() >= n.len() && h.windows(n.len()).any(|w| w.eq_ignore_ascii_case(n)))
    } else {
        hay.to_lowercase().contains(needle)
    }
}

/// Matchers over a text and its ASCII-lowercased twin; `needle` is already lowercase.
/// Only non-ASCII needles (umlauts etc.) pay for a full Unicode lowercase.
fn has(hay: &str, lower: &str, needle: &str) -> bool {
    if needle.is_ascii() {
        lower.contains(needle)
    } else {
        hay.to_lowercase().contains(needle)
    }
}

fn same(hay: &str, lower: &str, needle: &str) -> bool {
    if needle.is_ascii() {
        lower == needle
    } else {
        hay.to_lowercase() == needle
    }
}

fn starts(hay: &str, lower: &str, needle: &str) -> bool {
    if needle.is_ascii() {
        lower.starts_with(needle)
    } else {
        hay.to_lowercase().starts_with(needle)
    }
}

fn recency_bonus(mtime: u64, now: u64) -> f64 {
    let days = now.saturating_sub(mtime / NANOS_PER_SECOND) as f64 / 86_400.0;
    20.0 / (1.0 + days / 30.0)
}

pub fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Lowercased words; path separators split words too, so "docs/plan" works.
fn tokens_of(query: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for t in query
        .split(|c: char| c.is_whitespace() || c == '/' || c == '\\')
        .filter(|t| !t.is_empty())
    {
        let t = t.to_lowercase();
        if !out.contains(&t) {
            out.push(t);
        }
    }
    out.truncate(MAX_TOKENS);
    out
}

impl Library {
    fn group(&self, i: u32) -> &[u32] {
        match self.doc_key(i) {
            DocKey::Single(_) => &[],
            DocKey::Group(g) => &self.groups[g as usize],
        }
    }

    pub fn copy_paths(&self, path: &str, offset: usize, limit: usize) -> Vec<String> {
        self.find(path)
            .map(|i| self.copy_page(i, offset, limit))
            .unwrap_or_default()
    }

    fn copy_page(&self, i: u32, offset: usize, limit: usize) -> Vec<String> {
        self.group(i)
            .iter()
            .copied()
            .filter(|&j| j != i)
            .skip(offset)
            .take(limit)
            .map(|j| self.path(j))
            .collect()
    }

    fn hit(&self, i: u32) -> NameHit {
        let e = &self.entries[i as usize];
        let group = self.group(i);
        let path = self.path(i);
        NameHit {
            document_key: group
                .first()
                .filter(|&&j| j != i)
                .map_or_else(|| path.clone(), |&j| self.path(j)),
            path,
            mtime: e.mtime / NANOS_PER_SECOND,
            size: e.size,
            copies: self.copy_page(i, 0, MAX_COPIES_LISTED),
            copy_count: group.len().saturating_sub(1),
        }
    }

    /// Every query word must appear in the path; one row per document. A match on a copy
    /// shows that copy's path, so the location the user typed is what they see.
    pub fn search_names(
        &self,
        query: &str,
        limit: usize,
        boost: &HashMap<String, f64>,
    ) -> Vec<NameHit> {
        let boosted: HashMap<u32, f64> = boost
            .iter()
            .filter_map(|(p, &s)| self.find(p).map(|i| (i, s)))
            .collect();
        let tokens = tokens_of(query);
        if tokens.is_empty() {
            let mut first: Vec<(f64, u32)> = Vec::new();
            for (&i, &s) in &boosted {
                let primary = match self.doc_key(i) {
                    DocKey::Single(i) => i,
                    DocKey::Group(g) => self.groups[g as usize][0],
                };
                match first.iter_mut().find(|(_, p)| *p == primary) {
                    Some(slot) => slot.0 = slot.0.max(s),
                    None => first.push((s, primary)),
                }
            }
            first.sort_by(|a, b| b.0.total_cmp(&a.0));
            first.truncate(limit.min(8));
            let picked: Vec<u32> = first.into_iter().map(|(_, i)| i).collect();
            let rest = self.recent.iter().copied().filter(|i| !picked.contains(i));
            return picked
                .iter()
                .copied()
                .chain(rest)
                .take(limit)
                .map(|i| self.hit(i))
                .collect();
        }

        let all: u32 = if tokens.len() >= 32 {
            u32::MAX
        } else {
            (1u32 << tokens.len()) - 1
        };
        let mut contains = vec![0u32; self.dirs.len()];
        let mut exact = vec![0u32; self.dirs.len()];
        for (d, dir) in self.dirs.iter().enumerate() {
            let (seg, low) = (self.text(dir.name), self.lower(dir.name));
            let (mut c, mut x) = if dir.parent == NONE {
                (0, 0)
            } else {
                (contains[dir.parent as usize], exact[dir.parent as usize])
            };
            for (k, t) in tokens.iter().enumerate() {
                let bit = 1u32 << k;
                if (c & bit == 0 || x & bit == 0) && has(seg, low, t) {
                    c |= bit;
                    if same(seg, low, t) {
                        x |= bit;
                    }
                }
            }
            contains[d] = c;
            exact[d] = x;
        }

        let now = now_secs();
        let threads = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(1, 8);
        let chunk = self.entries.len().div_ceil(threads).max(1);
        let (tokens, contains, exact, boosted) = (&tokens, &contains, &exact, &boosted);
        let mut cands: Vec<(f64, u32)> = std::thread::scope(|s| {
            let workers: Vec<_> = self
                .entries
                .chunks(chunk)
                .enumerate()
                .map(|(c, part)| {
                    s.spawn(move || {
                        let mut out = Vec::new();
                        'entries: for (j, e) in part.iter().enumerate() {
                            let i = (c * chunk + j) as u32;
                            let (name, low) = (self.name(e), self.lower(e.name));
                            let mut missing = all & !contains[e.dir as usize];
                            while missing != 0 {
                                if !has(name, low, &tokens[missing.trailing_zeros() as usize]) {
                                    continue 'entries;
                                }
                                missing &= missing - 1;
                            }
                            let stem_len = name.rfind('.').unwrap_or(name.len());
                            let (stem, stem_low) = (&name[..stem_len], &low[..stem_len]);
                            let mut s = 0.0;
                            for (k, t) in tokens.iter().enumerate() {
                                s += if same(stem, stem_low, t) {
                                    100.0
                                } else if starts(name, low, t) {
                                    60.0
                                } else if has(name, low, t) {
                                    40.0
                                } else if exact[e.dir as usize] & (1 << k) != 0 {
                                    15.0
                                } else {
                                    5.0
                                };
                            }
                            s += recency_bonus(e.mtime, now)
                                + boosted.get(&i).copied().unwrap_or(0.0) * 30.0;
                            s -= self.dirs[e.dir as usize].demote as f64 * 3.0;
                            out.push((s, i));
                        }
                        out
                    })
                })
                .collect();
            workers
                .into_iter()
                .flat_map(|w| w.join().unwrap_or_default())
                .collect()
        });

        // Best-scoring location per document; widen the window only when copies crowd it.
        let by_score = |a: &(f64, u32), b: &(f64, u32)| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1));
        let mut window = (limit * 4).max(64);
        loop {
            let top = if cands.len() > window {
                cands.select_nth_unstable_by(window - 1, by_score);
                &mut cands[..window]
            } else {
                &mut cands[..]
            };
            top.sort_by(by_score);
            let mut seen = std::collections::HashSet::new();
            let picked: Vec<u32> = top
                .iter()
                .filter(|(_, i)| seen.insert(self.doc_key(*i)))
                .map(|&(_, i)| i)
                .take(limit)
                .collect();
            if picked.len() >= limit || window >= cands.len() {
                return picked.into_iter().map(|i| self.hit(i)).collect();
            }
            window *= 4;
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentHit {
    pub document_key: String,
    pub path: String,
    pub mtime: u64,
    pub line: usize,
    pub snippet: String,
    pub copies: Vec<String>,
    pub copy_count: usize,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentResult {
    pub hits: Vec<ContentHit>,
    /// Documents read so far, newest first; pass as `offset` to continue.
    pub searched: usize,
    pub total: usize,
    /// True when every document was read.
    pub complete: bool,
}

fn snippet_at(bytes: &[u8], at: usize, width: usize) -> (usize, String) {
    let start = bytes[..at]
        .iter()
        .rposition(|&b| b == b'\n')
        .map(|p| p + 1)
        .unwrap_or(0);
    let end = bytes[at..]
        .iter()
        .position(|&b| b == b'\n')
        .map(|p| at + p)
        .unwrap_or(bytes.len());
    let line_no = bytes[..start].iter().filter(|&&b| b == b'\n').count() + 1;
    let mut from = if at - start > width / 3 {
        at - width / 3
    } else {
        start
    };
    while from > start && (bytes[from] & 0xC0) == 0x80 {
        from -= 1;
    }
    let mut to = (from + width).min(end);
    while to < end && (bytes[to] & 0xC0) == 0x80 {
        to -= 1;
    }
    let mut text = String::from_utf8_lossy(&bytes[from..to]).trim().to_string();
    if from > start {
        text.insert(0, '…');
    }
    if to < end {
        text.push('…');
    }
    (line_no, text)
}

fn token_regexes(query: &str) -> Vec<Regex> {
    query
        .split_whitespace()
        .filter_map(|t| {
            RegexBuilder::new(&regex::escape(t))
                .case_insensitive(true)
                .build()
                .ok()
        })
        .collect()
}

impl Library {
    /// Reads documents newest first, starting at `offset`, and keeps those containing every
    /// query word. Copies are read once. `stop` lets a newer query abort this one.
    pub fn search_content(
        &self,
        query: &str,
        offset: usize,
        limit: usize,
        budget: Duration,
        threads: usize,
        stop: &(dyn Fn() -> bool + Sync),
    ) -> ContentResult {
        let res = token_regexes(query);
        let total = self.recent.len();
        let offset = offset.min(total);
        if res.is_empty() {
            return ContentResult {
                hits: vec![],
                searched: offset,
                total,
                complete: true,
            };
        }
        let deadline = Instant::now() + budget;
        let next = AtomicUsize::new(offset);
        let found_count = AtomicUsize::new(0);
        let hits: Mutex<Vec<(u32, usize, String)>> = Mutex::new(Vec::new());
        std::thread::scope(|s| {
            for _ in 0..threads.max(1) {
                s.spawn(|| {
                    let mut bytes = Vec::new();
                    loop {
                        if found_count.load(Ordering::Relaxed) >= limit
                            || Instant::now() > deadline
                            || stop()
                        {
                            break;
                        }
                        // Every index handed out is read to the end, so `next` is an exact resume point.
                        let k = next.fetch_add(1, Ordering::Relaxed);
                        let Some(&i) = self.recent.get(k) else { break };
                        for j in std::iter::once(i)
                            .chain(self.group(i).iter().copied().filter(|&j| j != i))
                        {
                            let e = &self.entries[j as usize];
                            if e.size > MAX_CONTENT_BYTES {
                                break;
                            }
                            let Ok(file) =
                                open_regular(self.path(if e.link == NONE { j } else { e.link }))
                            else {
                                continue;
                            };
                            let Ok(meta) = file.metadata() else { continue };
                            let unchanged = e.mtime == mtime(&meta) && e.size == meta.len();
                            if j != i && !unchanged {
                                continue;
                            }
                            bytes.clear();
                            if file
                                .take(MAX_CONTENT_BYTES + 1)
                                .read_to_end(&mut bytes)
                                .is_err()
                                || bytes.len() as u64 > MAX_CONTENT_BYTES
                            {
                                continue;
                            }
                            if let Some(first) = res[0]
                                .find(&bytes)
                                .filter(|_| res[1..].iter().all(|r| r.is_match(&bytes)))
                            {
                                let (line, snippet) = snippet_at(&bytes, first.start(), 140);
                                found_count.fetch_add(1, Ordering::Relaxed);
                                if let Ok(mut h) = hits.lock() {
                                    h.push((j, line, snippet));
                                }
                                break;
                            }
                            if unchanged {
                                break;
                            }
                        }
                    }
                });
            }
        });
        let searched = next.into_inner().min(total);
        let mut found = hits.into_inner().unwrap_or_default();
        let name_tokens = tokens_of(query);
        // Title matches first, then newest.
        found.sort_by_key(|(i, _, _)| {
            let e = &self.entries[*i as usize];
            let name = self.name(e);
            (
                !name_tokens.iter().any(|t| contains_ci(name, t)),
                std::cmp::Reverse(e.mtime),
            )
        });
        ContentResult {
            hits: found
                .into_iter()
                .map(|(i, line, snippet)| {
                    let NameHit {
                        document_key,
                        path,
                        mtime,
                        copies,
                        copy_count,
                        ..
                    } = self.hit(i);
                    ContentHit {
                        document_key,
                        path,
                        mtime,
                        line,
                        snippet,
                        copies,
                        copy_count,
                    }
                })
                .collect(),
            searched,
            total,
            complete: searched >= total,
        }
    }
}

const CACHE_MAGIC: &str = "mdmaster-library\t4";

impl Library {
    /// Writes the library atomically (temp file + rename): a folder table, then files.
    pub fn save(&self, path: &Path, scope: &str, cancel: &AtomicBool) -> std::io::Result<()> {
        let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options.open(&tmp)?;
        let id = |v: u32| {
            if v == NONE {
                "-".to_string()
            } else {
                v.to_string()
            }
        };
        let result = (|| {
            let mut w = std::io::BufWriter::with_capacity(1 << 20, file);
            writeln!(
                w,
                "{CACHE_MAGIC}\t{scope}\t{}\t{}\t{}",
                self.scanned_at,
                self.dirs.len(),
                self.entries.len()
            )?;
            for d in &self.dirs {
                writeln!(w, "{}\t{}", id(d.parent), self.text(d.name))?;
            }
            for e in &self.entries {
                if cancel.load(Ordering::Relaxed) {
                    return Err(std::io::ErrorKind::Interrupted.into());
                }
                writeln!(
                    w,
                    "{}\t{}\t{}\t{}\t{}\t{}\t{}",
                    e.dir,
                    self.name(e),
                    e.size,
                    e.mtime,
                    e.hash,
                    id(e.link),
                    e.is_link as u8
                )?;
            }
            w.into_inner().map_err(|e| e.into_error())?.sync_all()?;
            if cancel.load(Ordering::Acquire) {
                return Err(std::io::ErrorKind::Interrupted.into());
            }
            std::fs::rename(&tmp, path)
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(tmp);
        }
        result
    }

    pub fn load(path: &Path, scope: &str) -> Option<Library> {
        let file = std::fs::File::open(path).ok()?;
        let file_len = file.metadata().ok()?.len();
        let mut lines = BufReader::with_capacity(1 << 20, file).lines();
        let header = lines.next()?.ok()?;
        let mut head = header
            .strip_prefix(CACHE_MAGIC)?
            .trim_start_matches('\t')
            .split('\t');
        if head.next()? != scope {
            return None;
        }
        let scanned_at: u64 = head.next()?.parse().ok()?;
        let n_dirs: usize = head.next()?.parse().ok()?;
        let n_entries: usize = head.next()?.parse().ok()?;
        if n_dirs.checked_add(n_entries)? as u64 > file_len / 3 {
            return None;
        }
        let parse_id = |s: &str| {
            if s == "-" {
                Some(NONE)
            } else {
                s.parse::<u32>().ok()
            }
        };
        let mut b = Builder::default();
        b.lib.dirs.reserve_exact(n_dirs);
        b.lib.entries.reserve_exact(n_entries);
        for d in 0..n_dirs {
            let line = lines.next()?.ok()?;
            let (parent, name) = line.split_once('\t')?;
            let parent = parse_id(parent)?;
            if parent != NONE && parent as usize >= d {
                return None;
            }
            let (depth, demote) = match parent {
                NONE => (0, demote_segment(name)),
                p => {
                    let pd = &b.lib.dirs[p as usize];
                    (pd.depth + 1, pd.demote.saturating_add(demote_segment(name)))
                }
            };
            let name = b.span(name);
            b.lib.dirs.push(Dir {
                parent,
                name,
                depth,
                demote,
            });
        }
        for _ in 0..n_entries {
            let line = lines.next()?.ok()?;
            let mut c = line.split('\t');
            let dir: u32 = c.next()?.parse().ok()?;
            let name = c.next()?;
            let (size, mtime, hash) = (
                c.next()?.parse().ok()?,
                c.next()?.parse().ok()?,
                c.next()?.parse().ok()?,
            );
            let link = parse_id(c.next()?)?;
            let is_link = c.next()? == "1";
            if dir as usize >= n_dirs || (link != NONE && link as usize >= n_entries) {
                return None;
            }
            let name = b.span(name);
            b.lib.entries.push(Entry {
                dir,
                name,
                is_link,
                size,
                mtime,
                hash,
                link,
            });
        }
        let mut lib = b.lib;
        lib.scanned_at = scanned_at;
        lib.finish();
        Some(lib)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn write(root: &Path, rel: &str, body: &str) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, body).unwrap();
    }

    fn scan_files(root: &Path) -> Vec<MdFile> {
        let sink = Mutex::new(Vec::new());
        let found = AtomicUsize::new(0);
        // Symlink targets are canonical; macOS temp dirs live behind /var → /private/var.
        scan(
            &[fs::canonicalize(root).unwrap()],
            2,
            &sink,
            &found,
            &AtomicBool::new(false),
        );
        let mut files = sink.into_inner().unwrap();
        assert_eq!(found.load(Ordering::Relaxed), files.len());
        fill_hashes(&mut files, None, 2, &AtomicBool::new(false));
        files
    }

    fn build_lib(root: &Path) -> Library {
        Library::build(scan_files(root), 1)
    }

    fn fixture() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        write(&root, "notes/Plan.md", "# Plan\nship the library panel\n");
        write(&root, "project/README.md", "# Readme\nalpha beta\n");
        write(&root, "project-wt-copy/README.md", "# Readme\nalpha beta\n");
        write(&root, "archive/old/README.md", "# Readme\nalpha beta\n");
        write(&root, "other/README.md", "# Readme\nalpha gamm\n"); // same size, other content
        write(&root, "project/node_modules/pkg/README.md", "# dep\n");
        write(&root, "Library/Caches/x.md", "# cache\n");
        write(&root, "notes/todo.txt", "not markdown");
        write(&root, "notes/AGENTS.md", "# Agents\nrules here\n");
        #[cfg(unix)]
        std::os::unix::fs::symlink("AGENTS.md", root.join("notes/CLAUDE.md")).unwrap();
        dir
    }

    #[test]
    fn scan_skips_dependency_and_library_folders() {
        let dir = fixture();
        let lib = build_lib(dir.path());
        let paths: Vec<String> = lib.paths().collect();
        assert!(paths.iter().all(|p| !p.contains("node_modules")
            && !p.contains("/Library/")
            && !p.ends_with(".txt")));
        assert_eq!(lib.len(), if cfg!(unix) { 7 } else { 6 });
        let mut sorted = paths.clone();
        sorted.sort();
        assert_eq!(paths, sorted, "entries keep path order");
    }

    #[test]
    fn exact_copies_collapse_into_one_document() {
        let dir = fixture();
        let lib = build_lib(dir.path());
        let hits = lib.search_names("readme", 10, &HashMap::new());
        assert_eq!(hits.len(), 2, "three identical copies + one different file");
        let grouped = hits.iter().find(|h| h.copy_count == 2).expect("copy group");
        assert!(
            grouped.path.ends_with("/project/README.md"),
            "working copy is primary: {}",
            grouped.path
        );
        assert_eq!(grouped.copies.len(), 2);
        assert!(hits
            .iter()
            .any(|h| h.path.ends_with("/other/README.md") && h.copies.is_empty()));
    }

    #[cfg(unix)]
    #[test]
    fn symlink_is_another_location_of_its_target() {
        let dir = fixture();
        let lib = build_lib(dir.path());
        let hits = lib.search_names("agents", 10, &HashMap::new());
        assert_eq!(hits.len(), 1);
        assert!(hits[0].path.ends_with("/AGENTS.md"));
        assert!(hits[0].copies[0].ends_with("/CLAUDE.md"));
        // Searching the link name shows the link location first.
        let hits = lib.search_names("claude", 10, &HashMap::new());
        assert!(hits[0].path.ends_with("/CLAUDE.md") && hits[0].copies[0].ends_with("/AGENTS.md"));
    }

    #[test]
    fn renamed_copies_group_and_content_survives_a_removed_primary() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "notes/Plan.md", "the unique phrase\n");
        write(root, "archive/Renamed.md", "the unique phrase\n");
        let lib = build_lib(root);
        let names = lib.search_names("", 10, &HashMap::new());
        assert_eq!(names.len(), 1);
        assert!(names[0].path.ends_with("Plan.md"));
        fs::remove_file(&names[0].path).unwrap();
        let found =
            lib.search_content("unique phrase", 0, 10, Duration::from_secs(5), 2, &|| false);
        assert_eq!(found.hits.len(), 1);
        assert!(found.hits[0].path.ends_with("Renamed.md"));
    }

    #[cfg(unix)]
    #[test]
    fn scan_does_not_index_symlinks_outside_the_scope() {
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        write(other.path(), "outside.md", "not in scope");
        std::os::unix::fs::symlink(other.path().join("outside.md"), dir.path().join("link.md"))
            .unwrap();
        assert!(build_lib(dir.path()).is_empty());
    }

    #[test]
    fn copy_pages_and_content_share_the_same_document_key() {
        let dir = fixture();
        let lib = build_lib(dir.path());
        let hits = lib.search_names("wt-copy readme", 10, &HashMap::new());
        let hit = &hits[0];
        let first = lib.copy_paths(&hit.path, 0, 1);
        let last = lib.copy_paths(&hit.path, 1, 1);
        assert_eq!([first, last].concat(), hit.copies);
        assert!(lib.copy_paths(&hit.path, 2, 1).is_empty());
        let result = lib.search_content("alpha beta", 0, 10, Duration::from_secs(5), 2, &|| false);
        assert_ne!(result.hits[0].path, hit.path);
        assert_eq!(result.hits[0].document_key, hit.document_key);
    }

    #[test]
    fn name_search_requires_all_words_and_prefers_matching_copy() {
        let dir = fixture();
        let lib = build_lib(dir.path());
        let hits = lib.search_names("wt-copy readme", 10, &HashMap::new());
        assert_eq!(hits.len(), 1);
        assert!(hits[0].path.contains("project-wt-copy"));
        assert!(lib
            .search_names("plan nothing-like-this", 10, &HashMap::new())
            .is_empty());
        assert!(lib.search_names("PLAN", 10, &HashMap::new())[0]
            .path
            .ends_with("Plan.md"));
        // Path-style queries split into words.
        assert!(lib.search_names("notes/plan", 10, &HashMap::new())[0]
            .path
            .ends_with("notes/Plan.md"));
    }

    #[test]
    fn content_search_matches_all_words_case_insensitively_once_per_document() {
        let dir = fixture();
        let lib = build_lib(dir.path());
        let r = lib.search_content("ALPHA beta", 0, 10, Duration::from_secs(5), 2, &|| false);
        assert!(r.complete);
        assert_eq!(r.hits.len(), 1, "copies are read once: {:?}", r.hits);
        assert_eq!(r.hits[0].line, 2);
        assert_eq!(r.hits[0].snippet, "alpha beta");
        assert_eq!(r.hits[0].copy_count, 2);
        let stopped = lib.search_content("alpha", 0, 10, Duration::from_secs(5), 2, &|| true);
        assert!(!stopped.complete && stopped.hits.is_empty() && stopped.searched == 0);
    }

    #[test]
    fn content_search_resumes_where_it_stopped() {
        let dir = fixture();
        let lib = build_lib(dir.path());
        let mut offset = 0;
        let mut seen = Vec::new();
        for _ in 0..10 {
            let r = lib.search_content("readme", offset, 1, Duration::from_secs(5), 1, &|| false);
            seen.extend(r.hits.into_iter().map(|h| h.path));
            offset = r.searched;
            if r.complete {
                break;
            }
        }
        seen.sort();
        assert_eq!(seen.len(), 2, "both README documents, each once: {seen:?}");
    }

    #[test]
    fn cache_roundtrip_keeps_groups_and_reuses_hashes() {
        let dir = fixture();
        let files = scan_files(dir.path());
        let lib = Library::build(files.clone(), 1);
        let cache = dir.path().join("lib.tsv");
        lib.save(&cache, "fixture", &AtomicBool::new(false))
            .unwrap();
        let loaded = Library::load(&cache, "fixture").unwrap();
        assert_eq!(
            loaded.paths().collect::<Vec<_>>(),
            lib.paths().collect::<Vec<_>>()
        );
        assert_eq!(loaded.doc_count(), lib.doc_count());
        assert!(loaded.same_data_as(&lib));
        assert_eq!(loaded.search_names("readme", 10, &HashMap::new()).len(), 2);

        let mut rescanned: Vec<MdFile> = files
            .iter()
            .map(|f| MdFile {
                hash: 0,
                ..f.clone()
            })
            .collect();
        fs::remove_file(dir.path().join("project/README.md")).unwrap(); // a reread would now fail
        fill_hashes(&mut rescanned, Some(&loaded), 2, &AtomicBool::new(false));
        assert_eq!(rescanned, files);
    }

    #[test]
    fn empty_query_lists_frecent_then_newest() {
        let dir = fixture();
        let lib = build_lib(dir.path());
        let plan = lib.paths().find(|p| p.ends_with("Plan.md")).unwrap();
        let boost = HashMap::from([(plan.clone(), 1.0)]);
        let hits = lib.search_names("", 3, &boost);
        assert_eq!(hits[0].path, plan);
        assert_eq!(hits.len(), 3);
    }
}

#[cfg(test)]
mod manual_index_tests {
    use super::*;

    #[test]
    fn cancellation_stops_walk_and_hashing_and_preserves_completed_cache() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let file = root.join("one.md");
        std::fs::write(&file, "private content").unwrap();
        std::fs::copy(&file, root.join("two.md")).unwrap();
        let stopped = AtomicBool::new(true);
        let sink = Mutex::default();
        let found = AtomicUsize::new(0);
        let roots = [root.clone()];
        assert!(!scan(&roots, 2, &sink, &found, &stopped));
        assert_eq!(found.load(Ordering::Relaxed), 0);
        let running = AtomicBool::new(false);
        assert!(scan(&roots, 2, &sink, &found, &running));
        let mut files = sink.into_inner().unwrap();
        assert_eq!(files.len(), 2);
        fill_hashes(&mut files, None, 2, &stopped);
        assert!(files.iter().all(|f| f.hash == 0));
        let path = root.join("index.tsv");
        Library::build(files, 1)
            .save(&path, "one", &running)
            .unwrap();
        assert!(Library::build(vec![], 2)
            .save(&path, "one", &stopped)
            .is_err());
        assert_eq!(Library::load(&path, "one").unwrap().len(), 2);
        assert!(Library::load(&path, "two").is_none());
        assert!(!std::fs::read_to_string(path)
            .unwrap()
            .contains("private content"));
    }
}
