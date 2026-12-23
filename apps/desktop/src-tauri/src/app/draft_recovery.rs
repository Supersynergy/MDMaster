//! Opaque, bounded recovery records. Neither paths nor document names cross IPC.
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;
use tempfile::NamedTempFile;

const MAX_CIPHER: usize = 1024 * 1024 + 16;
const MAX_TOTAL: u64 = 24 * 1024 * 1024;
// magic/version, generation, timestamp, saved flag; then salt, IV and AES-GCM output.
const META: usize = 21;
const HEADER: usize = META + 16 + 12;
const ERROR: &str = "Draft unavailable";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Record {
    id: String,
    version: u8,
    generation: u64,
    salt: String,
    iv: String,
    cipher: String,
}
#[derive(Serialize)]
pub struct Info {
    id: String,
    generation: u64,
    time: u64,
    size: u64,
    saved: bool,
}

fn check(ok: bool) -> io::Result<()> {
    if ok {
        Ok(())
    } else {
        Err(io::ErrorKind::InvalidData.into())
    }
}
fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}
fn private(meta: &fs::Metadata) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        check(meta.mode() & 0o077 == 0 && (!meta.is_file() || meta.nlink() == 1))?;
    }
    check(!meta.is_symlink())
}
fn open(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(0x20000000); // Darwin O_NOFOLLOW_ANY, including ancestors
    }
    let meta = path.symlink_metadata()?;
    private(&meta)?;
    check(meta.is_file())?;
    let file = options.open(path)?;
    private(&file.metadata()?)?;
    Ok(file)
}

