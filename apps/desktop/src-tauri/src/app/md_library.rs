use mdviewy_file_search::md_library::{self, Library};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;
use tauri::{AppHandle, Manager, WebviewWindow};

#[derive(Clone)]
struct Snapshot {
    lib: Arc<Library>,
    revision: u64,
}

#[derive(Default)]
struct State {
    loaded: bool,
    roots: Vec<PathBuf>,
    snapshot: Option<Snapshot>,
    revision: u64,
    scanning: bool,
    error: Option<String>,
}

#[derive(Default)]
struct Shared {
    state: Mutex<State>,
    cancel: AtomicBool,
    found: AtomicUsize,
    content_queries: Mutex<HashMap<String, Weak<AtomicBool>>>,
}

fn shared() -> &'static Shared {
    static SHARED: OnceLock<Shared> = OnceLock::new();
    SHARED.get_or_init(Shared::default)
}

fn walk_threads() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get() / 2)
        .unwrap_or(2)
        .clamp(2, 6)
}

fn snapshot() -> Option<Snapshot> {
    shared().state.lock().ok()?.snapshot.clone()
}

fn current() -> Option<Arc<Library>> {
    snapshot().map(|s| s.lib)
}

fn cancel_content(label: &str) {
    if let Ok(mut queries) = shared().content_queries.lock() {
        if let Some(old) = queries.remove(label).and_then(|w| w.upgrade()) {
            old.store(true, Ordering::Relaxed);
        }
    }
}

fn normalize(mut paths: Vec<PathBuf>) -> Vec<PathBuf> {
    paths.sort();
    let mut roots: Vec<PathBuf> = Vec::new();
    for path in paths {
        if !roots.last().is_some_and(|root| path.starts_with(root)) {
            roots.push(path);
        }
    }
    roots
}

const CACHE: &str = "md-library-selected.tsv";
const CONFIG: &str = "md-library-roots.json";

impl State {
    fn publish(&mut self, lib: Library) {
        self.revision += 1;
        self.snapshot = Some(Snapshot {
            lib: Arc::new(lib),
            revision: self.revision,
        });
    }

    fn load(&mut self, dir: &Path) -> anyhow::Result<()> {
        if self.loaded {
            return Ok(());
        }
        let path = dir.join(CONFIG);
        if path.try_exists()? {
            self.roots = serde_json::from_slice(&std::fs::read(path)?)?;
            if !self.roots.is_empty() {
                let scope = serde_json::to_string(&self.roots)?;
                if let Some(lib) = Library::load(&dir.join(CACHE), &scope) {
                    self.publish(lib);
                }
            }
        }
        self.loaded = true;
        Ok(())
    }

    fn select(&mut self, dir: &Path, paths: Vec<PathBuf>) -> anyhow::Result<()> {
        anyhow::ensure!(!self.scanning, "Stop indexing before changing folders");
        let mut roots = Vec::new();
        for path in paths {
            if self.roots.contains(&path) {
                roots.push(path);
                continue;
            }
            anyhow::ensure!(path.is_absolute() && path.is_dir(), "Folder unavailable");
            roots.push(path.canonicalize()?);
        }
        let roots = normalize(roots);
        if roots == self.roots {
            return Ok(());
        }
        std::fs::create_dir_all(dir)?;
        let mut config = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer(&mut config, &roots)?;
        config.as_file().sync_all()?;
        config.persist(dir.join(CONFIG))?;
        self.roots = roots;
        self.snapshot = None;
        self.error = None;
        Ok(())
    }

    fn status(&self, found: usize) -> LibraryStatus {
        let lib = self.snapshot.as_ref().map(|s| &s.lib);
        LibraryStatus {
            ready: lib.is_some(),
            revision: self.snapshot.as_ref().map_or(0, |s| s.revision),
            scanning: self.scanning,
            found,
            files: lib.map_or(0, |l| l.len()),
            docs: lib.map_or(0, |l| l.doc_count()),
            scanned_at: lib.map_or(0, |l| l.scanned_at),
            roots: self.roots.clone(),
            error: self.error.clone(),
        }
    }
}

impl Shared {
    fn build(
        &self,
        dir: &Path,
        roots: &[PathBuf],
        previous: Option<&Library>,
    ) -> anyhow::Result<Library> {
        let sink = Mutex::default();
        let threads = walk_threads();
        anyhow::ensure!(
            !roots.is_empty() && md_library::scan(roots, threads, &sink, &self.found, &self.cancel),
            "Folder unavailable or scan interrupted"
        );
        let mut files = sink
            .into_inner()
            .map_err(|_| anyhow::anyhow!("Scan failed"))?;
        md_library::fill_hashes(&mut files, previous, threads, &self.cancel);
        anyhow::ensure!(!self.cancel.load(Ordering::Acquire), "Stopped");
        let lib = Library::build(files, md_library::now_secs());
        let cache = dir.join(CACHE);
        if !previous.is_some_and(|old| lib.same_data_as(old)) || !cache.is_file() {
            lib.save(&cache, &serde_json::to_string(roots)?, &self.cancel)?;
        }
        Ok(lib)
    }

