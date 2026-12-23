# Changelog

## 0.105.0 — 2026-12-23

- **Editor tabs:** The active document name is now the main heading. Tab titles
  work with the keyboard, show focus and announce unsaved changes. Navigation,
  close, new-tab and more-actions buttons have German and English labels.

- **Local draft recovery:** Use “Protect this draft” in an editable Markdown or
  plain-text tab. Only that tab in this session is covered. After 2 seconds idle
  (at most 15 seconds of continuous typing before capture), MDMaster encrypts
  the latest text with your passphrase in the local app data folder. Until
  confirmation, recent edits can be lost. Sensitive patterns pause protection;
  detection is incomplete. Keep the passphrase: it cannot be reset. Limits:
  1 MiB UTF-8 per draft, 20 records and 24 MiB overall. Stopping, saving or
  discarding does not erase encrypted copies. There is no automatic eviction
  or deletion control. “Recover draft” opens a new unsaved plain-text tab;
  save it explicitly to a new location. The first save of a recovered draft
  and Save Copy after a conflict require an unused destination. If it is taken,
  the draft stays open and the existing file is not replaced.

- **Editor:** Check the last loaded or saved text before replacing a file.
  External edits or deletion pause autosave and offer Save As for the draft.

- **Explorer:** Open a file, folder or recent item directly from the sidebar.
  Filter by name or relative path. The list ranks matches before showing the
  top 1,500. A partial folder view offers to open a smaller folder.
- **Markdown library:** Choose folders and start or stop indexing yourself.
  Text search is off by default. Expand identical files to see every location.
- **Office preview on macOS:** Read DOCX, DOC and ODT files as formatted pages
  using an existing LibreOffice installation. MDMaster never edits the original.

## 0.104.2

- Reading Preview now decodes relative image paths once, so spaces, umlauts and encoded `#` characters resolve to the intended file after Save As and moving a project copy. Markdown references stay relative.

## 0.104.1 — 2026-12-09

- **In-Preview Search (`⌘F`):** Reading Preview now supports instant in-document search with match highlighting, active-match navigation (`Enter`/`Shift+Enter`/`⌘G`), case-sensitivity toggle, safe match capping for 670 KB+ books, and a toolbar search button.
- **Raycast launcher:** Updated `scripts/raycast/open-mdviewy.sh` icon and project bundle paths to `MDMaster.app`.

## 0.104.0 — 2026-12-09

### Product & Stability
- mdviewy is now **MDMaster** (`/Applications/MDMaster.app`, `mdmaster` CLI, and `mdmaster://` deep links). Existing settings, app identifiers, `mdviewy` CLI alias, and `mdviewy://` links remain compatible.
- **Large Markdown books (200 KB – 32 MB):** Eliminated the multi-second main-thread freeze caused by synchronous `docToString` serialization inside editor change events, stopped mounting the hidden WYSIWYG editor during Preview mode, and routed large Markdown files (≥200 KB) to instant Reading Preview and multi-megabyte files (≥2.5 MB) to virtualized Source mode with one-click mode switching.
- **Preview Table of Contents & Frontmatter:** Reading Preview now populates the interactive, scroll-synced Table of Contents and renders leading YAML frontmatter as a clean metadata header.
- **Filenames with leading/trailing spaces:** Preserved exact whitespace in CLI and deep-link file arguments (e.g., ` Book Title .md`) instead of trimming filenames.
- **Desktop reliability:** Ported the non-blocking `setup::init` race guard, active-window/sleep-resume watchdog grace period, `core:window:allow-set-focus` capability, `@tauri-apps/api` listener cleanup patch, and null-safe editor focus handling.
- Closing a tab, window or workspace waits for pending saves; a cancelled or
  failed save keeps the draft open.
- Open UTF-8 and BOM-marked UTF-16 text without changing its encoding on save,
  preserve symlinks, and recognize Markdown suffixes consistently in the
  editor and the system Open With dialog.
- If startup fails, the desktop offers recovery without deleting preferences.

## 0.103.0 — 2026-11-23

### Links

- A plain click now opens a link wherever you only read: the Markdown preview,
  the RTF preview, the sidebar and dialogs. In the rich editor and the source
  editor a click still places the cursor, so editing a link's text stays easy.
  There, hold Cmd (Ctrl on Windows and Linux) and click, or press Cmd/Ctrl+Enter
  with the cursor on the link. Hovering a link shows where it leads and, in the
  editors, which key to hold.
- Links to other Markdown or text files open in a new tab, and a `#heading` at
  the end of the link scrolls to that heading. A `#heading` link alone jumps
  within the document. Other existing files open with the app macOS assigns to
  them. If a file is missing, the message names the path that was tried.
- Web, mail and phone links open in the default app. For safety mdviewy still
  refuses programs and installers (`.app`, `.pkg`, `.command`, `.exe` and
  similar), links to other computers and unknown link types such as
  `javascript:` or `ftp:`.
- Web addresses, `www.` addresses and file paths like `docs/a.md` or
  `~/notes/x.md` in a document now work as links, in the preview, the RTF
  preview and the source editor. A path only counts when the file exists, so
  version numbers, ordinary words and code stay plain text. `[[Wiki links]]`
  open the note next to the document when it exists.