struct Store(PathBuf);
impl Store {
    fn root(app: &tauri::AppHandle) -> Result<Self, &'static str> {
        app.path()
            .app_local_data_dir()
            .map(|p| Self(p.join("private-drafts-v1")))
            .map_err(|_| ERROR)
    }
    // Listing on first launch must not create even an empty directory.
    fn directory(&self, create: bool) -> io::Result<bool> {
        check(self.0.is_absolute())?;
        let mut path = PathBuf::new();
        for part in self.0.components() {
            path.push(part);
            let meta = match path.symlink_metadata() {
                Ok(m) => m,
                Err(e) if e.kind() == io::ErrorKind::NotFound => {
                    if !create {
                        return Ok(false);
                    }
                    let mut builder = fs::DirBuilder::new();
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::DirBuilderExt;
                        builder.mode(0o700);
                    }
                    builder.create(&path)?;
                    path.symlink_metadata()?
                }
                Err(e) => return Err(e),
            };
            check(meta.is_dir() && !meta.is_symlink())?;
            if path == self.0 {
                private(&meta)?;
            }
        }
        Ok(true)
    }
    fn path(&self, id: &str) -> io::Result<PathBuf> {
        check(valid_id(id))?;
        Ok(self.0.join(format!("{id}.draft")))
    }
    fn header(&self, id: &str) -> io::Result<(Info, File)> {
        let mut file = open(&self.path(id)?)?;
        let len = file.metadata()?.len();
        check(((HEADER + 16) as u64..=(HEADER + MAX_CIPHER) as u64).contains(&len))?;
        let mut buf = [0; META];
        file.read_exact(&mut buf)?;
        check(&buf[..4] == b"MDD1" && buf[20] <= 1)?;
        let generation = u64::from_be_bytes(buf[4..12].try_into().unwrap());
        check((1..=9_007_199_254_740_991).contains(&generation))?;
        Ok((
            Info {
                id: id.into(),
                generation,
                time: u64::from_be_bytes(buf[12..20].try_into().unwrap()),
                size: len - (HEADER + 16) as u64,
                saved: buf[20] == 1,
            },
            file,
        ))
    }
    fn list(&self) -> io::Result<Vec<Info>> {
        if !self.directory(false)? {
            return Ok(vec![]);
        }
        let mut items = Vec::new();
        for entry in fs::read_dir(&self.0)? {
            let path = entry?.path();
            if path.extension().is_some_and(|ext| ext == "draft") {
                if let Some(id) = path.file_stem().and_then(|v| v.to_str()) {
                    if let Ok((info, _)) = self.header(id) {
                        items.push(info);
                    }
                }
            }
            check(items.len() <= 20)?;
        }
        items.sort_by_key(|i| std::cmp::Reverse(i.time));
        Ok(items)
    }
    fn read(&self, id: &str) -> io::Result<Record> {
        check(self.directory(false)?)?;
        let (info, mut file) = self.header(id)?;
        let mut salt = [0; 16];
        let mut iv = [0; 12];
        let mut cipher = vec![0; info.size as usize + 16];
        file.read_exact(&mut salt)?;
        file.read_exact(&mut iv)?;
        file.read_exact(&mut cipher)?;
        Ok(Record {
            id: info.id,
            version: 1,
            generation: info.generation,
            salt: B64.encode(salt),
            iv: B64.encode(iv),
            cipher: B64.encode(cipher),
        })
    }
    // Serialize the quota/generation check and publication across windows and processes.
    fn lock(&self) -> io::Result<File> {
        let path = self.0.join(".lock");
        let mut options = OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let lock = match options.open(&path) {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => open(&path)?,
            Err(e) => return Err(e),
        };
        lock.lock()?;
        Ok(lock)
    }
    fn publish(&self, target: &Path, bytes: &[u8]) -> io::Result<()> {
        let mut count = 0;
        let mut total = bytes.len() as u64;
        for entry in fs::read_dir(&self.0)? {
            let entry = entry?;
            let meta = entry.metadata()?;
            check(meta.is_file())?;
            private(&meta)?;
            total = total
                .checked_add(meta.len())
                .ok_or(io::ErrorKind::InvalidData)?;
            check(total <= MAX_TOTAL)?; // includes unfinished writes and staging space
            if entry.path() != target && entry.path().extension().is_some_and(|x| x == "draft") {
                count += 1;
                check(count < 20)?;
            }
        }
        let mut tmp = NamedTempFile::new_in(&self.0)?;
        tmp.write_all(bytes)?;
        tmp.as_file().sync_all()?;
        tmp.persist(target).map_err(|e| e.error)?;
        #[cfg(unix)]
        File::open(&self.0)?.sync_all()?;
        Ok(())
    }
    fn store(&self, record: Record) -> io::Result<()> {
        let path = self.path(&record.id)?;
        check(
            record.version == 1
                && (1..=9_007_199_254_740_991).contains(&record.generation)
                && record.salt.len() == 24
                && record.iv.len() == 16
                && record.cipher.len() <= MAX_CIPHER.div_ceil(3) * 4,
        )?;
        let decode = |s: String| B64.decode(s).map_err(|_| io::ErrorKind::InvalidData);
        let salt = decode(record.salt)?;
        let iv = decode(record.iv)?;
        let cipher = decode(record.cipher)?;
        check(salt.len() == 16 && iv.len() == 12 && (16..=MAX_CIPHER).contains(&cipher.len()))?;
        self.directory(true)?;
        let _lock = self.lock()?;
        if path.try_exists()? {
            let (prev, mut file) = self.header(&record.id)?;
            let mut prefix = [0; 28];
            file.read_exact(&mut prefix)?;
            check(
                prev.generation < record.generation && prefix[..16] == salt && prefix[16..] != iv,
            )?;
        }
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| io::ErrorKind::InvalidData)?
            .as_millis() as u64;
        let mut bytes = Vec::with_capacity(HEADER + cipher.len());
        bytes.extend(b"MDD1");
        bytes.extend(record.generation.to_be_bytes());
        bytes.extend(time.to_be_bytes());
        bytes.push(0);
        bytes.extend(salt);
        bytes.extend(iv);
        bytes.extend(cipher);
        self.publish(&path, &bytes)
    }
    fn mark(&self, id: &str, generation: u64) -> io::Result<()> {
        let path = self.path(id)?;
        check(self.directory(false)?)?;
        let _lock = self.lock()?;
        let (info, _) = self.header(id)?;
        check(generation == info.generation)?;
        if info.saved {
            return Ok(());
        }
        let mut bytes = vec![0; HEADER + info.size as usize + 16];
        open(&path)?.read_exact(&mut bytes)?;
        bytes[20] = 1;
        self.publish(&path, &bytes)
    }
}

