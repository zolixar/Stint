//! Stint desktop shell.
//!
//! The desktop app earns its place by doing what a browser tab cannot: it keeps the local
//! engine running with the resume-folder watcher switched on, starts Ollama only for
//! local model tailoring, and compiles with the native Typst binary. The UI itself
//! is the same Next.js app as the web build, served on a loopback port.
//!
//! Startup: show a local splash page, start (or reuse) the backend and the web server,
//! wait for their HTTP endpoints, then point the window at the web app. Every child
//! runs in its own process group and is stopped when the app exits. While the app is open, a
//! service that crashes is started again.

use std::env;
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

const DEFAULT_API_PORT: u16 = 8000;
const DEFAULT_WEB_PORT: u16 = 3210;
const OLLAMA_PORT: u16 = 11434;
const STARTUP_TIMEOUT: Duration = Duration::from_secs(120);
/// Most starts are over by then.
const SLOW_START: Duration = Duration::from_secs(8);
const STOP_GRACE: Duration = Duration::from_secs(5);
/// What the Retry link on the splash page leads to. The window never goes there.
const RETRY_SCHEME: &str = "stint-retry";
/// What the Open log link on the splash error screen leads to.
const OPEN_LOG_SCHEME: &str = "stint-open-log";
/// A service that keeps crashing is started again this often within `CRASH_WINDOW`.
const MAX_RESTARTS: usize = 3;
const CRASH_WINDOW: Duration = Duration::from_secs(600);

/// Processes this app started. Services that were already running are left alone.
#[derive(Default)]
struct Children(Mutex<Running>);

#[derive(Default)]
struct Running {
    list: Vec<(&'static str, Child)>,
    /// Set once the app is quitting. Nothing is started after that.
    stopping: bool,
}

/// Serializes child reaping so `RunEvent::Exit` always waits for any in-flight `reap()`.
#[derive(Default)]
struct ReapLock(Mutex<()>);

/// Whether a thread is starting the services or looking after them.
#[derive(Default)]
struct Supervised(AtomicBool);

/// Says that nobody looks after the services any more, also when the thread that did panicked.
struct SupervisionEnds(AppHandle);

impl Drop for SupervisionEnds {
    fn drop(&mut self) {
        self.0.state::<Supervised>().0.store(false, Ordering::SeqCst);
    }
}

/// Bumped on explicit "Restart Services" so an older run, starting or not, ends promptly.
#[derive(Default)]
struct RunEpoch(AtomicU64);

/// Held while restarting, so a second restart waits for the first one to hand over.
#[derive(Default)]
struct RestartLock(Mutex<()>);

/// Active loopback ports for the backend API and web server.
struct ActivePorts(Mutex<(u16, u16)>);

impl Default for ActivePorts {
    fn default() -> Self {
        Self(Mutex::new((DEFAULT_API_PORT, DEFAULT_WEB_PORT)))
    }
}

/// The script behind the latest splash status, replayed on `PageLoadEvent::Finished` so fast
/// errors are never dropped.
#[derive(Default)]
struct SplashStatus(Mutex<String>);

/// A panic elsewhere must not stop Stint from shutting its services down.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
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

fn run_epoch(app: &AppHandle) -> u64 {
    app.state::<RunEpoch>().0.load(Ordering::SeqCst)
}

fn env_port(name: &str) -> Option<u16> {
    env::var(name).ok().and_then(|v| v.trim().parse::<u16>().ok()).filter(|&p| p > 0)
}

fn pick_free_port() -> Result<u16, StartupError> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| StartupError::new(format!("Could not pick a local port: {e}"), "Try again."))?;
    listener
        .local_addr()
        .map(|a| a.port())
        .map_err(|e| StartupError::new(format!("Could not read local port: {e}"), "Try again."))
}

/// Reuse Stint if already healthy on `preferred`, else use `preferred` if free, else pick an
/// ephemeral loopback port unless `pinned` by environment variable.
fn choose_port(
    preferred: u16,
    pinned: bool,
    reusable: impl Fn(u16) -> bool,
    occupied: impl Fn(u16) -> bool,
) -> Result<(u16, bool), StartupError> {
    if reusable(preferred) {
        return Ok((preferred, true));
    }
    if !occupied(preferred) {
        return Ok((preferred, false));
    }
    if pinned {
        return Err(StartupError::new(
            format!("Port {preferred} is already in use by another program."),
            format!("Close whatever is listening on port {preferred}, then try again."),
        ));
    }
    Ok((pick_free_port()?, false))
}

fn tcp_open(addr: SocketAddr) -> bool {
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

fn ollama_open(port: u16) -> bool {
    tcp_open(SocketAddr::from(([127, 0, 0, 1], port)))
        || tcp_open(SocketAddr::from(([0, 0, 0, 0, 0, 0, 0, 1], port)))
}

/// Send a tiny loopback HTTP/1.1 GET and return the start of the raw response.
fn http_probe(port: u16, path: &str, patience: Duration) -> Option<String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(300)).ok()?;
    let _ = stream.set_read_timeout(Some(patience));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    let req = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    stream.write_all(req.as_bytes()).ok()?;
    // Next.js may still be streaming its page when this times out; what arrived is enough.
    let mut raw = Vec::new();
    let _ = stream.take(16_384).read_to_end(&mut raw);
    Some(String::from_utf8_lossy(&raw).into_owned())
}

/// The status code and whatever part of the body arrived.
fn parse_response(raw: &str) -> Option<(u16, &str)> {
    let status = raw.strip_prefix("HTTP/1.")?.split_whitespace().nth(1)?.parse().ok()?;
    Some((status, raw.split_once("\r\n\r\n").map_or("", |(_, body)| body)))
}

