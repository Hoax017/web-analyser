//! Browser selection: Chrome launched by Playwright with a dedicated profile,
//! the user's own Chrome reached through the DevTools protocol (CDP), or the
//! user's own Firefox reached through WebDriver BiDi.

use std::io::{Read, Write};
use std::net::{IpAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use url::Url;

use super::protocol::CaptureTarget;
use crate::error::{AppError, AppResult, Msg};

const DEFAULT_ENDPOINT: &str = "http://127.0.0.1:9222";
const DEFAULT_FIREFOX_ENDPOINT: &str = "ws://127.0.0.1:9333/";
/// Not 9222, so that Chrome and Firefox can both be in debugging mode.
const DEFAULT_FIREFOX_BIDI_ENDPOINT: &str = "ws://127.0.0.1:9223";
const CONNECT_TIMEOUT: Duration = Duration::from_millis(800);
const READ_TIMEOUT: Duration = Duration::from_secs(2);
/// A fresh profile can take a while to start (first run, antivirus scans…).
const LAUNCH_TIMEOUT: Duration = Duration::from_secs(60);
/// A Firefox already running takes over the command line and the new process exits at once.
const HANDOVER_GRACE: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum BrowserMode {
    /// Chrome started by Playwright (persistent dedicated profile).
    #[default]
    Managed,
    /// The user's Chrome, reached through `--remote-debugging-port`.
    Attach,
    /// A running Firefox exposed through Playwright's WebSocket server.
    AttachFirefox,
    /// The user's Firefox, reached through WebDriver BiDi (`--remote-debugging-port`).
    FirefoxBidi,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct BrowserSettings {
    pub mode: BrowserMode,
    /// `http://host:port` (or the `ws://` URL printed by Chrome).
    pub cdp_endpoint: String,
    /// `ws://host:port/...` endpoint printed by a Playwright Firefox server.
    pub firefox_endpoint: String,
    /// `ws://host:port` WebDriver BiDi endpoint of the user's Firefox.
    pub firefox_bidi_endpoint: String,
    /// Start the browser with the debugging port when nothing listens on the endpoint.
    pub auto_launch: bool,
    /// `None` = auto-detected installation.
    pub chrome_path: Option<String>,
    /// `None` = first detected installation.
    pub firefox_path: Option<String>,
    /// `None` = profile folder managed by the application.
    pub profile_dir: Option<String>,
}

impl Default for BrowserSettings {
    fn default() -> Self {
        Self {
            mode: BrowserMode::Managed,
            cdp_endpoint: DEFAULT_ENDPOINT.into(),
            firefox_endpoint: DEFAULT_FIREFOX_ENDPOINT.into(),
            firefox_bidi_endpoint: DEFAULT_FIREFOX_BIDI_ENDPOINT.into(),
            auto_launch: true,
            chrome_path: None,
            firefox_path: None,
            profile_dir: None,
        }
    }
}

fn invalid_firefox_endpoint(endpoint: &str, example: &str) -> AppError {
    AppError::InvalidInput(
        Msg::coded(
            "invalidFirefoxEndpoint",
            format!("Invalid Firefox endpoint: \"{endpoint}\" (use ws:// or wss://, e.g. {example})"),
        )
        .param("endpoint", endpoint)
        .param("example", example),
    )
}

fn non_empty(value: Option<String>) -> Option<String> {
    value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
}

impl BrowserSettings {
    /// Trims fields and rejects malformed endpoints.
    pub fn normalized(self) -> AppResult<Self> {
        let endpoint = self.cdp_endpoint.trim();
        let cdp_endpoint = if endpoint.is_empty() { DEFAULT_ENDPOINT.to_owned() } else { endpoint.to_owned() };
        parse_endpoint(&cdp_endpoint)?;
        let endpoint = self.firefox_endpoint.trim();
        let firefox_endpoint = if endpoint.is_empty() {
            DEFAULT_FIREFOX_ENDPOINT.to_owned()
        } else {
            endpoint.to_owned()
        };
        if self.mode == BrowserMode::AttachFirefox {
            let (url, _, _) = parse_endpoint(&firefox_endpoint)?;
            if !matches!(url.scheme(), "ws" | "wss") {
                return Err(invalid_firefox_endpoint(&firefox_endpoint, DEFAULT_FIREFOX_ENDPOINT));
            }
        }
        let endpoint = self.firefox_bidi_endpoint.trim();
        let firefox_bidi_endpoint = if endpoint.is_empty() {
            DEFAULT_FIREFOX_BIDI_ENDPOINT.to_owned()
        } else {
            endpoint.to_owned()
        };
        if self.mode == BrowserMode::FirefoxBidi {
            let (url, _, _) = parse_endpoint(&firefox_bidi_endpoint)?;
            if !matches!(url.scheme(), "ws" | "wss") {
                return Err(invalid_firefox_endpoint(&firefox_bidi_endpoint, DEFAULT_FIREFOX_BIDI_ENDPOINT));
            }
        }
        Ok(Self {
            cdp_endpoint,
            firefox_endpoint,
            firefox_bidi_endpoint,
            chrome_path: non_empty(self.chrome_path),
            firefox_path: non_empty(self.firefox_path),
            profile_dir: non_empty(self.profile_dir),
            ..self
        })
    }
}

/// Values used when optional settings are left empty.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserDefaults {
    pub chrome_path: Option<String>,
    pub profile_dir: String,
    /// Firefox installations found on this machine (release, Developer Edition, Nightly…).
    pub firefox_installs: Vec<FirefoxInstall>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FirefoxInstall {
    pub path: String,
    /// e.g. "Firefox Developer Edition 160.0".
    pub label: String,
}

pub fn defaults(default_profile: &Path) -> BrowserDefaults {
    BrowserDefaults {
        chrome_path: detect_chrome().map(|p| p.to_string_lossy().into_owned()),
        profile_dir: default_profile.to_string_lossy().into_owned(),
        firefox_installs: detect_firefox_installs(),
    }
}

fn parse_endpoint(raw: &str) -> AppResult<(Url, String, u16)> {
    let invalid = || {
        AppError::InvalidInput(
            Msg::coded("invalidCdpEndpoint", format!("Invalid CDP endpoint: \"{raw}\" (e.g. {DEFAULT_ENDPOINT})"))
                .param("endpoint", raw)
                .param("example", DEFAULT_ENDPOINT),
        )
    };
    let url = Url::parse(raw).map_err(|_| invalid())?;
    if !matches!(url.scheme(), "http" | "https" | "ws" | "wss") {
        return Err(invalid());
    }
    let host = url.host_str().ok_or_else(invalid)?.trim_matches(['[', ']']).to_owned();
    let port = url.port_or_known_default().ok_or_else(invalid)?;
    Ok((url, host, port))
}

fn is_loopback(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost") || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

#[derive(Deserialize)]
struct VersionInfo {
    #[serde(rename = "Browser")]
    browser: String,
}

/// Reads one HTTP response. Chrome keeps the socket open despite
/// `Connection: close`, so the body is delimited by `Content-Length`.
fn read_http_response(stream: &mut TcpStream) -> std::io::Result<Vec<u8>> {
    const MAX: usize = 256 * 1024;
    let mut raw = Vec::new();
    let mut chunk = [0_u8; 8192];
    loop {
        let n = match stream.read(&mut chunk) {
            Ok(n) => n,
            // Timed out after receiving something: use what we have.
            Err(e) if !raw.is_empty() && matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => 0,
            Err(e) => return Err(e),
        };
        if n == 0 {
            break;
        }
        raw.extend_from_slice(&chunk[..n]);
        if raw.len() >= MAX || is_complete(&raw) {
            break;
        }
    }
    Ok(raw)
}

fn is_complete(raw: &[u8]) -> bool {
    let Some(header_end) = raw.windows(4).position(|w| w == b"\r\n\r\n") else {
        return false;
    };
    let headers = String::from_utf8_lossy(&raw[..header_end]);
    let length = headers.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.trim().eq_ignore_ascii_case("content-length").then(|| value.trim().parse::<usize>().ok())?
    });
    length.is_some_and(|len| raw.len() >= header_end + 4 + len)
}

/// Queries `/json/version` and returns the browser version (e.g. `Chrome/156.0…`).
pub fn probe(endpoint: &str) -> AppResult<String> {
    let (_, host, port) = parse_endpoint(endpoint)?;
    let unreachable = || {
        AppError::Capture(
            Msg::coded(
                "chromeNotDebugging",
                format!("No Chrome in debugging mode on {host}:{port}. Launch it with --remote-debugging-port={port}."),
            )
            .param("address", format!("{host}:{port}"))
            .param("port", port),
        )
    };

    let addrs = (host.as_str(), port).to_socket_addrs().map_err(|_| unreachable())?;
    let mut stream = addrs
        .into_iter()
        .find_map(|addr| TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT).ok())
        .ok_or_else(unreachable)?;
    stream.set_read_timeout(Some(READ_TIMEOUT))?;
    stream.set_write_timeout(Some(READ_TIMEOUT))?;

    // Chrome rejects Host headers that are neither an IP nor "localhost".
    let host_header = if host.contains(':') { format!("[{host}]:{port}") } else { format!("{host}:{port}") };
    write!(stream, "GET /json/version HTTP/1.1\r\nHost: {host_header}\r\nConnection: close\r\n\r\n")?;

    let raw = read_http_response(&mut stream).map_err(|_| unreachable())?;
    let text = String::from_utf8_lossy(&raw);
    let (Some(start), Some(end)) = (text.find('{'), text.rfind('}')) else {
        return Err(AppError::Capture(
            Msg::coded("notDevtoolsEndpoint", format!("{host}:{port} responds but is not a Chrome DevTools endpoint."))
                .param("address", format!("{host}:{port}")),
        ));
    };
    let info: VersionInfo = serde_json::from_str(&text[start..=end])
        .map_err(|_| {
            AppError::Capture(
                Msg::coded("devtoolsUnreadable", format!("Unreadable DevTools response from {host}:{port}."))
                    .param("address", format!("{host}:{port}")),
            )
        })?;
    Ok(info.browser)
}

