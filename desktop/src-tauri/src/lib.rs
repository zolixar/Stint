//! Stint desktop shell.
//!
//! The desktop app earns its place by doing what a browser tab cannot: it keeps the local
//! engine running with the resume-folder watcher switched on, starts Ollama only for
//! local model tailoring, and compiles with the native Typst binary. The UI itself
//! is the same Next.js app as the web build, served on a loopback port.
//!
//! Startup: show a local splash page, start (or reuse) the backend and the web server,
//! wait for their HTTP endpoints, then point the window at the web app. Every child
//! runs in its own process group and is stopped when the app exits.

use std::env;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

const API_PORT: u16 = 8000;
const WEB_PORT: u16 = 3210;
const OLLAMA_PORT: u16 = 11434;
const STARTUP_TIMEOUT: Duration = Duration::from_secs(120);

/// Processes this app started. Services that were already running are left alone.
#[derive(Default)]
struct Children(Mutex<Running>);

#[derive(Default)]
struct Running {
    list: Vec<(&'static str, Child)>,
    /// Set once shutdown starts, so a service that boot is still starting is stopped at once.
    stopping: bool,
}

/// Latest splash status, replayed on `PageLoadEvent::Finished` so fast errors are never dropped.
struct SplashStatus(Mutex<StatusSnapshot>);

#[derive(Clone)]
struct StatusSnapshot {
    state: String,
    message: String,
    hint: String,
}

impl Default for SplashStatus {
    fn default() -> Self {
        Self(Mutex::new(StatusSnapshot {
            state: "working".into(),
            message: "Starting the local engine".into(),
            hint: String::new(),
        }))
    }
}

/// A startup failure the splash page can show: what went wrong and what to do about it.
struct StartupError {
    message: String,
    hint: String,
    quitting: bool,
}

impl StartupError {
    fn new(message: impl Into<String>, hint: impl Into<String>) -> Self {
        Self { message: message.into(), hint: hint.into(), quitting: false }
    }