#[tauri::command]
pub async fn list_drafts(app: tauri::AppHandle) -> Result<Vec<Info>, &'static str> {
    Store::root(&app)?.list().map_err(|_| ERROR)
}
#[tauri::command]
pub async fn read_draft(app: tauri::AppHandle, id: String) -> Result<Record, &'static str> {
    Store::root(&app)?.read(&id).map_err(|_| ERROR)
}
#[tauri::command]
pub async fn store_draft(app: tauri::AppHandle, record: Record) -> Result<(), &'static str> {
    Store::root(&app)?.store(record).map_err(|_| ERROR)
}
#[tauri::command]
pub async fn mark_draft_saved(
    app: tauri::AppHandle,
    id: String,
    generation: u64,
) -> Result<(), &'static str> {
    Store::root(&app)?.mark(&id, generation).map_err(|_| ERROR)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store(dir.path().canonicalize().unwrap().join("drafts"));
        (dir, store)
    }
    fn sample(n: u8, generation: u64) -> Record {
        Record {
            version: 1,
            id: format!("{n:032x}"),
            generation,
            salt: B64.encode([n; 16]),
            iv: B64.encode([generation as u8; 12]),
            cipher: B64.encode([42; 32]),
        }
    }
    #[test]
    fn anonymous_restart_mark_and_limits() {
        let (_dir, store) = setup();
        assert!(store.list().unwrap().is_empty() && !store.0.exists());
        let id = sample(0, 1).id;
        for n in 0..20 {
            store.store(sample(n, 1)).unwrap();
        }
        assert!(store.store(sample(20, 1)).is_err());
        store.store(sample(0, 2)).unwrap();
        assert!(store.mark(&id, 1).is_err());
        store.mark(&id, 2).unwrap();
        let reopened = Store(store.0);
        let items = reopened.list().unwrap();
        assert_eq!(items.len(), 20);
        assert!(items.iter().any(|i| i.id == id && i.saved && i.size == 16));
        assert_eq!(reopened.read(&id).unwrap().cipher, sample(0, 2).cipher);
        let mut large = sample(0, 3);
        large.cipher = B64.encode(vec![0; MAX_CIPHER + 1]);
        assert!(reopened.store(large).is_err());
    }
    #[test]
    fn concurrent_and_interrupted_writes_preserve_latest() {
        let (_dir, store) = setup();
        let id = sample(1, 1).id;
        store.store(sample(1, 1)).unwrap();
        std::thread::scope(|s| {
            s.spawn(|| {
                let _ = store.store(sample(1, 2));
            });
            s.spawn(|| store.store(sample(1, 3)).unwrap());
        });
        assert!(store.store(sample(1, 2)).is_err());
        let interrupted = NamedTempFile::new_in(&store.0).unwrap();
        interrupted.as_file().set_len(MAX_TOTAL).unwrap();
        assert!(store.store(sample(1, 4)).is_err());
        assert_eq!(store.read(&id).unwrap().generation, 3);
        assert_eq!(store.list().unwrap().len(), 1);
    }
    #[test]
    fn malformed_records_and_paths_are_rejected() {
        let (_dir, store) = setup();
        let mut bad = sample(0, 1);
        bad.id = "../escape".into();
        assert!(store.store(bad).is_err() && !store.0.exists());
        let id = sample(1, 1).id;
        store.store(sample(1, 1)).unwrap();
        fs::write(store.path(&id).unwrap(), b"short").unwrap();
        assert!(store.read(&id).is_err() && store.store(sample(1, 2)).is_err());
        assert!(store.list().unwrap().is_empty());
    }
    #[cfg(unix)]
    #[test]
    fn private_and_no_symlinks() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let (dir, store) = setup();
        let id = sample(1, 1).id;
        store.store(sample(1, 1)).unwrap();
        let path = store.path(&id).unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let link = dir.path().canonicalize().unwrap().join("link");
        symlink(&store.0, &link).unwrap();
        assert!(Store(link).read(&id).is_err());
        let other = sample(2, 1).id;
        symlink(&path, store.path(&other).unwrap()).unwrap();
        assert!(store.read(&other).is_err() && store.store(sample(2, 2)).is_err());
        assert_eq!(store.read(&id).unwrap().generation, 1);
    }
}