/// Standard Google Chrome install locations.
pub fn detect_chrome() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    #[cfg(windows)]
    for var in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
        if let Some(base) = std::env::var_os(var) {
            candidates.push(PathBuf::from(base).join(r"Google\Chrome\Application\chrome.exe"));
        }
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"));
    #[cfg(all(unix, not(target_os = "macos")))]
    for name in ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"] {
        candidates.push(PathBuf::from("/usr/bin").join(name));
    }
    candidates.into_iter().find(|p| p.is_file())
}

/// Chrome ≥ 136 ignores `--remote-debugging-port` on its default profile folder.
fn is_default_chrome_profile(dir: &Path) -> bool {
    #[cfg(windows)]
    let default = std::env::var_os("LOCALAPPDATA").map(|b| PathBuf::from(b).join(r"Google\Chrome\User Data"));
    #[cfg(target_os = "macos")]
    let default = std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support/Google/Chrome"));
    #[cfg(all(unix, not(target_os = "macos")))]
    let default = std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config/google-chrome"));

    let normalize = |p: &Path| {
        let s = p.to_string_lossy().replace('\\', "/");
        s.trim_end_matches('/').to_lowercase()
    };
    default.is_some_and(|d| normalize(&d) == normalize(dir))
}

/// Opens the user's Chrome with the debugging port (no-op if it already listens).
/// The browser is detached: it belongs to the user and survives the app.
pub fn launch_debug_chrome(settings: &BrowserSettings, default_profile: &Path) -> AppResult<String> {
    if let Ok(version) = probe(&settings.cdp_endpoint) {
        return Ok(version);
    }
    let (_, host, port) = parse_endpoint(&settings.cdp_endpoint)?;
    if !is_loopback(&host) {
        return Err(AppError::Capture(
            Msg::coded(
                "chromeUnreachableRemote",
                format!("No Chrome reachable on {host}:{port}. Automatic launch only works on this machine (localhost)."),
            )
            .param("address", format!("{host}:{port}")),
        ));
    }

    let chrome = match &settings.chrome_path {
        Some(path) => PathBuf::from(path),
        None => detect_chrome().ok_or_else(|| {
            AppError::Capture(Msg::coded(
                "chromeNotFound",
                "Google Chrome not found: set its path in the browser settings.",
            ))
        })?,
    };
    if !chrome.is_file() {
        return Err(AppError::Capture(
            Msg::coded("chromeExecutableNotFound", format!("Chrome executable not found: {}", chrome.display()))
                .param("path", chrome.display()),
        ));
    }

    let profile = settings.profile_dir.as_ref().map_or_else(|| default_profile.to_path_buf(), PathBuf::from);
    if is_default_chrome_profile(&profile) {
        return Err(AppError::Capture(Msg::coded(
            "chromeDefaultProfile",
            "Chrome refuses debugging mode on its default profile (\"User Data\"). Choose another profile folder.",
        )));
    }
    std::fs::create_dir_all(&profile)?;

    let mut child = Command::new(&chrome)
        .arg(format!("--remote-debugging-port={port}"))
        .arg(format!("--user-data-dir={}", profile.display()))
        .args(["--no-first-run", "--no-default-browser-check"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| {
            AppError::Capture(
                Msg::coded("chromeLaunchFailed", format!("Could not launch Chrome ({}): {e}", chrome.display()))
                    .param("path", chrome.display())
                    .param("error", &e),
            )
        })?;
    // Reap the process when the user closes it (avoids zombies on Unix).
    std::thread::spawn(move || {
        let _ = child.wait();
    });

    let deadline = Instant::now() + LAUNCH_TIMEOUT;
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(300));
        if let Ok(version) = probe(&settings.cdp_endpoint) {
            return Ok(version);
        }
    }
    Err(AppError::Capture(
        Msg::coded(
            "chromePortClosed",
            format!(
                "Chrome started but does not open port {port}. Close the Chrome windows using the profile \"{}\" and try again.",
                profile.display()
            ),
        )
        .param("port", port)
        .param("profile", profile.display()),
    ))
}