    fn quitting() -> Self {
        Self { message: "Stint is quitting.".into(), hint: String::new(), quitting: true }
    }
}

fn tcp_open(addr: SocketAddr) -> bool {
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

fn ollama_open(port: u16) -> bool {
    tcp_open(SocketAddr::from(([127, 0, 0, 1], port)))
        || tcp_open(SocketAddr::from(([0, 0, 0, 0, 0, 0, 0, 1], port)))
}

/// Send a tiny loopback HTTP/1.1 GET probe and return the raw response head + start of body.
fn http_probe(port: u16, path: &str) -> Option<String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(300)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    let req = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    stream.write_all(req.as_bytes()).ok()?;
    // The small API responses can arrive in multiple reads. Only the web status line
    // is needed for Next.js, which may still be streaming its page.
    if path.starts_with("/api/") {
        let mut response = String::new();
        stream.take(4096).read_to_string(&mut response).ok()?;
        return Some(response);
    }
    let mut buf = [0u8; 1024];
    let n = stream.read(&mut buf).ok()?;
    if n == 0 {
        return None;
    }
    Some(String::from_utf8_lossy(&buf[..n]).into_owned())
}

fn backend_healthy(port: u16) -> bool {
    let Some(resp) = http_probe(port, "/api/system/health") else {
        return false;
    };
    let ok_status = resp.starts_with("HTTP/1.1 200") || resp.starts_with("HTTP/1.0 200");
    ok_status && resp.contains("\"ok\"")
}

fn web_healthy(port: u16) -> bool {
    let Some(resp) = http_probe(port, "/") else {
        return false;
    };
    resp.starts_with("HTTP/1.1 2")
        || resp.starts_with("HTTP/1.1 3")
        || resp.starts_with("HTTP/1.0 2")
        || resp.starts_with("HTTP/1.0 3")
}

fn home_dir() -> PathBuf {
    env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}

fn expand_tilde(raw: &Path) -> PathBuf {
    if let Some(s) = raw.to_str() {
        if s == "~" {
            return home_dir();
        }
        if let Some(rest) = s.strip_prefix("~/") {
            return home_dir().join(rest);
        }
    }
    raw.to_path_buf()
}

/// The Stint checkout: `STINT_ROOT`, or the folder this crate was built from.
fn repo_root() -> PathBuf {
    if let Some(root) = env::var_os("STINT_ROOT") {
        return expand_tilde(Path::new(&root));
    }
    let built_from = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    built_from.canonicalize().unwrap_or(built_from)
}

/// Same rule as the backend's settings: `STINT_DATA_DIR`, else `~/.stint`.
fn data_dir() -> PathBuf {
    env::var_os("STINT_DATA_DIR")
        .map(|v| expand_tilde(Path::new(&v)))
        .unwrap_or_else(|| home_dir().join(".stint"))
}

fn env_truthy(name: &str) -> bool {
    env::var(name)
        .ok()
        .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes" | "on"))
        .unwrap_or(false)
}

fn parse_semver_dir(path: &Path) -> (u64, u64, u64) {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let trimmed = name.strip_prefix('v').unwrap_or(name);
    let mut parts = trimmed.split('.').map(|p| p.parse::<u64>().unwrap_or(0));
    (parts.next().unwrap_or(0), parts.next().unwrap_or(0), parts.next().unwrap_or(0))
}

/// Apps opened from Finder get a bare PATH, which misses Homebrew (typst, pdftotext, ollama)
/// and nvm (node). Ask the login shell for the user's PATH, then add the usual folders.
fn search_path() -> String {
    let mut dirs: Vec<String> = Vec::new();
    if let Some(shell_path) = login_shell_path() {
        dirs.extend(shell_path.split(':').map(str::to_owned));
    }
    if let Some(current) = env::var_os("PATH") {
        dirs.extend(env::split_paths(&current).map(|p| p.to_string_lossy().into_owned()));
    }
    let nvm = home_dir().join(".nvm/versions/node");
    if let Ok(entries) = fs::read_dir(&nvm) {
        let mut versions: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        versions.sort_by_key(|p| parse_semver_dir(p));
        dirs.extend(versions.into_iter().rev().map(|p| p.join("bin").to_string_lossy().into_owned()));
    }
    for extra in [home_dir().join(".volta/bin"), home_dir().join(".local/bin"), home_dir().join(".cargo/bin")]
    {
        if extra.is_dir() {
            dirs.push(extra.to_string_lossy().into_owned());
        }
    }
    for fallback in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"] {
        dirs.push(fallback.to_owned());
    }
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|d| !d.is_empty() && seen.insert(d.clone()));
    dirs.join(":")
}

fn login_shell_path() -> Option<String> {
    const MARKER: &str = "__STINT_PATH__=";
    let shell = env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_owned());
    let base = Path::new(&shell).file_name().and_then(|n| n.to_str()).unwrap_or("zsh");
    let (program, args): (&str, Vec<String>) = match base {
        "fish" => (&shell, vec!["-lc".into(), format!("printf '{MARKER}%s\\n' (string join : $PATH)")]),
        "zsh" | "bash" | "sh" | "ksh" => {
            (&shell, vec!["-ilc".into(), format!("printf '{MARKER}%s\\n' \"$PATH\"")])
        }
        _ => ("/bin/zsh", vec!["-lc".into(), format!("printf '{MARKER}%s\\n' \"$PATH\"")]),
    };

    let mut command = Command::new(program);
    command.args(&args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    // Drain stdout on a background thread so a verbose shell profile can never deadlock the pipe.
    let reader = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });

    let deadline = Instant::now() + Duration::from_secs(3);
    while child.try_wait().ok()?.is_none() {
        if Instant::now() > deadline {
            kill_group_now(&child);
            let _ = child.wait();
            return None;
        }
        thread::sleep(Duration::from_millis(50));
    }
    let bytes = reader.join().ok()?;
    let text = String::from_utf8_lossy(&bytes);
    text.lines().find_map(|line| line.strip_prefix(MARKER)).map(str::to_owned)
}