- Links show a visible focus ring and can be reached with Tab and opened with
  Enter in the previews. A link that wraps over several lines stays clickable
  along its whole text.
- Fixed: "Open with default app" for files such as PDFs in other folders or
  archives did nothing because the permission was never granted. It now works
  through a checked built-in command.

### Context menus

- Right-click a link for Open (in the browser, in mdviewy or with the default
  app, depending on the target), Reveal in Finder, Copy link address, Copy path,
  Copy relative path, Copy as Markdown link and Copy link text.
- Right-click an image for Open, Reveal in Finder, Copy image path and Copy
  image. Right-click selected text or empty space for Copy, Cut and Paste where
  you can edit, Select all and Find in the document.
- The previews (including RTF and image files) have the same menu with the
  editing entries left out.
- File tabs and the file tree gained Copy path and Copy relative path, tabs also
  Reveal in Finder and the tree also Open. The context-menu key or Shift+F10
  opens the menu at the cursor, and Escape closes it.
- Menu texts exist in English and German. Choosing German in the settings shows
  these menus in German; the rest of the interface stays in English until it is
  translated.

### Updated

- Dependencies were refreshed within their existing version ranges: 246 Rust
  crates and about 650 JavaScript packages (for example React, styled-components,
  TanStack Query, Sentry, the Babel and Vite plugins). Three groups stay where
  they were on purpose: the Tauri crates and their JavaScript counterparts
  (the Rust and JavaScript sides must stay on the same version), the CodeMirror
  packages (the newer view breaks the Warm Handoff editing test), the panel
  layout library `react-resizable-panels` (its newer typing no longer builds)
  and every package whose newest version needs a new major release.
- Fixed the build: the repository housekeeping of 0.102.0 left a folder without
  a manifest inside the Cargo workspace, which stopped every Cargo command.

### Changed

- Reorganized the repository without shortening the README: community documents
  now live in `.github/`, attributions in `docs/ATTRIBUTIONS.md`, shared build,
  TypeScript, and OSV configuration in `tools/config/`, and the community theme
  catalog in `apps/desktop/src/assets/community-themes.json`. Updated consumers
  and contributor documentation; retained root package-manager entry points.

## 0.102.0 — 2026-11-15

- Markdown handoffs open in the source editor. Answer markers show which fields are open, and Alt+Shift+N moves the cursor to the next one. RTF handoff previews highlight answer markers too.
- The RTF text preview preserves letters after escaped Unicode fallback bytes and handles invalid Unicode values.

### Fixed

- **Startup crash**: launching a second instance while the first was still
  booting could abort the running app (`SIGABRT` on a `tokio-rt-worker`).
  Root cause: `conf::app_root()` did `APP_DIR.get(&0).unwrap()`, but
  `APP_DIR[0]` is only registered inside `.setup()` — the single-instance
  callback reaches `setup::init` → `AppConf::theme_mode` → `app_root()`
  before that insert lands. `app_root()` now falls back to the process home
  dir (then cwd) instead of unwrapping an empty map.
- Release builds no longer use `panic = "abort"`: a panic inside a tauri
  command or spawned task previously killed the whole process. Unwinding
  lets the tokio runtime contain task panics.
- Malformed or unreadable themes no longer panic startup: `AppThemes::init`
  uses `create_dir_all` (fresh-boot parent gap), tolerant `read_dir`, and
  skips bad `package.json`/`index.js` entries with a warning instead of
  unwrapping.
- Window vibrancy is now applied on the AppKit main thread via
  `run_on_main_thread` — the previous `async_runtime::spawn` always failed
  silently with `NotMainThread`.
- `refresh_native_menu` hops to the main thread via `run_on_main_thread` —
  muda menu construction on a tokio worker was a latent panic.
- A failed write of `opened_cache.json`, `bookmarks.json` or
  `keybord_map_v1.json` no longer recurses into `Self::default().write()`
  until the stack overflows — the error is logged instead.
- `AppConf::amend` ignores malformed config patches instead of panicking;
  `font_list` degrades to an empty list when the system font source fails;
  poisoned mutexes (`OpenedPaths`, `FILE_WATCHER_MANAGER`, `APP_DIR`)
  recover their guard instead of panicking; setup errors propagate as
  `Result` instead of `expect` aborts.
- White-window recovery ("the app opened then vanished"): a JS heartbeat
  (`mdviewy:heartbeat`, 10 s) feeds a Rust watchdog — a visible window
  silent for 150 s gets `location.reload()`ed, and a still-dead renderer
  restarts the app when the user focuses it. Hidden/minimized windows are
  skipped so App Nap cannot trigger false positives.
- Frontend failures now persist to `~/Library/Logs/mdviewy/frontend.log`:
  `window.onerror`, `unhandledrejection` and the React error boundary all
  report via the new `frontend_diag_log` command — errors before React
  mounts were previously invisible.
- Stale-chunk loads (hashed assets missing after an in-place update)
  auto-reload once instead of staying on a white page.
- A window restored to a disconnected external monitor is recentered on
  first focus — previously it opened off-screen and read as a crash.