/// Checks that a Firefox remote agent (WebDriver BiDi) listens on `endpoint`.
pub fn probe_firefox(endpoint: &str) -> AppResult<String> {
    let (_, host, port) = parse_endpoint(endpoint)?;
    let unreachable = || {
        AppError::Capture(
            Msg::coded(
                "firefoxNotDebugging",
                format!(
                    "No Firefox in debugging mode on {host}:{port}. Quit Firefox completely, then launch it with --remote-debugging-port {port}."
                ),
            )
            .param("address", format!("{host}:{port}"))
            .param("port", port),
        )
    };
    let addrs = (host.as_str(), port).to_socket_addrs().map_err(|_| unreachable())?;
    let mut stream = addrs
        .into_iter()
        .find_map(|addr| TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT).ok())
        .ok_or_else(unreachable)?;
    stream.set_read_timeout(Some(READ_TIMEOUT))?;
    stream.set_write_timeout(Some(READ_TIMEOUT))?;
    // Firefox only accepts loopback Host headers.
    let host_header = if host.contains(':') { format!("[{host}]:{port}") } else { format!("{host}:{port}") };
    write!(stream, "GET /session HTTP/1.1\r\nHost: {host_header}\r\nConnection: close\r\n\r\n")?;
    let raw = read_http_response(&mut stream).map_err(|_| unreachable())?;
    // Firefox's remote agent answers plain HTTP on its WebSocket path with this server name.
    if String::from_utf8_lossy(&raw).to_ascii_lowercase().contains("server: httpd.js") {
        Ok("Firefox (WebDriver BiDi)".into())
    } else {
        Err(AppError::Capture(
            Msg::coded("notFirefoxEndpoint", format!("{host}:{port} responds but is not a Firefox in debugging mode."))
                .param("address", format!("{host}:{port}")),
        ))
    }
}