fn is_executable(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(path).map(|m| m.permissions().mode() & 0o111 != 0).unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn find_in_path(name: &str, path: &str) -> Option<PathBuf> {
    env::split_paths(path).map(|dir| dir.join(name)).find(|candidate| is_executable(candidate))
}

/// Start `program` in its own process group, logging to `<data_dir>/logs/<name>.log`.
fn spawn_logged(
    name: &'static str,
    mut command: Command,
    path: &str,
    children: &Children,
) -> Result<PathBuf, StartupError> {
    {
        let running = children.0.lock().unwrap_or_else(|e| e.into_inner());
        if running.stopping {
            return Err(StartupError::quitting());
        }
    }
    let logs = data_dir().join("logs");
    fs::create_dir_all(&logs).map_err(|e| {
        StartupError::new(
            format!("Could not create {}: {e}", logs.display()),
            "Check that the folder is writable.",
        )
    })?;
    let log_path = logs.join(format!("{name}.log"));
    let log = File::create(&log_path).map_err(|e| {
        StartupError::new(
            format!("Could not open {}: {e}", log_path.display()),
            "Check that the folder is writable.",
        )
    })?;
    let log_err = log.try_clone().map_err(|e| StartupError::new(e.to_string(), ""))?;
    command.env("PATH", path).stdin(Stdio::null()).stdout(log).stderr(log_err);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command.spawn().map_err(|e| {
        StartupError::new(format!("Could not start the {name}: {e}"), format!("See {}.", log_path.display()))
    })?;
    let mut running = children.0.lock().unwrap_or_else(|e| e.into_inner());
    if running.stopping {
        drop(running);
        stop_and_reap(&mut child);
        return Err(StartupError::quitting());
    }
    running.list.push((name, child));
    Ok(log_path)
}

fn start_backend(root: &Path, path: &str, children: &Children) -> Result<Option<PathBuf>, StartupError> {
    if backend_healthy(API_PORT) {
        return Ok(None);
    }
    if tcp_open(SocketAddr::from(([127, 0, 0, 1], API_PORT))) {
        return Err(StartupError::new(
            format!("Port {API_PORT} is already in use by another program."),
            "Close whatever is listening on port 8000, then reopen Stint.",
        ));
    }
    let backend = root.join("backend");
    let uvicorn = backend.join(".venv/bin/uvicorn");
    if !is_executable(&uvicorn) {
        return Err(StartupError::new(
            format!("The backend is not installed: {} is missing.", uvicorn.display()),
            "In the backend folder run: python3.12 -m venv .venv && .venv/bin/pip install -e '.[dev]'",
        ));
    }
    let mut command = Command::new(uvicorn);
    // OAuth redirects carry a one-time code in the query string. Keep it out of backend.log.
    command
        .args(["app.main:app", "--host", "127.0.0.1", "--port", &API_PORT.to_string(), "--no-access-log"])
        .current_dir(&backend);
    // The folder watcher is the desktop app's job; the web-only setup leaves it off.
    if env::var_os("STINT_WATCH_ENABLED").is_none() {
        command.env("STINT_WATCH_ENABLED", "true");
    }
    spawn_logged("backend", command, path, children).map(Some)
}

fn start_web(root: &Path, path: &str, children: &Children) -> Result<Option<PathBuf>, StartupError> {
    if web_healthy(WEB_PORT) {
        return Ok(None);
    }
    let web = root.join("web");
    let next = web.join("node_modules/.bin/next");
    if !is_executable(&next) {
        return Err(StartupError::new(
            format!("The web app is not installed: {} is missing.", next.display()),
            "In the web folder run: pnpm install",
        ));
    }
    if find_in_path("node", path).is_none() {
        return Err(StartupError::new(
            "Node.js was not found.",
            "Install Node 24 (nvm, Homebrew or nodejs.org), then reopen Stint.",
        ));
    }
    // A production build starts fast; without one (or with STINT_WEB_DEV=1) use the dev server.
    let built = web.join(".next/BUILD_ID").is_file();
    let mode = if built && !env_truthy("STINT_WEB_DEV") { "start" } else { "dev" };
    let mut command = Command::new(next);
    command
        .args([mode, "--hostname", "127.0.0.1", "--port", &WEB_PORT.to_string()])
        .current_dir(&web)
        .env("STINT_API_URL", format!("http://127.0.0.1:{API_PORT}"));
    spawn_logged("web", command, path, children).map(Some)
}

fn tailoring_provider(response: &str) -> Option<String> {
    let (headers, body) = response.split_once("\r\n\r\n")?;
    if !headers.starts_with("HTTP/1.1 200") && !headers.starts_with("HTTP/1.0 200") {
        return None;
    }
    let config: serde_json::Value = serde_json::from_str(body).ok()?;
    Some(config.get("provider")?.as_str()?.to_owned())
}

/// Ask the running engine so .env settings and previously started backends are respected.
fn start_tailoring(path: &str, children: &Children) -> Result<&'static str, StartupError> {
    let provider = http_probe(API_PORT, "/api/system/tailoring").and_then(|r| tailoring_provider(&r));
    match provider.as_deref() {
        Some("openai") => return Ok("API tailoring selected. No local model needed."),
        Some("keywords") => return Ok("Tailoring uses keyword ranking."),
        Some("ollama") => {}
        _ => return Ok("Could not confirm the tailoring provider. Skipping local model startup."),
    }
    if ollama_open(OLLAMA_PORT) {
        return Ok("Ollama is already running.");
    }
    let Some(ollama) = find_in_path("ollama", path) else {
        return Ok("Ollama is not installed, so tailoring uses keyword ranking.");
    };
    let mut command = Command::new(ollama);
    command.arg("serve");
    match spawn_logged("ollama", command, path, children) {
        Ok(_) => Ok("Started Ollama for offline tailoring."),
        Err(err) if err.quitting => Err(err),
        Err(_) => Ok("Ollama could not start, so tailoring uses keyword ranking."),
    }
}