- Window close/destroy and app exit events are logged to `mdviewy.log`,
  so a normal close is distinguishable from a crash in the log.

### Added

- `diagnostics.rs`: persistent boot logging. tracing events go to
  `~/Library/Logs/mdviewy/mdviewy.log` (stdout tee, 4 MB rotation) and every
  panic — including ones that still abort — is appended to
  `~/Library/Logs/mdviewy/panic.log` with thread name, location, version,
  uptime and a backtrace. The hook never touches stderr (a dead stderr in
  console-less launches is what turned panics into silent crashes).

### Security

- Agent handoff commands (`Ask an agent`, `Open folder in Claude Code/Codex`)
  now pass document text and directory paths through POSIX single-quote
  escaping — embedded `$(…)`, backticks, quotes or newlines in a document can
  no longer inject shell syntax.
- Clicking a local Markdown link that resolves to an executable bundle or
  script (`.app`, `.command`, `.scpt`, `.workflow`, `.exe`, …) is blocked
  with an explanation instead of being handed to the system opener.
- `file://` links that name a remote host are rejected; only `localhost` /
  empty-host file URLs resolve.
- `read_file` refuses files larger than 64 MiB instead of loading them into
  the webview unbounded.
- `delete_file` now reports failures to the UI instead of always returning
  `OK`; the file context menu offers Move to Trash before permanent delete.

### Fixed

- `⌘W` / close commands now run the unsaved-changes guard instead of
  discarding dirty buffers silently.
- Opening a different folder no longer drops dirty tabs without asking.
- Opening a path that is already open activates its tab instead of creating
  a duplicate.
- Open Recent routes PDFs, images and RTF through the same type-aware open
  path as Finder/CLI instead of reading them as text.
- A failed path in a multi-file open no longer aborts the remaining opens or
  suppresses window focus.
- New untitled files are no longer born dirty.
- ⌘⇧P is no longer bound to `Open File…` in the menu — it reaches the
  Commands palette again.
- Drag-and-drop of files/folders onto the window opens them (Tauri
  drag-drop events re-enabled).
- `mdviewy://open` without a `path` parameter no longer opens a literal
  `open` file.
- Relative links without a base document no longer resolve against the
  process cwd.
- CodeMirror multi-selection is force-enabled in source mode (in case `rme`
  ever drops the facet), and stale editor views are removed from the
  view-map on unmount.
- `scripts/mdviewy` no longer word-splits paths with spaces when forwarding
  them to a running instance.
- `file://` links with encoded `#`/`%23` in the filename resolve correctly —
  query/hash is stripped before percent-decoding, and unknown schemes
  (`obsidian:`, `vscode:`, …) now fall through to the system handler instead
  of being mangled as relative paths.
- `~/…` paths expand in the inline reference hover actions and
  `openPathInApp`.
- Warm-instance file opens unminimize the target window before focusing it —
  a Dock-minimized window previously loaded the file invisibly.
- Rapid consecutive file opens append to the pending-path queue instead of
  overwriting it, and a bare relaunch no longer wipes the queue.
- Preview link clicks no longer bubble into a second open attempt.
- The inline path hover bar no longer fires inside code blocks.
- Native menu: `Settings` no longer emits twice, and `Go to File` (⌘P) no
  longer shares the Command Palette command id — it opens the files palette.
- Opening a folder that fails to read surfaces a toast instead of silently
  doing nothing; unsupported file types do the same.
- Window bookkeeping: workspace cache only records directory paths, and
  last-window tracking survives window destruction order.

### Removed

- Dead Tauri commands (`open_folder`, `convert_text`, `open_conf_window`,
  `get_window_instances`, `extensions_init`, `app_exit`, `app_restart`,
  `stop_all_file_watchers`) and their backing modules; the `zhconv`
  dependency went with them.
- Twelve unused frontend dependencies (`react-markdown`, `zod`, `dayjs`,
  `color`, `ts-node`, `url`, …).

### Security

- `crossbeam-epoch` → 0.9.21 (RUSTSEC-2026-0204) and `plist` → 1.10.1, which
  clears `quick-xml` 0.42 into the macOS build graph. The remaining
  `RUSTSEC-2026-0194/0195` copies are Windows- and Linux-only transitive deps
  with no upstream fix yet; see
  `docs/adr/2026-06-05-security-posture-1.0.md`.

## 0.101.0 - 2026-09-16

mdviewy becomes a general local document workspace. It opens source code, RTF,
PDF, and images next to Markdown, edits text with multiple cursors, follows
local links, and takes files from Finder, shells, deep links, and agents.

### Added

- **Multi-cursor editing in Source mode.** `⌘-click` adds a caret (Ctrl-click
  off macOS), `⌥-drag` makes a rectangular column selection, `⌘D` selects the
  next occurrence, `⌃⌘G` selects every occurrence at once, `⌘⇧L` splits a
  multi-line selection into one selection per line, `⌃⇧↑/↓` (or `⌥⌘↑/↓`) adds
  a caret on the line above/below, `Esc` collapses to one cursor. Typing,
  deleting, pasting, and undo apply to all carets as a single edit step.