/// Whether the response has this header, going by the headers alone.
fn has_header(raw: &str, name: &str, value: &str) -> bool {
    let head = raw.split_once("\r\n\r\n").map_or(raw, |(head, _)| head);
    head.lines()
        .skip(1)
        .filter_map(|line| line.split_once(':'))
        .any(|(n, v)| n.trim().eq_ignore_ascii_case(name) && v.trim().eq_ignore_ascii_case(value))
}

const QUICK: Duration = Duration::from_millis(500);

fn backend_healthy(port: u16) -> bool {
    http_probe(port, "/api/system/health", QUICK).is_some_and(|raw| {
        parse_response(&raw).is_some_and(|(code, body)| code == 200 && body.contains("\"ok\""))
    })
}

/// Any other server may answer on this port too, and must not be shown as Stint. The web app
/// says who it is in a header (see `web/next.config.ts`).
fn is_stint_web(raw: &str) -> bool {
    parse_response(raw).is_some_and(|(code, _)| (200..400).contains(&code))
        && has_header(raw, "x-stint", "web")
}

fn web_healthy(port: u16) -> bool {
    http_probe(port, "/", QUICK).is_some_and(|raw| is_stint_web(&raw))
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

/// A folder from the environment. Set to nothing, it counts as not set.
fn env_folder(name: &str) -> Option<PathBuf> {
    env::var_os(name).filter(|v| !v.is_empty()).map(|v| expand_tilde(Path::new(&v)))
}

/// The Stint checkout: `STINT_ROOT`, or the folder this crate was built from.
fn repo_root() -> PathBuf {
    if let Some(root) = env_folder("STINT_ROOT") {
        return root;
    }
    let built_from = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    built_from.canonicalize().unwrap_or(built_from)
}

/// Same rule as the backend's settings: `STINT_DATA_DIR`, else `~/.stint`.
fn data_dir() -> PathBuf {
    env_folder("STINT_DATA_DIR").unwrap_or_else(|| home_dir().join(".stint"))
}

/// Whether a `.env` file sets `name`. The environment would win over it without a word.
fn env_file_sets(content: &str, name: &str) -> bool {
    content.lines().any(|line| {
        let line = line.trim_start();
        let line = line.strip_prefix("export ").unwrap_or(line);
        line.split_once('=').is_some_and(|(key, _)| key.trim().eq_ignore_ascii_case(name))
    })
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

const PATH_MARKER: &str = "__STINT_PATH__=";

/// The PATH in a line the shell printed, whatever its profile printed before it.
fn marked_path(line: &str) -> Option<String> {
    let (_, path) = line.split_once(PATH_MARKER)?;
    Some(path.trim_end().to_owned()).filter(|p| !p.is_empty())
}

/// Ask the login shell for the user's PATH first (fast, skips slow interactive hooks), falling back
/// to an interactive login shell if needed.
fn login_shell_path() -> Option<String> {
    let shell = env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_owned());
    let base = Path::new(&shell).file_name().and_then(|n| n.to_str()).unwrap_or("zsh");
    let print = format!("printf '\\n{PATH_MARKER}%s\\n' \"$PATH\"");
    let ask = |program: &str, flags: &str, script: &str| {
        shell_prints_path(program, flags, script, Duration::from_secs(3))
    };
    match base {
        "fish" => ask(&shell, "-lc", &format!("printf '\\n{PATH_MARKER}%s\\n' (string join : $PATH)")),
        "zsh" | "bash" | "sh" | "ksh" => ask(&shell, "-lc", &print).or_else(|| ask(&shell, "-ilc", &print)),
        _ => ask("/bin/zsh", "-lc", &print),
    }
}

fn shell_prints_path(program: &str, flags: &str, script: &str, patience: Duration) -> Option<String> {
    let mut command = Command::new(program);
    command.args([flags, script]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    command.process_group(0);
    let mut child = command.spawn().ok()?;
    let stdout = child.stdout.take()?;
    let (found, answer) = mpsc::channel();
    // Something a profile leaves running can hold the output open for good, so stop reading as soon
    // as the marker arrives and never block on EOF.
    thread::spawn(move || {
        for line in BufReader::new(stdout).split(b'\n').map_while(Result::ok) {
            if let Some(path) = marked_path(&String::from_utf8_lossy(&line)) {
                let _ = found.send(path);
                break;
            }
        }
    });
    let path = answer.recv_timeout(patience).ok();
    if path.is_none() {
        signal_group(&child, libc::SIGKILL);
    }
    thread::spawn(move || child.wait());
    path
}

fn is_executable(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

fn find_in_path(name: &str, path: &str) -> Option<PathBuf> {
    env::split_paths(path).map(|dir| dir.join(name)).find(|candidate| is_executable(candidate))
}

/// A log only you can read, since it can name companies and files. The one from the last run is
/// kept beside it: after a crash that is the one that says why.
fn open_log(folder: &Path, name: &str) -> std::io::Result<(PathBuf, File)> {
    DirBuilder::new().recursive(true).mode(0o700).create(folder)?;
    fs::set_permissions(folder, fs::Permissions::from_mode(0o700))?;
    let path = folder.join(format!("{name}.log"));
    let _ = fs::rename(&path, folder.join(format!("{name}.previous.log")));
    let file = OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&path)?;
    Ok((path, file))
}

/// Start `program` in its own process group, logging to `<data_dir>/logs/<name>.log`.
fn spawn_logged(
    name: &'static str,
    mut command: Command,
    path: &str,
    children: &Children,
) -> Result<PathBuf, StartupError> {
    // Held until the child is on the list, so quitting either comes first and nothing starts, or
    // waits this moment and stops it with the others.
    let mut running = lock(&children.0);
    if running.stopping {
        return Err(StartupError::quitting());
    }
    let logs = data_dir().join("logs");
    let (log_path, log) = open_log(&logs, name).map_err(|e| {
        StartupError::new(
            format!("Could not write a log in {}: {e}", logs.display()),
            "Check that the folder is writable.",
        )
    })?;
    let log_err = log.try_clone().map_err(|e| StartupError::new(e.to_string(), ""))?;
    command.env("PATH", path).stdin(Stdio::null()).stdout(log).stderr(log_err);
    command.process_group(0);
    let child = command.spawn().map_err(|e| {
        StartupError::new(format!("Could not start the {name}: {e}"), format!("See {}.", log_path.display()))
    })?;
    running.list.push((name, child));
    Ok(log_path)
}

fn start_backend(
    root: &Path,
    path: &str,
    api_port: u16,
    children: &Children,
) -> Result<Option<PathBuf>, StartupError> {
    if backend_healthy(api_port) {
        return Ok(None);
    }
    if tcp_open(SocketAddr::from(([127, 0, 0, 1], api_port))) {
        return Err(StartupError::new(
            format!("Port {api_port} is already in use by another program."),
            format!("Close whatever is listening on port {api_port}, then try again."),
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
        .args(["app.main:app", "--host", "127.0.0.1", "--port", &api_port.to_string(), "--no-access-log"])
        .current_dir(&backend);
    // The folder watcher is the desktop app's job; the web-only setup leaves it off.
    let env_file = fs::read_to_string(backend.join(".env")).unwrap_or_default();
    if env::var_os("STINT_WATCH_ENABLED").is_none() && !env_file_sets(&env_file, "STINT_WATCH_ENABLED") {
        command.env("STINT_WATCH_ENABLED", "true");
    }
    spawn_logged("backend", command, path, children).map(Some)
}

/// The dev server answers some requests before the web app's own checks run. Loading this first
/// closes that gap, as `pnpm dev` does (see `web/src/lib/dev-guard.mjs`).
fn dev_node_options(current: Option<String>) -> String {
    format!("{} --import ./src/lib/dev-guard.mjs", current.unwrap_or_default()).trim_start().to_owned()
}

fn start_web(
    root: &Path,
    path: &str,
    api_port: u16,
    web_port: u16,
    children: &Children,
) -> Result<Option<PathBuf>, StartupError> {
    if web_healthy(web_port) {
        return Ok(None);
    }
    if tcp_open(SocketAddr::from(([127, 0, 0, 1], web_port))) {
        return Err(StartupError::new(
            format!("Port {web_port} is already in use by another program."),
            format!("Close whatever is listening on port {web_port}, then try again."),
        ));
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
            "Install Node 24 (nvm, Homebrew or nodejs.org), then try again.",
        ));
    }
    // A production build starts fast; without one (or with STINT_WEB_DEV=1) use the dev server.
    let built = web.join(".next/BUILD_ID").is_file();
    let mode = if built && !env_truthy("STINT_WEB_DEV") { "start" } else { "dev" };
    let mut command = Command::new(next);
    command
        .args([mode, "--hostname", "127.0.0.1", "--port", &web_port.to_string()])
        .current_dir(&web)
        .env("STINT_API_URL", format!("http://127.0.0.1:{api_port}"));
    if mode == "dev" {
        command.env("NODE_OPTIONS", dev_node_options(env::var("NODE_OPTIONS").ok()));
    }
    spawn_logged("web", command, path, children).map(Some)
}

/// Whether someone chose a model on this Mac. It is also the default, which nobody asked for.
fn ollama_chosen(raw: &str) -> bool {
    let Some((200, body)) = parse_response(raw) else { return false };
    let Ok(config) = serde_json::from_str::<serde_json::Value>(body) else { return false };
    config["provider"] == "ollama" && config["chosen"] == true
}

/// Whether a named child managed by this app is still running.
fn has_running_child(children: &Children, name: &str) -> bool {
    let mut running = lock(&children.0);
    let _ = take_exited(&mut running.list, |n| n == name);
    running.list.iter().any(|(n, _)| *n == name)
}

/// Asks the running engine, which knows both the choice made in Settings and the one in `.env`.
/// It takes up to two seconds to answer, because it looks whether Ollama is there.
fn needs_ollama(api_port: u16) -> bool {
    !ollama_open(OLLAMA_PORT)
        && http_probe(api_port, "/api/system/tailoring", Duration::from_secs(4))
            .is_some_and(|raw| ollama_chosen(&raw))
}

fn spawn_ollama(ollama: &Path, path: &str, children: &Children) -> Result<bool, StartupError> {
    if has_running_child(children, "ollama") {
        return Ok(false);
    }
    let mut command = Command::new(ollama);
    command.arg("serve");
    match spawn_logged("ollama", command, path, children) {
        Ok(_) => Ok(true),
        Err(err) if err.quitting => Err(err),
        Err(_) => Ok(false),
    }
}

/// Start Ollama if it was chosen and isn't running yet. Without it suggestions are simply off, and
/// Settings says how to get it.
fn start_ollama(api_port: u16, path: &str, children: &Children) -> Result<bool, StartupError> {
    if has_running_child(children, "ollama") {
        return Ok(true);
    }
    let Some(ollama) = find_in_path("ollama", path) else { return Ok(false) };
    if !needs_ollama(api_port) {
        return Ok(false);
    }
    spawn_ollama(&ollama, path, children)
}

/// Take a child that ended off the list, with anything it left running. Its number may soon belong
/// to another program, which must not be signalled later.
fn take_exited(
    list: &mut Vec<(&'static str, Child)>,
    wanted: impl Fn(&str) -> bool,
) -> Option<(&'static str, std::process::ExitStatus)> {
    let (i, status) = list.iter_mut().enumerate().find_map(|(i, (name, child))| {
        let ended = wanted(name).then(|| child.try_wait().ok().flatten()).flatten()?;
        Some((i, ended))
    })?;
    let (name, child) = list.remove(i);
    signal_group(&child, libc::SIGKILL);
    Some((name, status))
}

/// Wait until `ready()` returns true, failing early if the child we started exits, the app quits or
/// a restart has `replaced` this run.
fn wait_for(
    ready: impl Fn() -> bool,
    replaced: impl Fn() -> bool,
    port: u16,
    name: &'static str,
    log: Option<&Path>,
    children: &Children,
    on_slow: impl Fn(),
) -> Result<(), StartupError> {
    let began = Instant::now();
    let deadline = began + STARTUP_TIMEOUT;
    let mut told = false;
    let log_hint = |log: Option<&Path>| match log {
        Some(path) => format!("See {} for details.", path.display()),
        None => String::new(),
    };
    loop {
        {
            let mut guard = lock(&children.0);
            if guard.stopping || replaced() {
                return Err(StartupError::quitting());
            }
            if let Some((_, status)) = take_exited(&mut guard.list, |n| n == name) {
                return Err(StartupError::new(
                    format!("The {name} stopped during startup ({status})."),
                    log_hint(log),
                ));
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
        if !told && began.elapsed() > SLOW_START {
            told = true;
            on_slow();
        }
        thread::sleep(Duration::from_millis(250));
    }
}

/// Run a script on the splash page, now or as soon as it has loaded.
fn on_splash(app: &AppHandle, window: &WebviewWindow, script: String) {
    *lock(&app.state::<SplashStatus>().0) = script.clone();
    let _ = window.eval(script);
}

fn show_status(app: &AppHandle, window: &WebviewWindow, state: &str, message: &str, hint: &str) {
    let [state, message, hint] = [state, message, hint].map(|text| serde_json::json!(text));
    on_splash(app, window, format!("window.stintStatus && window.stintStatus({state}, {message}, {hint})"));
}

/// Show what went wrong, with a way to try again. The window may be on a page of the web app.
fn show_error(app: &AppHandle, window: &WebviewWindow, err: &StartupError) {
    let on_web_app = window.url().is_ok_and(|url| url.scheme() == "http");
    show_status(app, window, "error", &err.message, &err.hint);
    if on_web_app {
        let _ = window.navigate(Url::parse("tauri://localhost/index.html").expect("static url"));
    }
}

struct Booted {
    api_port: u16,
    web_port: u16,
    ollama_started: bool,
}

fn boot(
    app: &AppHandle,
    window: &WebviewWindow,
    epoch: u64,
    root: &Path,
    path: &str,
) -> Result<Booted, StartupError> {
    let children = app.state::<Children>();
    let replaced = || run_epoch(app) != epoch;
    let env_api = env_port("STINT_API_PORT");
    let env_web = env_port("STINT_WEB_PORT");
    let preferred_api = env_api.unwrap_or(DEFAULT_API_PORT);
    let preferred_web = env_web.unwrap_or(DEFAULT_WEB_PORT);
    let is_busy = |p: u16| tcp_open(SocketAddr::from(([127, 0, 0, 1], p)));
    let (api_port, api_reused) =
        choose_port(preferred_api, env_api.is_some(), backend_healthy, is_busy)?;
    let can_reuse_web = |p: u16| (api_reused || api_port == preferred_api) && web_healthy(p);
    let (web_port, _) = choose_port(preferred_web, env_web.is_some(), can_reuse_web, is_busy)?;
    if replaced() {
        return Err(StartupError::quitting());
    }
    *lock(&app.state::<ActivePorts>().0) = (api_port, web_port);

    let backend_log = start_backend(root, path, api_port, &children)?;
    let web_log = start_web(root, path, api_port, web_port, &children)?;

    let backend_log = backend_log.as_deref();
    // Says which part it is waiting for, and only when that takes long enough to wonder.
    let slow = |name: &str| show_status(app, window, "working", &format!("Still starting the {name}"), "");
    let on_slow = || slow("backend");
    wait_for(|| backend_healthy(api_port), replaced, api_port, "backend", backend_log, &children, on_slow)?;
    let ollama_started = start_ollama(api_port, path, &children)?;
    let on_slow = || slow("web app");
    wait_for(|| web_healthy(web_port), replaced, web_port, "web", web_log.as_deref(), &children, on_slow)?;
    if replaced() {
        return Err(StartupError::quitting()); // its services are about to stop
    }

    // Replaced rather than followed, so going back never ends on this page, which would say
    // "Starting" for good.
    on_splash(app, window, format!("window.location.replace(\"http://127.0.0.1:{web_port}/\")"));
    Ok(Booted { api_port, web_port, ollama_started })
}

/// Look after the services until the app quits or restarts. One that crashes is started again
/// without touching the window, which may hold something you typed. Returns when that doesn't help.
fn supervise(
    app: &AppHandle,
    epoch: u64,
    root: &Path,
    path: &str,
    booted: Booted,
    children: &Children,
) -> StartupError {
    let mut crashes: Vec<Instant> = Vec::new();
    let mut offered_ollama = booted.ollama_started;
    for tick in 1u32.. {
        thread::sleep(Duration::from_secs(1));
        if run_epoch(app) != epoch {
            return StartupError::quitting();
        }
        let ended = {
            let mut running = lock(&children.0);
            if running.stopping {
                return StartupError::quitting();
            }
            take_exited(&mut running.list, |_| true)
        };
        if let Some((name, status)) = ended.filter(|(name, _)| *name != "ollama") {
            let log = data_dir().join("logs").join(format!("{name}.log"));
            crashes.retain(|at| at.elapsed() < CRASH_WINDOW);
            if crashes.len() >= MAX_RESTARTS {
                return StartupError::new(
                    format!("The {name} keeps stopping ({status})."),
                    format!("See {} for details.", log.display()),
                );
            }
            crashes.push(Instant::now());
            thread::sleep(Duration::from_millis(500)); // for its port to be free again
            let restarted = if name == "web" {
                start_web(root, path, booted.api_port, booted.web_port, children)
            } else {
                start_backend(root, path, booted.api_port, children)
            };
            if let Err(err) = restarted {
                return err;
            }
        }
        // Someone may choose a model on this Mac while Stint is open.
        if tick % 5 == 0 {
            if let Some(ollama) = find_in_path("ollama", path) {
                if !has_running_child(children, "ollama") {
                    let wanted = needs_ollama(booted.api_port);
                    if wanted && !offered_ollama {
                        let _ = spawn_ollama(&ollama, path, children);
                    }
                    offered_ollama = wanted;
                }
            }
        }
    }
    unreachable!("the loop above only ends by returning")
}

/// Start the services and look after them, on a thread of their own. Does nothing while an earlier
/// one is still at it. A restart since `epoch` ends it.
fn launch(app: &AppHandle, window: &WebviewWindow, epoch: u64) {
    if app.state::<Supervised>().0.swap(true, Ordering::SeqCst) {
        return;
    }
    show_status(app, window, "working", "Starting", "");
    let (app, window) = (app.clone(), window.clone());
    thread::spawn(move || {
        let _ends = SupervisionEnds(app.clone());
        let (root, path) = (repo_root(), search_path());
        let err = match boot(&app, &window, epoch, &root, &path) {
            Ok(booted) => supervise(&app, epoch, &root, &path, booted, &app.state::<Children>()),
            Err(err) => err,
        };
        if !err.quitting {
            stop_children(&app, false);
            show_error(&app, &window, &err);
        }
    });
}

fn restart_services(app: &AppHandle) {
    let app = app.clone();
    let epoch = app.state::<RunEpoch>().0.fetch_add(1, Ordering::SeqCst) + 1;
    if let Some(window) = app.get_webview_window("main") {
        show_status(&app, &window, "working", "Restarting", "");
        let _ = window.navigate(Url::parse("tauri://localhost/index.html").expect("static url"));
    }
    thread::spawn(move || {
        let restart_lock = app.state::<RestartLock>();
        let _one_at_a_time = lock(&restart_lock.0);
        // The older run may still start something, so wait for its end before stopping everything.
        // A newer restart takes over from this one.
        while app.state::<Supervised>().0.load(Ordering::SeqCst) {
            if run_epoch(&app) != epoch {
                return;
            }
            thread::sleep(Duration::from_millis(100));
        }
        stop_children(&app, false);
        if let Some(window) = app.get_webview_window("main") {
            launch(&app, &window, epoch);
        }
    });
}

fn reveal_logs(app: &AppHandle) {
    let logs = data_dir().join("logs");
    let _ = DirBuilder::new().recursive(true).mode(0o700).create(&logs);
    let newest_log = fs::read_dir(&logs)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|ext| ext == "log"))
        .max_by_key(|p| p.metadata().and_then(|m| m.modified()).ok());
    let opener = app.opener();
    if let Some(file) = newest_log {
        let _ = opener.reveal_item_in_dir(file);
    } else {
        let _ = opener.open_path(logs.to_string_lossy(), None::<&str>);
    }
}

/// Only the bundled splash page and Stint's own web server stay inside the window.
fn is_local(url: &Url, web_port: u16) -> bool {
    match url.scheme() {
        "tauri" | "asset" | "about" | "blob" => true,
        "http" => matches!(url.host_str(), Some("127.0.0.1" | "localhost")) && url.port() == Some(web_port),
        _ => false,
    }
}

fn open_externally(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

/// Choose a non-colliding path in `folder` for a file saved from inside WKWebView.
fn unique_download_path(folder: &Path, suggested: &Path) -> PathBuf {
    let _ = fs::create_dir_all(folder);
    // Leading dots (or whitespace before them) would hide the file from Finder.
    let clean: String = suggested
        .file_name()
        .map(|n| n.to_string_lossy().chars().filter(|c| !c.is_control()).collect())
        .unwrap_or_default();
    let file_name = match clean.trim_start_matches(|c: char| c == '.' || c.is_whitespace()).trim_end() {
        "" => "stint-resume.pdf",
        name => name,
    };
    // Unlike `exists`, this also sees a link that leads nowhere.
    let taken = |path: &Path| path.symlink_metadata().is_ok();
    let base = Path::new(file_name);
    let candidate = folder.join(base);
    if !taken(&candidate) {
        return candidate;
    }
    let stem = base.file_stem().and_then(|s| s.to_str()).unwrap_or("stint-resume");
    let ext = base.extension().and_then(|e| e.to_str());
    let numbered = |n: u128| {
        folder.join(match ext {
            Some(e) => format!("{stem} ({n}).{e}"),
            None => format!("{stem} ({n})"),
        })
    };
    let now = || SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    (2..=999).map(numbered).find(|path| !taken(path)).unwrap_or_else(|| numbered(now()))
}

/// Signal a child's whole process group, so nothing it started keeps holding a port. With signal
/// 0, only tells whether anything is left of the group.
fn signal_group(child: &Child, signal: i32) -> bool {
    // SAFETY: killpg takes two numbers and touches no memory of ours. Every child leads a group
    // of its own, so this never reaches Stint itself.
    unsafe { libc::killpg(child.id() as libc::pid_t, signal) == 0 }
}

/// Give a child that was asked to stop until `deadline`, and whatever it started too: `next` ends
/// before the server behind it does. Then force the whole group to quit.
fn reap(child: &mut Child, deadline: Instant) {
    while Instant::now() < deadline {
        let ended = !matches!(child.try_wait(), Ok(None));
        if ended && !signal_group(child, 0) {
            return;
        }
        thread::sleep(Duration::from_millis(50));
    }
    signal_group(child, libc::SIGKILL);
    let _ = child.wait();
}

/// Stop everything this app started. When `quitting`, nothing can be started after it and any
/// in-flight reap from an earlier failure finishes before this returns.
fn stop_children(app: &AppHandle, quitting: bool) {
    if quitting {
        lock(&app.state::<Children>().0).stopping = true;
    }
    let reap_lock = app.state::<ReapLock>();
    let _reap_guard = lock(&reap_lock.0);
    let mut list = {
        let children = app.state::<Children>();
        let mut running = lock(&children.0);
        running.stopping |= quitting;
        std::mem::take(&mut running.list)
    };
    for (_, child) in &list {
        signal_group(child, libc::SIGTERM);
    }
    let deadline = Instant::now() + STOP_GRACE;
    for (_, child) in &mut list {
        reap(child, deadline);
    }
}

fn build_menu(app: &tauri::App) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let open_browser = MenuItemBuilder::with_id("open-browser", "Open in Browser")
        .accelerator("CmdOrCtrl+Shift+O")
        .build(app)?;
    let logs = MenuItemBuilder::with_id("reveal-logs", "Reveal Logs in Finder")
        .accelerator("CmdOrCtrl+Shift+L")
        .build(app)?;
    let restart = MenuItemBuilder::with_id("restart-services", "Restart Services")
        .accelerator("CmdOrCtrl+Shift+R")
        .build(app)?;

    let app_menu = SubmenuBuilder::new(app, "Stint")
        .about(None)
        .separator()
        .item(&open_browser)
        .item(&logs)
        .item(&restart)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let window_menu = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .separator()
        .close_window()
        .build()?;

    MenuBuilder::new(app).item(&app_menu).item(&edit_menu).item(&window_menu).build()
}

/// Quitting from the menu runs `RunEvent::Exit`, but a terminate signal (logout, `kill`, Ctrl-C
/// in a terminal) ends the process without it. Catch those signals so the engine and web
/// server stop with the app instead of holding their ports.
fn stop_on_signals(app: AppHandle) -> std::io::Result<()> {
    use signal_hook::consts::{SIGHUP, SIGINT, SIGTERM};
    let mut signals = signal_hook::iterator::Signals::new([SIGTERM, SIGINT, SIGHUP])?;
    thread::spawn(move || {
        if signals.forever().next().is_some() {
            stop_children(&app, true);
            app.exit(0);
        }
    });
    Ok(())
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(Children::default())
        .manage(ReapLock::default())
        .manage(SplashStatus::default())
        .manage(Supervised::default())
        .manage(RunEpoch::default())
        .manage(RestartLock::default())
        .manage(ActivePorts::default())
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open-browser" => {
                let (_, web_port) = *lock(&app.state::<ActivePorts>().0);
                if let Ok(url) = Url::parse(&format!("http://127.0.0.1:{web_port}/")) {
                    open_externally(app, &url);
                }
            }
            "reveal-logs" => reveal_logs(app),
            "restart-services" => restart_services(app),
            _ => {}
        })
        .setup(|app| {
            let menu = build_menu(app)?;
            app.set_menu(menu)?;
            let handle = app.handle().clone();
            let nav_handle = handle.clone();
            let popup_handle = handle.clone();
            let load_handle = handle.clone();
            let download_handle = handle.clone();
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Stint")
                .inner_size(1280.0, 860.0)
                .min_inner_size(900.0, 600.0)
                // Tauri would swallow a resume dropped on the import page.
                .disable_drag_drop_handler()
                .on_page_load(move |win, payload| {
                    if matches!(payload.event(), PageLoadEvent::Finished)
                        && matches!(payload.url().scheme(), "tauri" | "asset")
                    {
                        let script = lock(&load_handle.state::<SplashStatus>().0).clone();
                        let _ = win.eval(script);
                    }
                })
                .on_navigation(move |url| {
                    if url.scheme() == RETRY_SCHEME {
                        if let Some(window) = nav_handle.get_webview_window("main") {
                            launch(&nav_handle, &window, run_epoch(&nav_handle));
                        }
                        return false;
                    }
                    if url.scheme() == OPEN_LOG_SCHEME {
                        reveal_logs(&nav_handle);
                        return false;
                    }
                    let (_, web_port) = *lock(&nav_handle.state::<ActivePorts>().0);
                    if is_local(url, web_port) {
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
                            *destination = unique_download_path(&home_dir().join("Downloads"), destination);
                        }
                        DownloadEvent::Finished { path: Some(saved), success: true, .. } => {
                            let opener = download_handle.opener();
                            // A PDF is for reading; a backup only has to be found again.
                            let _ = if saved.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("pdf")) {
                                opener.open_path(saved.to_string_lossy(), None::<&str>)
                            } else {
                                opener.reveal_item_in_dir(saved)
                            };
                        }
                        _ => {}
                    }
                    true
                })
                .build()?;
            stop_on_signals(handle.clone())?;
            launch(&handle, &window, run_epoch(&handle));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the Stint desktop app");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            stop_children(handle, true);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An empty folder of this test's own.
    fn scratch(name: &str) -> PathBuf {
        let folder = env::temp_dir().join(format!("stint-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn ollama_only_starts_when_someone_chose_it() {
        let answer = |body: &str| ollama_chosen(&format!("HTTP/1.1 200 OK\r\n\r\n{body}"));
        assert!(answer(r#"{"provider":"ollama","chosen":true}"#));
        assert!(!answer(r#"{"provider":"ollama","chosen":false}"#));
        assert!(!answer(r#"{"provider":"openai","chosen":true,"ollama_model":"ollama"}"#));
        assert!(!answer("{}"));
        assert!(!ollama_chosen("HTTP/1.1 503 Error\r\n\r\n{\"provider\":\"ollama\",\"chosen\":true}"));
    }

    #[test]
    fn another_server_on_the_port_is_not_stint() {
        assert!(is_stint_web("HTTP/1.1 200 OK\r\nx-stint: web\r\nLink: </a"));
        assert!(is_stint_web("HTTP/1.1 307 Moved\r\nX-Stint:web\r\n\r\n"));
        assert!(!is_stint_web("HTTP/1.1 200 OK\r\nServer: other\r\n\r\nX-Stint: web"));
        assert!(!is_stint_web("HTTP/1.1 500 Error\r\nX-Stint: web\r\n\r\n"));
    }

    #[test]
    fn the_dev_server_loads_its_guard_first() {
        let guard = "--import ./src/lib/dev-guard.mjs";
        assert_eq!(dev_node_options(None), guard);
        assert_eq!(
            dev_node_options(Some("--max-old-space-size=4096".into())),
            format!("--max-old-space-size=4096 {guard}")
        );
        // `pnpm dev` does the same, with the same file.
        let web = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web");
        assert!(web.join("src/lib/dev-guard.mjs").is_file());
        assert!(fs::read_to_string(web.join("package.json")).unwrap().contains(guard));
    }

    #[test]
    fn a_profile_that_leaves_something_running_does_not_hold_up_the_path() {
        let ask = |script: &str| shell_prints_path("/bin/sh", "-c", script, Duration::from_secs(2));
        let started = Instant::now();
        let busy = format!("sleep 5 & printf 'welcome'; printf '\\n{PATH_MARKER}%s\\n' /a:/b");
        assert_eq!(ask(&busy).as_deref(), Some("/a:/b"));
        assert_eq!(ask(&format!("printf 'no newline {PATH_MARKER}/c'")).as_deref(), Some("/c"));
        assert!(started.elapsed() < Duration::from_secs(2));
        assert_eq!(shell_prints_path("/bin/sh", "-c", "sleep 5", Duration::from_millis(200)), None);
    }

    #[test]
    fn stopping_waits_for_what_a_child_started() {
        let folder = scratch("group");
        let mark = folder.join("stopped");
        // The wrapper ends at once; the one behind it takes a moment to finish its work.
        let inner =
            format!("trap 'sleep 0.3; touch {}; exit' TERM; while :; do sleep 0.05; done", mark.display());
        let mut child = Command::new("/bin/sh")
            .args(["-c", &format!("({inner}) & trap 'exit' TERM; while :; do sleep 0.05; done")])
            .process_group(0)
            .spawn()
            .unwrap();
        thread::sleep(Duration::from_millis(300));
        signal_group(&child, libc::SIGTERM);
        reap(&mut child, Instant::now() + Duration::from_secs(5));
        assert!(mark.is_file());
        assert!(!signal_group(&child, 0));
        let _ = fs::remove_dir_all(folder);
    }

    #[test]
    fn a_restart_ends_the_wait_for_a_service_and_leaves_it_to_be_stopped() {
        let children = Children::default();
        let child = Command::new("/bin/sleep").arg("30").process_group(0).spawn().unwrap();
        lock(&children.0).list.push(("backend", child));
        let asked = std::cell::Cell::new(0);
        let replaced = || {
            asked.set(asked.get() + 1);
            asked.get() > 2
        };
        let began = Instant::now();
        let ended = wait_for(|| false, replaced, 1, "backend", None, &children, || {});
        assert!(ended.is_err_and(|err| err.quitting));
        assert!(began.elapsed() < Duration::from_secs(5));
        let mut left = std::mem::take(&mut lock(&children.0).list);
        assert_eq!(left.len(), 1);
        reap(&mut left[0].1, Instant::now());
    }

    #[test]
    fn nothing_starts_once_quitting_and_ended_children_leave_the_list() {
        let children = Children::default();
        let quick = Command::new("/usr/bin/true").process_group(0).spawn().unwrap();
        lock(&children.0).list.push(("web", quick));
        thread::sleep(Duration::from_millis(200));
        assert!(take_exited(&mut lock(&children.0).list, |n| n == "backend").is_none());
        assert_eq!(take_exited(&mut lock(&children.0).list, |_| true).unwrap().0, "web");
        assert!(lock(&children.0).list.is_empty());
        lock(&children.0).stopping = true;
        let refused = spawn_logged("web", Command::new("/usr/bin/true"), "/usr/bin", &children);
        assert!(refused.is_err_and(|e| e.quitting));
    }

    #[test]
    fn logs_are_private_and_the_last_one_is_kept() {
        let folder = scratch("logs").join("logs");
        for text in ["first", "second"] {
            let (path, mut log) = open_log(&folder, "web").unwrap();
            log.write_all(text.as_bytes()).unwrap();
            assert_eq!(fs::metadata(path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert_eq!(fs::metadata(&folder).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(fs::read_to_string(folder.join("web.previous.log")).unwrap(), "first");
        assert_eq!(fs::read_to_string(folder.join("web.log")).unwrap(), "second");
        let _ = fs::remove_dir_all(folder.parent().unwrap());
    }

    #[test]
    fn downloads_never_replace_or_hide_a_file() {
        let folder = scratch("downloads");
        let place = |name: &str| {
            let path = unique_download_path(&folder, Path::new(name));
            path.file_name().unwrap().to_str().unwrap().to_owned()
        };
        assert_eq!(place("/tmp/x/Resume.pdf"), "Resume.pdf");
        fs::write(folder.join("Resume.pdf"), "").unwrap();
        std::os::unix::fs::symlink("/nowhere", folder.join("Resume (2).pdf")).unwrap();
        assert_eq!(place("Resume.pdf"), "Resume (3).pdf");
        assert_eq!(place("..hidden\n.pdf"), "hidden.pdf");
        assert_eq!(place(" .hidden.pdf"), "hidden.pdf");
        assert_eq!(place("..."), "stint-resume.pdf");
        for n in 3..=999 {
            fs::write(folder.join(format!("Resume ({n}).pdf")), "").unwrap();
        }
        assert!(!folder.join(place("Resume.pdf")).exists());
        let _ = fs::remove_dir_all(folder);
    }

    #[test]
    fn a_setting_in_the_env_file_counts() {
        let sets = |content: &str| env_file_sets(content, "STINT_WATCH_ENABLED");
        assert!(sets("A=1\n export STINT_WATCH_ENABLED = false\n"));
        assert!(sets("stint_watch_enabled=false"));
        assert!(!sets("# STINT_WATCH_ENABLED=false\nSTINT_WATCH_DIRS=[]"));
    }

    #[test]
    fn a_response_cut_off_mid_header_still_has_a_status() {
        assert_eq!(parse_response("HTTP/1.1 200 OK\r\nLink: </a"), Some((200, "")));
        assert_eq!(parse_response("HTTP/1.0 307 Moved\r\n\r\nhi"), Some((307, "hi")));
        assert_eq!(parse_response(""), None);
        assert_eq!(parse_response("SSH-2.0-OpenSSH_9.9 200"), None);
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
        assert!(is_local(&Url::parse("http://127.0.0.1:3210/").unwrap(), 3210));
        assert!(is_local(&Url::parse("http://127.0.0.1:41234/").unwrap(), 41234));
        assert!(!is_local(&Url::parse("http://127.0.0.1:3210/").unwrap(), 41234));
        assert!(is_local(&Url::parse("tauri://localhost/index.html").unwrap(), 3210));
        assert!(!is_local(&Url::parse("data:text/html,<h1>hi</h1>").unwrap(), 3210));
        assert!(!is_local(&Url::parse("http://127.0.0.1:9999/").unwrap(), 3210));
        // On a Mac this name leads to 127.0.0.1, so it would open any port, the API's included.
        assert!(!is_local(&Url::parse("http://tauri.localhost:9999/").unwrap(), 3210));
        assert!(!is_local(&Url::parse("http://tauri.localhost:3210/").unwrap(), 3210));
        assert!(!is_local(&Url::parse("http://tauri.localhost/").unwrap(), 3210));
        assert!(!is_local(&Url::parse("https://example.com/").unwrap(), 3210));
    }

    #[test]
    fn choose_port_reuses_falls_back_or_respects_pinned_port() {
        // Reuses Stint when already healthy on preferred port
        assert_eq!(choose_port(8000, false, |_| true, |_| true).ok(), Some((8000, true)));
        // Uses preferred when free
        assert_eq!(choose_port(8000, false, |_| false, |_| false).ok(), Some((8000, false)));
        // Falls back to an ephemeral port when preferred is occupied by another program
        let (picked, reused) = choose_port(8000, false, |_| false, |_| true).ok().unwrap();
        assert!(!reused);
        assert_ne!(picked, 8000);
        assert!(picked > 0);
        // Errors clearly when pinned via env var and occupied
        assert!(choose_port(8000, true, |_| false, |_| true).is_err());
    }

    #[test]
    fn has_running_child_tracks_live_and_exited_children() {
        let children = Children::default();
        let live = Command::new("/bin/sleep").arg("5").process_group(0).spawn().unwrap();
        lock(&children.0).list.push(("ollama", live));
        assert!(has_running_child(&children, "ollama"));
        assert!(!has_running_child(&children, "backend"));
        let mut list = std::mem::take(&mut lock(&children.0).list);
        for (_, child) in &mut list {
            signal_group(child, libc::SIGKILL);
            let _ = child.wait();
        }
        assert!(!has_running_child(&children, "ollama"));
    }

    #[test]
    fn tilde_expands_against_home() {
        let expanded = expand_tilde(Path::new("~/stint-data"));
        assert!(expanded.ends_with("stint-data"));
        assert!(!expanded.to_string_lossy().starts_with('~'));
    }
}