/// Wait until `ready()` returns true, failing early if the child we started exits or app quits.
fn wait_for<F: Fn() -> bool>(
    ready: F,
    port: u16,
    name: &'static str,
    log: Option<&Path>,
    children: &Children,
) -> Result<(), StartupError> {
    let deadline = Instant::now() + STARTUP_TIMEOUT;
    let log_hint = |log: Option<&Path>| match log {
        Some(path) => format!("See {} for details.", path.display()),
        None => String::new(),
    };
    loop {
        {
            let mut guard = children.0.lock().unwrap_or_else(|e| e.into_inner());
            if guard.stopping {
                return Err(StartupError::quitting());
            }
            if let Some((_, child)) = guard.list.iter_mut().find(|(n, _)| *n == name) {
                if let Ok(Some(status)) = child.try_wait() {
                    return Err(StartupError::new(
                        format!("The {name} stopped during startup ({status})."),
                        log_hint(log),
                    ));
                }
            }
        }
        if ready() {
            return Ok(());
        }
        if Instant::now() > deadline {
            return Err(StartupError::new(
                format!("The {name} did not answer on port {port} within {}s.", STARTUP_TIMEOUT.as_secs()),
                log_hint(log),
            ));
        }
        thread::sleep(Duration::from_millis(250));
    }
}

fn push_status(window: &WebviewWindow, snapshot: &StatusSnapshot) {
    let payload = format!(
        "window.stintStatus && window.stintStatus({}, {}, {})",
        js_string(&snapshot.state),
        js_string(&snapshot.message),
        js_string(&snapshot.hint)
    );
    let _ = window.eval(payload);
}

fn show_status(app: &AppHandle, window: &WebviewWindow, state: &str, message: &str, hint: &str) {
    let snapshot =
        StatusSnapshot { state: state.to_owned(), message: message.to_owned(), hint: hint.to_owned() };
    {
        let status = app.state::<SplashStatus>();
        let mut guard = status.0.lock().unwrap_or_else(|e| e.into_inner());
        *guard = snapshot.clone();
    }
    push_status(window, &snapshot);
}