- **Sublime line ops in Source mode:** `⌘⇧D` duplicates the line, `⌘⇧K` deletes
  it, `⌃⌘↑/↓` moves it, `⌘/` toggles comments, `⌘↩` opens a blank line below,
  `⌃T` transposes characters.
- **More formats open natively:**
  - ~120 code extensions (`.py`, `.rs`, `.ts`, `.go`, `.sh`, `.sql`, …) open in
    the source editor with syntax highlighting resolved via
    `@codemirror/language-data` filename matching, plus dotfiles like
    `.gitignore`, `.env`, `Dockerfile`, `Makefile`.
  - `.rtf` renders as readable text via a built-in converter; `⌘⇧M` toggles to
    the raw RTF source.
  - `.pdf` renders page-by-page via pdf.js, loaded lazily on first use.
  - Images: `.webp`, `.avif`, `.tiff`, `.bmp`, `.ico` in addition to
    png/jpg/gif.
  - The workspace file tree lists every openable type instead of only Markdown.
- **Local links resolve and open.** `[x](./notes.md)`, `file://`, `~/…`, and
  bare paths resolve against the document's folder and open inside mdviewy when
  the type is renderable, else in the system application. Ways in: `⌘-click` in
  the pretty editor, click in preview, the hover bar (now active in WYSIWYG
  too), or right-click → *Open / Reveal in Finder / Open with default app /
  Copy path*. Preview links use the accent color with a soft underline on hover
  instead of `color: inherit`.
- **Opening from outside the app.** `mdviewy://open?path=/abs/file` deep links,
  `mdviewy <path>` argv handling on macOS (previously Linux/Windows only), a
  `scripts/mdviewy` CLI wrapper, and file associations for code, RTF, PDF, and
  images so `open -a mdviewy <file>` works from Finder, shells, and agents.
  Paths that cannot be displayed surface a toast instead of failing silently.

### Changed

- **Faster boot and link.** The boot chunk no longer eagerly loads
  remirror/mermaid through a stray `rme` value import; `crate-type` is
  `rlib`-only (drops two fat-LTO links per release build); the dormant
  `mdviewy-core` `full` feature (tantivy/syntect/comrak) is out of the app
  binary; window state saves once at close instead of on every window event;
  app config and the recent-files cache only write when something changed.

### Fixed

- **File associations reach the bundle.** The hand-maintained
  `src-tauri/info.plist` overrode `CFBundleDocumentTypes` wholesale, so
  `bundle.fileAssociations` never landed in the packaged app; the plist now
  carries the full type list (folder, text, ~50 code extensions, PDF, images).
- **Install script no longer copies a stale bundle.** It resolved
  `./target/release` while this machine's cargo `target-dir` is
  `~/.cargo-target`; it now asks `cargo metadata` for the effective target
  directory. Release binary 19.99 MB → 15.68 MB.
- **h2 0.4.19** (RUSTSEC-2026-0258) and **rustls 0.23.45** (RUSTSEC-2026-0285).

### Verified

- `yarn vitest`: 45 files, 181 tests
- `yarn tsc --noEmit`
- `cargo fmt --check` / `cargo clippy -D warnings` / `cargo nextest` (31 tests)
- `cargo audit` clean
- Boot to window: ~69 ms; `open "mdviewy://open?path=…"` and Finder
  double-click route into the running instance

## 0.100.0 - 2026-08-03

### Added

- **Chatterbox voice clones in Speak selection.** Four locally cloned German voices — Maria (warm), Axel (deep), Conrad (calm), Emily (soft) — render through the Resemble Chatterbox model on the machine, free and offline. They appear only when the `chatterbox-say` wrapper is installed. Each entry says up front that the clone renders before it plays (~90 s model load); input is capped at ~2000 characters so a menu call stays interactive.
- **Speak document.** Right-click with nothing selected reads the whole document aloud with any installed voice, using the rendered text rather than the Markdown source — no spoken asterisks or pipes.

### Fixed

- **Stop speaking now stops wrapper engines completely.** Speech runs in its own process group and stopping kills the group, so a renderer or player behind a wrapper script can no longer keep talking after its shell is gone.

## 0.99.0 - 2026-08-03

### Added

- **Speak selection** in the right-click menu, with the voices installed on the machine: the macOS system voice (offline, always there), Jarvis · German (Piper / Thorsten), and Jarvis · English (Kokoro) — plus `Stop speaking`. Engines are detected by binary, so a voice you have not installed never appears. Speech runs through a native command with the text passed as one argument; no shell, no injection surface.
- **Paths become actions.** Any path in the selection — absolute, `~/…`, or relative to the document — gets its own submenu: reveal in Finder, open, open a terminal there, copy. Relative paths resolve against the document's folder.
- **Ask an agent** hands the selection to Claude Code or Codex in your preferred terminal, and falls back to the clipboard when the terminal cannot take a command.
- **Line tools** for a multi-line selection: sort A→Z, sort Z→A, remove duplicates, reverse.
- **Insert today's date** when nothing is selected.

## 0.98.0 - 2026-08-03

### Added