/// Reads `Version=` from the `application.ini` shipped next to the Firefox executable.
fn firefox_version(exe: &Path) -> Option<String> {
    let ini = std::fs::read_to_string(exe.parent()?.join("application.ini")).ok()?;
    ini.lines().find_map(|line| line.strip_prefix("Version=").map(|v| v.trim().to_owned()))
}

fn firefox_install(exe: PathBuf) -> FirefoxInstall {
    let name = exe
        .parent()
        .and_then(Path::file_name)
        .map_or_else(|| "Firefox".to_owned(), |n| n.to_string_lossy().into_owned());
    let label = match firefox_version(&exe) {
        Some(version) => format!("{name} {version}"),
        None => name,
    };
    FirefoxInstall { path: exe.to_string_lossy().into_owned(), label }
}

/// `PathToExe` values registered by the Firefox installers (all editions, per-machine and per-user).
#[cfg(windows)]
fn registry_firefox_paths() -> Vec<PathBuf> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let mut paths = Vec::new();
    for root in [r"HKLM\SOFTWARE\Mozilla", r"HKCU\SOFTWARE\Mozilla", r"HKLM\SOFTWARE\WOW6432Node\Mozilla"] {
        let Ok(output) = Command::new("reg")
            .args(["query", root, "/s", "/v", "PathToExe"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .output()
        else {
            continue;
        };
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            if let Some((_, value)) = line.split_once("REG_SZ") {
                let path = PathBuf::from(value.trim());
                if path.file_name().is_some_and(|n| n.eq_ignore_ascii_case("firefox.exe")) {
                    paths.push(path);
                }
            }
        }
    }
    paths
}