fn js_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '<' => out.push_str("\\u003c"),
            c if (c as u32) < 0x20 || c == '\u{2028}' || c == '\u{2029}' => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn boot(app: &AppHandle, window: &WebviewWindow) -> Result<(), StartupError> {
    let children = app.state::<Children>();
    let root = repo_root();
    let path = search_path();

    show_status(app, window, "working", "Starting the local engine", "");
    let backend_log = start_backend(&root, &path, &children)?;
    let web_log = start_web(&root, &path, &children)?;

    show_status(app, window, "working", "Waiting for the engine", "");
    wait_for(|| backend_healthy(API_PORT), API_PORT, "backend", backend_log.as_deref(), &children)?;
    let tailoring_note = start_tailoring(&path, &children)?;
    show_status(app, window, "working", "Waiting for the interface", tailoring_note);
    wait_for(|| web_healthy(WEB_PORT), WEB_PORT, "web", web_log.as_deref(), &children)?;

    let url: Url = format!("http://127.0.0.1:{WEB_PORT}/").parse().expect("static url");
    window.navigate(url).map_err(|e| StartupError::new(format!("Could not open the interface: {e}"), ""))
}

/// Only the bundled splash page and Stint's own web server stay inside the window.
fn is_local(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "asset" | "about" | "blob" => true,
        "http" => {
            matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "tauri.localhost"))
                && (url.port() == Some(WEB_PORT) || url.host_str() == Some("tauri.localhost"))
        }
        _ => false,
    }
}

fn open_externally(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

/// Choose a non-colliding path in `~/Downloads` for PDF exports triggered inside WKWebView.
fn unique_download_path(suggested: &Path) -> PathBuf {
    let downloads = home_dir().join("Downloads");
    let _ = fs::create_dir_all(&downloads);
    let file_name = suggested
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .unwrap_or("stint-resume.pdf");
    let base = Path::new(file_name);
    let candidate = downloads.join(base);
    if !candidate.exists() {
        return candidate;
    }
    let stem = base.file_stem().and_then(|s| s.to_str()).unwrap_or("stint-resume");
    let ext = base.extension().and_then(|e| e.to_str());
    for n in 2..=999 {
        let numbered = match ext {
            Some(e) => format!("{stem} ({n}).{e}"),
            None => format!("{stem} ({n})"),
        };
        let next = downloads.join(numbered);
        if !next.exists() {
            return next;
        }
    }
    downloads.join(file_name)
}

fn stop_and_reap(child: &mut Child) {
    stop_group(child);
    let deadline = Instant::now() + Duration::from_secs(2);
    while matches!(child.try_wait(), Ok(None)) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(50));
    }
    kill_group_now(child);
    let _ = child.kill();
    let _ = child.wait();
}

fn stop_children(app: &AppHandle) {
    let children = app.state::<Children>();
    let mut list = {
        let mut guard = children.0.lock().unwrap_or_else(|e| e.into_inner());
        guard.stopping = true;
        std::mem::take(&mut guard.list)
    };
    for (_, child) in &list {
        stop_group(child);
    }
    let deadline = Instant::now() + Duration::from_secs(3);
    for (_, child) in &mut list {
        while matches!(child.try_wait(), Ok(None)) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(50));
        }
        // Always SIGKILL the entire process group so surviving worker grandchildren never hold ports.
        kill_group_now(child);
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Ask a child's whole process group to stop gracefully.
fn stop_group(child: &Child) {
    #[cfg(unix)]
    {
        let _ = Command::new("/bin/kill").args(["-TERM", "--", &format!("-{}", child.id())]).status();
    }
    #[cfg(not(unix))]
    {
        let _ = Command::new("taskkill").args(["/T", "/F", "/PID", &child.id().to_string()]).status();
    }
}

/// Force-kill a child's entire process group if any grandchildren lingered after SIGTERM.
fn kill_group_now(child: &Child) {
    #[cfg(unix)]
    {
        let _ = Command::new("/bin/kill").args(["-KILL", "--", &format!("-{}", child.id())]).status();
    }
    #[cfg(not(unix))]
    {
        let _ = Command::new("taskkill").args(["/T", "/F", "/PID", &child.id().to_string()]).status();
    }
}