- The editor has its own right-click menu. Until now the WebView's default menu appeared — Look Up, Translate, Spelling, Substitutions, Transformations, Font, Speech, Paragraph Direction, Selection Direction, Share, AutoFill, Services — sixteen entries, of which three did anything useful in a Markdown editor.
- The menu reads what is under the pointer and offers only what applies there:
  - **Link**: open it, copy the address, copy the link text.
  - **Table cell**: row above/below, column left/right, delete row/column/table.
  - **Image**: copy the image path.
  - **Selection**: cut, copy, format (bold, italic, inline code, strikethrough), turn into (H1–H3, bullet/numbered/task list, quote, code block), find that text in the document, copy it as an AI prompt.
  - **No selection**: paste, paste as plain text, insert table/code block/divider, find in document.
  - **Always**: reveal the file in Finder, copy its path.
- Entries are built from the commands the document actually has, so the menu cannot show a dead action. Shortcuts are printed next to the entries that have one.
- `Find “<selection>”` opens the find panel with the term filled in.

## 0.97.0 - 2026-08-01

### Fixed

- Halved the margin around the document and removed the last cause of side whitespace: `adaptive` had a `max(1120px, …)` floor, so on any window narrower than ~1130px the document was capped at 1120px and re-centred with gutters. It now follows the window, `full` runs edge to edge, and the padding shrank from `clamp(18px, 2.5vw, 48px)` to `clamp(9px, 1.25vw, 24px)`.
- Native menubar coverage is complete: all 40 menu ids resolve to a handler (`Go ▸ Go to Heading` included). Verified by a wiring audit over menu ids, registered commands, and bus listeners.

### Changed

- Menu commands live in one place. `useCommandInit` registered `Quick Open`, `Find in Files`, `Recent Files`, tab cycling, GitHub, and Report Issue; `useNativeMenuCommands` registered them again with different behaviour. The duplicates are gone and the surviving handlers open links in the system browser instead of the WebView.

### Note

- The 0.95.0 entry overstated the menu fix: `Quick Open`, `Find in Files`, next/previous tab, GitHub, and Report Issue already had handlers. Genuinely dead before 0.95.0 were New File, New Window, Open File, Save As, and Close Window.

## 0.96.0 - 2026-08-01

### Fixed

- The code-block copy button no longer looks like it vanishes after a copy. `ri-check-line` was missing from the generated Remixicon subset, so the success icon rendered as nothing; RME's runtime icons are now part of the subset and the button spells out `Copied!`.
- `Edit ▸ Find Next` and `Find Previous` do something: they step through matches, and open the find panel first when it is closed.

### Changed

- `Open terminal here` and the Claude Code / Codex handoffs use the terminal you actually installed — cmux, Ghostty, WezTerm, kitty, Alacritty, iTerm, Warp, then Terminal.app. Terminals that accept a command start the agent directly; the others still open the folder and put the command on the clipboard.
- `Reveal in Finder` sits at the top of the Smart menu, the Smart panel, and the file-tree context menu, where the most valuable action belongs.

## 0.95.0 - 2026-07-31

Supersedes tags `v0.93.0` and `v0.93.1`, which carried this same work.

### Fixed

- Tables now use the available width and wrap their cell text instead of sizing to their longest cell behind a horizontal scrollbar. Cells break long words but keep their longest word as a column minimum, so headers stay readable.
- Headings, definition lists, `summary`, and table captions now collapse source whitespace like every other block. Runs of spaces in the Markdown source (`## NMN  (7)`) no longer leak into the rendered document; `pre`, `code`, `kbd`, and `samp` keep their whitespace.
- Markdown is normalized as it is read from disk: a leading UTF-8 BOM is dropped (it kept the first `#` from parsing as a heading), CRLF/CR becomes LF, and U+2028/U+2029 become real line breaks. Non-breaking spaces are preserved as document content. Saving such a file writes back the normalized text.
- `adaptive` content width follows the window instead of stopping at a 1600px column, which left several hundred pixels of empty margin on each side of a wide display.
- Large folders open again. The workspace scan now truncates at its budget instead of failing the whole open with “This folder is too large to open safely”.
- Opening a folder no longer asks “current window or new window?” first. It opens in the current window; a folder already open elsewhere focuses that window.
- Toolbar and status-bar menus toggle: clicking the trigger while its menu is open closes it instead of reopening it.
- Find and Replace opens without a wait — its chunk is warmed while the app is idle instead of being fetched on the first Cmd+F.
- Blockquotes render as a quiet rule with full text contrast instead of a grey box with washed-out text.
- Native menu entries that emitted a command nothing handled now work: New File, New Window, Open File, Quick Open, Save As, Find in Files, next/previous tab, Close Window, GitHub, and Report Issue.

### Added

- Editor toolbar: view switcher (Source/Pretty/Preview), strikethrough, table, code block, divider line, and — on the trailing edge — find and replace plus left/right sidebar toggles that show their current state. Each button names its shortcut.
- Editor menu: find and replace, command palette, sidebar toggles, reset layout, save now, recent documents, open folder, and settings, each with its keyboard shortcut in plain text.
- Recent documents: the last 20 opened files are remembered across restarts, listed in the editor menu and in the native `File ▸ Open Recent` submenu (with `Clear Recent`). Recent folders now keep 20 entries instead of 12.
- Native menubar: `Open Recent`, `Open File…`, export as HTML/image, print/PDF, an `Editor Mode` submenu, zoom in/out/actual size, reset layout, next/previous heading, sidebar toggles, and keyboard shortcuts.