/// All Firefox installations found on this machine, release first.
pub fn detect_firefox_installs() -> Vec<FirefoxInstall> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    #[cfg(windows)]
    {
        for var in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
            if let Some(base) = std::env::var_os(var) {
                let base = PathBuf::from(base);
                for dir in ["Mozilla Firefox", "Firefox Developer Edition", "Firefox Nightly"] {
                    candidates.push(base.join(dir).join("firefox.exe"));
                }
            }
        }
        candidates.extend(registry_firefox_paths());
    }
    #[cfg(target_os = "macos")]
    for app in ["Firefox", "Firefox Developer Edition", "Firefox Nightly"] {
        candidates.push(PathBuf::from(format!("/Applications/{app}.app/Contents/MacOS/firefox")));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    for path in ["/usr/bin/firefox", "/usr/bin/firefox-esr", "/usr/bin/firefox-developer-edition", "/snap/bin/firefox"] {
        candidates.push(PathBuf::from(path));
    }

    let mut seen = std::collections::HashSet::new();
    candidates
        .into_iter()
        .filter(|p| p.is_file())
        .filter(|p| seen.insert(p.to_string_lossy().to_lowercase()))
        .map(firefox_install)
        .collect()
}

/// Opens the user's Firefox with the WebDriver BiDi port (no-op if it already listens).
/// Its usual profile is kept: sessions, cookies and extensions are the user's own.
pub fn launch_debug_firefox(settings: &BrowserSettings) -> AppResult<String> {
    let endpoint = &settings.firefox_bidi_endpoint;
    if let Ok(version) = probe_firefox(endpoint) {
        return Ok(version);
    }
    let (_, host, port) = parse_endpoint(endpoint)?;
    if !is_loopback(&host) {
        return Err(AppError::Capture(
            Msg::coded(
                "firefoxUnreachableRemote",
                format!("No Firefox reachable on {host}:{port}. Automatic launch only works on this machine (localhost)."),
            )
            .param("address", format!("{host}:{port}")),
        ));
    }

    let firefox = match &settings.firefox_path {
        Some(path) => PathBuf::from(path),
        None => detect_firefox_installs().into_iter().next().map(|i| PathBuf::from(i.path)).ok_or_else(|| {
            AppError::Capture(Msg::coded(
                "firefoxNotFound",
                "Firefox not found: choose its executable in the browser settings.",
            ))
        })?,
    };
    if !firefox.is_file() {
        return Err(AppError::Capture(
            Msg::coded("firefoxExecutableNotFound", format!("Firefox executable not found: {}", firefox.display()))
                .param("path", firefox.display()),
        ));
    }

    let mut child = Command::new(&firefox)
        .args(["--remote-debugging-port", &port.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| {
            AppError::Capture(
                Msg::coded("firefoxLaunchFailed", format!("Could not launch Firefox ({}): {e}", firefox.display()))
                    .param("path", firefox.display())
                    .param("error", e),
            )
        })?;

    let deadline = Instant::now() + LAUNCH_TIMEOUT;
    let mut exited_at: Option<Instant> = None;
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(300));
        if let Ok(version) = probe_firefox(endpoint) {
            // Reap the process when the user closes it (avoids zombies on Unix).
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            return Ok(version);
        }
        if exited_at.is_none() && matches!(child.try_wait(), Ok(Some(_))) {
            exited_at = Some(Instant::now());
        }
        if exited_at.is_some_and(|t| t.elapsed() > HANDOVER_GRACE) {
            return Err(AppError::Capture(
                Msg::coded(
                    "firefoxAlreadyRunning",
                    format!(
                        "{} is already running without the debugging port: close all its windows, then try again.",
                        firefox.display()
                    ),
                )
                .param("path", firefox.display()),
            ));
        }
    }
    Err(AppError::Capture(
        Msg::coded("firefoxPortClosed", format!("Firefox started but does not open port {port}.")).param("port", port),
    ))
}