/// Quitting from the menu runs `RunEvent::Exit`, but a terminate signal (logout, `kill`, Ctrl-C
/// in a terminal) ends the process without it. Catch those signals so the engine and web
/// server stop with the app instead of holding their ports.
#[cfg(unix)]
fn stop_on_signals(app: AppHandle) -> std::io::Result<()> {
    use signal_hook::consts::{SIGHUP, SIGINT, SIGTERM};
    let mut signals = signal_hook::iterator::Signals::new([SIGTERM, SIGINT, SIGHUP])?;
    thread::spawn(move || {
        if signals.forever().next().is_some() {
            stop_children(&app);
            app.exit(0);
        }
    });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(Children::default())
        .manage(SplashStatus::default())
        .setup(|app| {
            let handle = app.handle().clone();
            let nav_handle = handle.clone();
            let popup_handle = handle.clone();
            let load_handle = handle.clone();
            let download_handle = handle.clone();
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Stint")
                .inner_size(1280.0, 860.0)
                .min_inner_size(900.0, 600.0)
                .on_page_load(move |win, payload| {
                    if matches!(payload.event(), PageLoadEvent::Finished)
                        && matches!(payload.url().scheme(), "tauri" | "asset")
                    {
                        let status = load_handle.state::<SplashStatus>();
                        let snapshot = status.0.lock().unwrap_or_else(|e| e.into_inner()).clone();
                        push_status(&win, &snapshot);
                    }
                })
                .on_navigation(move |url| {
                    if is_local(url) {
                        return true;
                    }
                    open_externally(&nav_handle, url);
                    false
                })
                .on_new_window(move |url, _features| {
                    // OAuth consent pages, job listings and PDFs opened in a new tab all go to
                    // the default browser, which can still reach the loopback servers.
                    open_externally(&popup_handle, &url);
                    NewWindowResponse::Deny
                })
                .on_download(move |_win, event| {
                    match event {
                        DownloadEvent::Requested { destination, .. } => {
                            *destination = unique_download_path(destination);
                        }
                        DownloadEvent::Finished { path: Some(saved), success: true, .. } => {
                            let _ = download_handle.opener().open_path(saved.to_string_lossy(), None::<&str>);
                        }
                        _ => {}
                    }
                    true
                })
                .build()?;
            #[cfg(unix)]
            stop_on_signals(handle.clone())?;
            thread::spawn(move || {
                if let Err(err) = boot(&handle, &window) {
                    if !err.quitting {
                        stop_children(&handle);
                        show_status(&handle, &window, "error", &err.message, &err.hint);
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the Stint desktop app");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            stop_children(handle);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tailoring_uses_the_backend_provider_and_ignores_model_names() {
        let response = "HTTP/1.1 200 OK\r\n\r\n{\"provider\":\"openai\",\"model\":\"ollama\"}";
        assert_eq!(tailoring_provider(response).as_deref(), Some("openai"));
        assert_eq!(tailoring_provider("HTTP/1.1 200 OK\r\n\r\n{}"), None);
        assert_eq!(tailoring_provider("HTTP/1.1 503 Error\r\n\r\n{\"provider\":\"ollama\"}"), None);
    }

    #[test]
    fn nvm_semver_sorts_numerically() {
        let mut dirs = [
            PathBuf::from("v8.17.0"),
            PathBuf::from("v20.9.0"),
            PathBuf::from("v20.18.0"),
            PathBuf::from("v22.12.0"),
        ];
        dirs.sort_by_key(|p| parse_semver_dir(p));
        let names: Vec<_> = dirs.iter().filter_map(|p| p.to_str()).collect();
        assert_eq!(names, vec!["v8.17.0", "v20.9.0", "v20.18.0", "v22.12.0"]);
    }

    #[test]
    fn local_url_filter_blocks_data_and_foreign_ports() {
        assert!(is_local(&Url::parse("http://127.0.0.1:3210/").unwrap()));
        assert!(is_local(&Url::parse("tauri://localhost/index.html").unwrap()));
        assert!(!is_local(&Url::parse("data:text/html,<h1>hi</h1>").unwrap()));
        assert!(!is_local(&Url::parse("http://127.0.0.1:9999/").unwrap()));
        assert!(!is_local(&Url::parse("https://example.com/").unwrap()));
    }

    #[test]
    fn tilde_expands_against_home() {
        let expanded = expand_tilde(Path::new("~/stint-data"));
        assert!(expanded.ends_with("stint-data"));
        assert!(!expanded.to_string_lossy().starts_with('~'));
    }
}