### Changed

- Prose blocks use `text-wrap: pretty` and headings `text-wrap: balance` where the WebView supports it, so line breaks avoid orphans.
- Tables have a rounded frame, single-line borders, and even row padding.

## 0.92.1 - 2026-07-15

### Fixed

- macOS prerelease builds now seal the complete `.app` bundle with a valid ad-hoc CodeResources signature before rebuilding each DMG. The release job mounts the rebuilt image and runs strict deep signature verification, preventing green CI from publishing a structurally invalid app bundle.

### Verified

- `scripts/prepare-macos-prerelease.sh target/release/bundle`
- Downloaded-release DMG checksum, mount, bundle identifier, architecture, version, and `codesign --verify --deep --strict`

## 0.92.0 - 2026-07-15

### Fixed

- Removed the startup folder suggestions that recursively opened large home, Claude, and Codex trees. Workspace scans are now bounded by entry count and depth, and failures reject visibly instead of leaving a pending promise.
- Removed unsafe startup/new-window debug scripts that broke WebView initialization when a path contained an apostrophe. Warm Finder/CLI opens now use a direct native-to-window bridge with queued event fallbacks, so paths survive listener and focus races.
- Pretty mode now hides formatting delimiters at the caret while preserving intentional escaped stars as literal text.
- Added a top-level recovery boundary with Reload and Safe start actions so render failures no longer end in an unrecoverable white screen.
- File writes now use a durable same-directory temporary file and atomic replacement. Dirty state clears only after the native write succeeds.
- External single-file opens now enter focus mode and collapse stale left/right panel widths. This removes the blank sidebar area that survived earlier overflow-only whitespace fixes.
- Replaced the fixed 980px editor column with configurable adaptive, focused, wide, and full-width modes; existing legacy full-width users keep their choice.

### Added

- Added a dedicated GitHub-style README preview with sanitized HTML, GFM tables/tasks/alerts, heading anchors, relative local assets, safe in-app Markdown links, and browser-routed web links.
- README files now default to Preview. GitHub-only constructs that cannot survive the visual editor round trip fail closed into Source mode.
- Added `Print / Save as PDF` to every editor action menu. Print CSS isolates the active document from application chrome and preserves page-break styling.
- Smart Actions now surface frontmatter titles/tags and can copy a deterministic document brief with file metadata, word count, and a bounded heading outline.
- Added `app_reset_layout` to the command palette for one-step recovery from stale persisted panel sizes.

### Changed

- Replaced the generated multilingual README set with one canonical, outcome-first project page, current screenshot, honest signing status, and a verified feature matrix.
- Consolidated GitHub automation into one least-privilege CI workflow and one release workflow with immutable action pins; refreshed issue forms, contribution guidance, security policy, repository metadata, and release notes.
- Replaced the misleading “Copy as Wiki link” label with “Copy wiki-style text” and an explicit no-backlink-index note.
- New installations now enable autosave by default; existing explicit preferences remain unchanged during config migration.
- Removed the project-wide `sccache` requirement so clean CI runners and source builds work with the standard Rust toolchain.
- Made native window setup warning-clean on both macOS and Linux so strict cross-platform Clippy gates match local builds.
- Rebuilt the README feature list from verified code paths and refreshed the gap analysis; unsupported backlinks, DOCX, and direct PDF file export remain clearly open.

### Security

- Updated mature transitive fixes for DOMPurify, linkify-it, protobufjs, undici, quinn-proto, anyhow, and memmap2. Yarn is now 4.17.0 with a repository-enforced 14-day package age gate. The remaining OpenTelemetry advisory is isolated to the web-docs build and time-bounded in `osv-scanner.toml`; three newly published Rust fixes stay quarantined until their 14-day package-age floor on 2026-07-22, with exact impact and removal steps in the security ADR.

### Verified

- `yarn workspace @mdviewy/desktop test`
- `yarn build`
- `yarn workspace @mdviewy/web build:prod`
- `cargo test --workspace`
- `cargo clippy --workspace --all-targets --all-features -- -D warnings`
- `just security`
- `yarn translate:check`

## 0.91.0 - 2026-07-05

### Fixed

- Warm-instance file opens (app already running, opened via Finder/CLI/`open -a`) now call `set_focus()`/`unminimize()` on the target window. Previously the file loaded silently behind other apps with no visible change — looked like the open had failed.
- `scripts/install-mdviewy-app.sh` installed to `~/Applications`, which doesn't exist on this machine; the real app LaunchServices resolves for Finder/CLI/Spotlight is `/Applications/mdviewy.app`. The installed app had drifted 2.5 weeks stale (0.90.2) behind the built source (0.90.3). Install now targets `/Applications` by default (override with `DEST_DIR`); `scripts/raycast/open-mdviewy.sh` updated to match.
- Replaced every remaining occurrence of the old pre-rebrand mark and the generic indigo/violet placeholder gradient with the tarsier app icon: Settings sidebar (`src/assets/logo.svg` was the old black-tile mark), the pre-React boot skeleton and the post-hydration Suspense fallback (`index.html` + `main.tsx`, previously two separately-coded purple squares with different centering math — the boot skeleton mocked a fake sidebar layout that pushed its logo off true-center), and the empty-editor hero (`EmptyState.tsx`). Also fixed `index.html`'s favicon link, which pointed at a non-existent `/src/favicon.svg`.