    fn start(&'static self, state: &mut State, dir: PathBuf) -> anyhow::Result<()> {
        anyhow::ensure!(!state.roots.is_empty(), "Select a folder first");
        if state.scanning {
            return Ok(());
        }
        let roots = state.roots.clone();
        let old = state.snapshot.clone();
        self.cancel.store(false, Ordering::Release);
        self.found.store(0, Ordering::Relaxed);
        std::thread::Builder::new()
            .name("md-library-scan".into())
            .spawn(move || {
                let result = self.build(&dir, &roots, old.as_ref().map(|s| s.lib.as_ref()));
                if let Ok(mut state) = self.state.lock() {
                    match result {
                        Ok(lib) => state.publish(lib),
                        Err(e) if !self.cancel.load(Ordering::Acquire) => {
                            state.error = Some(e.to_string())
                        }
                        Err(_) => (),
                    }
                    state.scanning = false;
                }
            })?;
        state.error = None;
        state.scanning = true;
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryStatus {
    ready: bool,
    revision: u64,
    scanning: bool,
    found: usize,
    files: usize,
    docs: usize,
    scanned_at: u64,
    roots: Vec<PathBuf>,
    error: Option<String>,
}

pub mod cmd {
    use super::*;
    use mdviewy_file_search::md_library::{ContentResult, NameHit};
    use tauri::command;

    enum Action {
        Status,
        Select(Vec<PathBuf>),
        Start,
        Stop,
    }

    async fn update(app: AppHandle, action: Action) -> Result<LibraryStatus, String> {
        let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
        tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
            let shared = shared();
            let mut state = shared
                .state
                .lock()
                .map_err(|_| anyhow::anyhow!("Library unavailable"))?;
            state.load(&dir)?;
            match action {
                Action::Status => (),
                Action::Start => shared.start(&mut state, dir)?,
                Action::Stop => shared.cancel.store(true, Ordering::Release),
                Action::Select(roots) => {
                    state.select(&dir, roots)?;
                    if let Ok(mut queries) = shared.content_queries.lock() {
                        for flag in queries.drain().filter_map(|(_, weak)| weak.upgrade()) {
                            flag.store(true, Ordering::Release);
                        }
                    }
                }
            }
            Ok(state.status(shared.found.load(Ordering::Relaxed)))
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
    }

    #[command]
    pub async fn md_library_status(app: AppHandle) -> Result<LibraryStatus, String> {
        update(app, Action::Status).await
    }
    #[command]
    pub async fn md_library_select(
        app: AppHandle,
        roots: Vec<PathBuf>,
    ) -> Result<LibraryStatus, String> {
        update(app, Action::Select(roots)).await
    }
    #[command]
    pub async fn md_library_refresh(app: AppHandle) -> Result<LibraryStatus, String> {
        update(app, Action::Start).await
    }
    #[command]
    pub async fn md_library_stop(app: AppHandle) -> Result<LibraryStatus, String> {
        update(app, Action::Stop).await
    }

    #[command]
    pub async fn md_library_search(
        query: String,
        limit: usize,
        boost: HashMap<String, f64>,
    ) -> Vec<NameHit> {
        let Some(lib) = current() else {
            return Vec::new();
        };
        tokio::task::spawn_blocking(move || lib.search_names(&query, limit.min(500), &boost))
            .await
            .unwrap_or_default()
    }

    #[command]
    pub async fn md_library_copies(path: String, offset: usize) -> Result<Vec<String>, String> {
        let lib = current().ok_or("Markdown index is not ready")?;
        tokio::task::spawn_blocking(move || lib.copy_paths(&path, offset, 30))
            .await
            .map_err(|e| e.to_string())
    }

    #[command]
    pub fn md_library_cancel_content(window: WebviewWindow) {
        cancel_content(window.label());
    }

    #[command]
    pub async fn md_library_content(
        window: WebviewWindow,
        query: String,
        revision: u64,
        offset: usize,
        limit: usize,
    ) -> Result<ContentResult, String> {
        let snap = snapshot()
            .filter(|s| s.revision == revision)
            .ok_or("Markdown index changed")?;
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut queries = shared().content_queries.lock().map_err(|e| e.to_string())?;
            queries.retain(|_, w| w.strong_count() != 0);
            if let Some(old) = queries
                .insert(window.label().to_owned(), Arc::downgrade(&cancel))
                .and_then(|w| w.upgrade())
            {
                old.store(true, Ordering::Relaxed);
            }
        }
        let threads = walk_threads();
        tokio::task::spawn_blocking(move || {
            snap.lib.search_content(
                &query,
                offset,
                limit.min(300),
                Duration::from_millis(2500),
                threads,
                &|| cancel.load(Ordering::Relaxed),
            )
        })
        .await
        .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn manual_scope_restart_and_cancel() -> anyhow::Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        let a = dir.join("a");
        let b = dir.join("b");
        fs::create_dir_all(a.join("sub"))?;
        fs::create_dir(&b)?;
        fs::write(a.join("a.md"), "first")?;
        fs::write(b.join("b.md"), "second")?;
        let worker = Shared::default();
        let mut state = State::default();
        fs::write(dir.join("md-library.tsv"), "legacy")?;
        state.load(dir)?;
        assert!(state.roots.is_empty() && state.snapshot.is_none() && !state.scanning);
        state.select(dir, vec![a.join("sub"), a.clone(), b.clone()])?;
        assert_eq!(state.roots.len(), 2);
        let lib = worker.build(dir, &state.roots, None)?;
        assert_eq!(lib.len(), 2);
        state.publish(lib);
        worker.cancel.store(true, Ordering::Release);
        assert!(worker.build(dir, &state.roots, None).is_err());
        let mut restart = State::default();
        restart.load(dir)?;
        assert_eq!(restart.status(0).files, 2);
        assert!(!restart.scanning);
        restart.select(dir, vec![b.clone()])?;
        assert!(restart.snapshot.is_none());
        let mut changed = State::default();
        changed.load(dir)?;
        assert!(changed.snapshot.is_none());
        worker.cancel.store(false, Ordering::Release);
        let lib = worker.build(dir, &changed.roots, None)?;
        assert_eq!(
            lib.paths().collect::<Vec<_>>(),
            vec![b.canonicalize()?.join("b.md").to_string_lossy()]
        );
        Ok(())
    }
}