/// Turns the settings into what the agent needs, opening Chrome first if required.
pub fn resolve_target(
    settings: &BrowserSettings,
    start_url: Option<String>,
    default_profile: &Path,
) -> AppResult<CaptureTarget> {
    match settings.mode {
        BrowserMode::Managed => Ok(CaptureTarget::Launch { start_url }),
        BrowserMode::Attach => {
            if settings.auto_launch {
                launch_debug_chrome(settings, default_profile)?;
            } else {
                probe(&settings.cdp_endpoint)?;
            }
            Ok(CaptureTarget::Cdp { endpoint: settings.cdp_endpoint.clone(), start_url })
        }
        BrowserMode::AttachFirefox => Ok(CaptureTarget::Firefox {
            endpoint: settings.firefox_endpoint.clone(),
            start_url,
        }),
        BrowserMode::FirefoxBidi => {
            if settings.auto_launch {
                launch_debug_firefox(settings)?;
            } else {
                probe_firefox(&settings.firefox_bidi_endpoint)?;
            }
            Ok(CaptureTarget::FirefoxBidi { endpoint: settings.firefox_bidi_endpoint.clone(), start_url })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_endpoints() {
        assert!(parse_endpoint("http://127.0.0.1:9222").is_ok());
        assert!(parse_endpoint("ws://localhost:9222/devtools/browser/abc").is_ok());
        assert!(parse_endpoint("localhost:9222").is_err());
        assert!(parse_endpoint("ftp://x:1").is_err());
        assert!(is_loopback("localhost") && is_loopback("127.0.0.1") && is_loopback("::1"));
        assert!(!is_loopback("192.168.1.10"));
    }

    #[test]
    fn normalizes_settings() {
        let s = BrowserSettings {
            cdp_endpoint: "  ".into(),
            firefox_endpoint: " ws://localhost:9333 ".into(),
            chrome_path: Some("  ".into()),
            profile_dir: Some(" C:/p ".into()),
            ..BrowserSettings::default()
        }
        .normalized()
        .unwrap();
        assert_eq!(s.cdp_endpoint, DEFAULT_ENDPOINT);
        assert_eq!(s.firefox_endpoint, "ws://localhost:9333");
        assert_eq!(s.chrome_path, None);
        assert_eq!(s.profile_dir.as_deref(), Some("C:/p"));
    }

    #[test]
    fn validates_firefox_websocket_endpoint() {
        let settings = BrowserSettings {
            mode: BrowserMode::AttachFirefox,
            firefox_endpoint: "http://localhost:9333".into(),
            ..BrowserSettings::default()
        };
        assert!(settings.normalized().is_err());
    }

    #[test]
    fn validates_firefox_bidi_endpoint() {
        let settings = BrowserSettings {
            mode: BrowserMode::FirefoxBidi,
            firefox_bidi_endpoint: "http://localhost:9223".into(),
            ..BrowserSettings::default()
        };
        assert!(settings.normalized().is_err());
        let settings = BrowserSettings {
            mode: BrowserMode::FirefoxBidi,
            firefox_bidi_endpoint: " ".into(),
            firefox_path: Some(" ".into()),
            ..BrowserSettings::default()
        }
        .normalized()
        .unwrap();
        assert_eq!(settings.firefox_bidi_endpoint, DEFAULT_FIREFOX_BIDI_ENDPOINT);
        assert_eq!(settings.firefox_path, None);
    }

    #[test]
    fn probe_fails_cleanly_when_nothing_listens() {
        assert!(probe("http://127.0.0.1:1").is_err());
        assert!(probe_firefox("ws://127.0.0.1:1").is_err());
    }

    /// `WA_FIREFOX_ENDPOINT=ws://127.0.0.1:9223 cargo test -- --ignored probe_firefox_live`
    #[test]
    #[ignore = "needs a Firefox started with --remote-debugging-port"]
    fn probe_firefox_live() {
        let endpoint = std::env::var("WA_FIREFOX_ENDPOINT").unwrap_or_else(|_| DEFAULT_FIREFOX_BIDI_ENDPOINT.into());
        probe_firefox(&endpoint).unwrap();
    }

    #[test]
    #[ignore = "depends on the Firefox builds installed on this machine"]
    fn lists_installed_firefox() {
        let installs = detect_firefox_installs();
        println!("{installs:#?}");
        assert!(!installs.is_empty());
    }

    /// `WA_CDP_ENDPOINT=http://127.0.0.1:9222 cargo test -- --ignored probe_live`
    #[test]
    #[ignore = "needs a Chrome started with --remote-debugging-port"]
    fn probe_live() {
        let endpoint = std::env::var("WA_CDP_ENDPOINT").unwrap_or_else(|_| DEFAULT_ENDPOINT.into());
        let version = probe(&endpoint).unwrap();
        assert!(version.starts_with("Chrome/"), "{version}");
    }
}