### Added

- `just install` — builds the desktop app and deploys straight to `/Applications` in one step (strip quarantine, ad-hoc re-sign, re-register with LaunchServices), so a rebuild never leaves Gatekeeper's "unidentified developer" prompt or a stale install behind.

## 0.90.3 - 2026-07-02

### Security

- Enforced a real Content-Security-Policy (was `csp: null`): `script-src 'self'` with Tauri per-launch nonces, `object-src 'none'`, images/media restricted to `asset:`/HTTPS/`data:`/`blob:`, network restricted to IPC + HTTPS + localhost. Includes the required `dangerousDisableAssetCspModification: ["style-src"]` so Tauri's injected style nonce does not disable `'unsafe-inline'` for styled-components (CSP3 rule; without it the app hangs on the boot skeleton — see ADR `2026-06-05-security-posture-1.0.md`). Runtime-verified in the built app: file open, local `asset:` image, remote HTTPS image, tables/ToC, full styling.
- Audited AI key storage: keys live plaintext in the tauri-plugin-store file (`mdviewy_store.bin`); keychain migration stays open for 1.0 and is tracked in the ADR. Security contact in `SECURITY.md` now points to the fork maintainer; added a Security-posture section linking the ADR rationale (broad read-only asset scope stays accepted so any opened Markdown can render its images).

### Fixed

- Made `.md` file opens from Finder/CLI/single-instance/native events reliable: opened-file payloads are now `Vec<String>`/`string[]` paths (no more comma-joined strings that broke on paths with commas/whitespace), with a new `take_opened_paths` Tauri command so files opened before the frontend listener attaches are no longer lost. Paths from `file://` URLs and relative CLI args are normalized on both the Rust (`opened_paths_from_args`) and TS (`parseOpenedPaths`/`normalizeOpenedPath`) sides, each with tests.
- Hardened markdown rendering layout in `GlobalStyles`: long words/URLs wrap instead of overflowing, images/media cap at container width, wide tables scroll horizontally, and a dedicated `mdviewy-page-break` element renders as a dashed rule on screen and a real page break in print.
- Source toolbar: page-break insertion replaces the redundant link-insertion command (covered by `source-code-toolbar.test.ts`).

### Changed

- Simplified toolbar chrome onto the shared semantic `MfIconButton` (MenuButton, MoreActions, SmartActionsButton, SourceCodeMenuButton, CodeCommandButton, InlineReferenceActions), removing ~380 lines of duplicated styled-button code.
- Removed the dead `convert_text` path from `EditorInfoBar` and unused i18n/icon-subset leftovers.

## 0.90.2 - 2026-06-16

### Added

- Added Windows 11 release install guidance to README/docs, including the normal setup EXE, offline WebView2 installer, MSI use case, and SmartScreen note for unsigned prereleases.
- Added `.env.example` and `ATTRIBUTIONS.md` for release hygiene.
- Added a premium brand/logo + mascot concept set in `docs/brand/concepts-2026-06/` (3 abstract marks, 3 mascots — koala/tarsier/loris, and a recommended macOS app-icon tile), generated as self-contained SVGs plus `png/` previews. Recommended v1.0 direction: tarsier app icon + caret mark for small sizes.
- Added `docs/ROADMAP-1.0.md` — masterplan to 1.0 GA (6 phases: truth/naming, signing/distribution, security, tests, brand, release-eng) with per-phase gates and a critical path.
- Applied the new tarsier app icon across all `apps/desktop/src-tauri/icons/*` (png/icns/ico + Square/Store tiles) and `public/logo.png`.
- Added `docs/SIGNING.md` (Apple Developer ID + notarization and Windows Authenticode steps — the #1 GA blocker) and ADR `docs/adr/2026-06-05-security-posture-1.0.md` (CSP plan, assetProtocol rationale, audit policy).
- Added Rust edge tests for file-type detection (case-insensitive, dotfiles, suffix-not-substring) in `mdviewy-utils`.
- Wired lean + security gates into `justfile`: `just lean` (cargo-machete unused-dep scan), `just security` (gitleaks secret scan + osv-scanner lockfile vuln scan), `just ci` (= check), `just pre-pr` (check + lean + security).

### Security

- Cleared all fixable npm advisories: OSV **41 → 0 actionable** (35 vulnerabilities patched). Same-major via root `resolutions` (`postcss` 8.5.10, `prismjs` 1.30.0, `xml2js` 0.5.0, `react-router` 7.15.0, `@octokit/*`, `ip-address` 10, `js-cookie` 3, `json-bigint` 1, `tmp` 0.2.6, `undici` 6.24, `serialize-javascript` 7.0.5) plus major bumps (`uuid` 11, `tar` 7) and a direct `vitest` 3 → 4 upgrade — each verified with `yarn install` + desktop `vitest` (67/67) + `vite build`.
- Added `osv-scanner.toml` documenting the 6 remaining advisories that have **no released upstream fix** (`@ai-sdk/provider-utils` ReDoS; lodash/-es prototype-pollution/template — fix version unreleased, transitive/build-only), each with a reason and a 2026-09-06 review date. Scoped `just security`'s OSV scan to the npm lockfile (Rust advisories stay with `cargo audit`). `just security` now passes clean.

### Changed

- Reworked GitHub release automation for the mdviewy rename: removed stale artifact names and the disabled third-party updater tail, switched Actions to Node 24-compatible pins, and made offline Windows installer assets distinct.
- Aligned root/desktop license metadata with the AGPL root license and clarified public security reporting.
- Hardened release CI by avoiding a missing macOS `sccache` wrapper during Tauri builds and removing the stale contributor-list workflow that failed on GitHub token permissions.
- Trimmed 11 genuinely-unused Rust dependencies across 5 crates (verified by grep + `cargo check --all-features`): `mfdev` (anyhow/env_logger/log/os_pipe), `mdviewy-core` (serde_json/parking_lot/thiserror), `download_npm` (mdviewy-utils), `file_search` (dirs/toml), `mdviewy-utils` (regex). Added `cargo-machete` ignores for the two false-positives (`syntect` feature-gated, `log` macro-only) so `just lean` is clean.
- Removed inherited prerelease disclaimers that contradicted the active release roadmap.
- Unified the product name to lowercase `mdviewy` everywhere user/tooling-visible (Tauri `productName`, window title, `APP_NAME`, locale `app_name`, HTML title, empty-state title, crate metadata).
- Pointed all package/manifest metadata at the canonical GitHub home (`package.json`, `Cargo.toml`); recorded the name + repo-home decision in ADR `docs/adr/2026-06-05-canonical-name-and-repo-home.md`.

### Fixed

- Made Table of Contents heading jumps deterministic after right-panel/menu switching by aligning against the active editor scroll container instead of mixing smooth fallbacks.
- Added inline hover actions for local paths and GitHub `owner/repo` mentions: open, open containing folder, copy path, open GitHub, copy URL, and copy Markdown link.
- Made the left inline path hover button resolve real directories via `is_dir` so folder references open as folders directly, with a folder icon and `Open folder` label.
- Converted shared toolbar icon controls from clickable glyphs into semantic buttons, improving CuaDriver, keyboard, and screen-reader automation.
- Added explicit Command Palette dialog, search, close, mode, and result semantics so automation no longer has to target static icon/text nodes.

### Verified

- `yarn workspace @mdviewy/desktop test`
- `yarn workspace @mdviewy/desktop build`
- CuaDriver AX smoke test against the Tauri dev app: unbounded AX snapshot returned 927 elements in under 1s, opened Search via `Open command palette`, verified `Command palette search` and `Close command palette`, then closed the overlay via AXPress.

## 0.90.1 - 2026-06-02

### Fixed

- Made the default release check use cached `cargo audit --no-fetch --stale` advisories to avoid crates.io yanked-registry timeout noise.
- Added a separate `just audit-online` recipe for deliberate live advisory refreshes.
- Replaced the unmaintained direct `dotenv` dependency with maintained `dotenvy`.
- Updated `tantivy` to reduce the RustSec warning surface in the direct FTS dependency chain.
- Fixed the CLI Cargo manifest author metadata key so Cargo no longer reports it as unused.
- Disabled RME's editor-internal hover chrome globally, including the left-side block handle and node labels such as `H1`, `H2`, and `H3`.
- Refreshed the Table of Contents when returning from the Smart Actions right-bar tab, so heading clicks keep targeting the active Markdown file.

### Verified

- `rust-modernize <repo-root>`
- `cargo check -p mdviewy-core --features fts`
- `just check` (12 nextest tests passed; cached `cargo audit` still reports 20 allowed transitive warnings)
- `rescope record --duration 180s --interval 1s --cmd-regex 'cargo|rustc|clippy|nextest|audit|mdviewy' --show-command --limit 15`
- `yarn workspace @mdviewy/desktop test`
- `yarn workspace @mdviewy/desktop build`
- `cargo check -p mdviewy`
- `yarn workspace @mdviewy/desktop tauri:build`
- Debugmaster / grepgod clean scan

## 0.90.0 - 2026-06-02

### Added

- Smart Actions panel and toolbar menu for path copying, Markdown/wiki/@-mention links, AI context packs, and Claude/Codex handoff prompts.
- Smart local path and URL detection for opening, revealing, and copying references from Markdown content.
- Focused regression tests for ToC refresh timing, hover chrome removal, updater removal, and startup chunk boundaries.

### Changed

- Bumped desktop, Tauri, and Cargo package versions to `0.90.0`.
- Limited Smart Actions reference extraction to stop early on large Markdown files.
- Kept the updater disabled so it cannot call the removed endpoint automatically.

### Fixed

- Stabilized Table of Contents extraction when switching active Markdown files.
- Removed stale hover actions from selected file tree rows.
- Removed remaining updater entry points from settings, scripts, Tauri config, and Rust setup.

## Older Releases

See [apps/desktop/UPDATE_LOG.md](apps/desktop/UPDATE_LOG.md).
