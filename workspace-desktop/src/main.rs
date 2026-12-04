#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::window::Color;
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Deserialize, Default, Clone)]
struct PeerConfig {
    name: Option<String>,
    url: Option<String>,
    #[serde(rename = "publicUrl")]
    public_url: Option<String>,
    token: Option<String>,
    primary: Option<bool>,
}

#[derive(Debug, Deserialize, Default)]
struct HudConfig {
    name: Option<String>,
    port: Option<u16>,
    token: Option<String>,
    #[serde(rename = "primaryHubUrl")]
    primary_hub_url: Option<String>,
    #[serde(rename = "desktopShortcut")]
    desktop_shortcut: Option<String>,
    #[serde(rename = "workspaceDir")]
    workspace_dir: Option<String>,
    #[serde(rename = "allowedRoots")]
    allowed_roots: Option<Vec<String>>,
    #[serde(rename = "pinnedProjects")]
    pinned_projects: Option<Vec<String>>,
    peers: Option<Vec<PeerConfig>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopInfo {
    desktop: bool,
    platform: String,
    local_machine: String,
    hostname: String,
    shortcut: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PickFolderResult {
    ok: bool,
    path: String,
    canceled: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TrashResult {
    ok: bool,
    trashed: String,
}

#[derive(Clone)]
struct TargetUrls {
    label: String,
    workspace: String,
    sessions: String,
    probe_url: String,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ActiveMode {
    Primary,
    Local,
}

struct RuntimeState {
    primary: Option<TargetUrls>,
    local: TargetUrls,
    local_port: u16,
    local_token: String,
    local_machine: String,
    workspace_dir: Option<PathBuf>,
    allowed_roots: Vec<String>,
    shortcut_label: Mutex<Option<String>>,
    mode: Mutex<ActiveMode>,
    pinned_local: Mutex<bool>,
}

impl RuntimeState {
    fn active_target(&self) -> (ActiveMode, TargetUrls) {
        let mode = *self.mode.lock().unwrap_or_else(|e| e.into_inner());
        if mode == ActiveMode::Primary {
            if let Some(ref p) = self.primary {
                return (ActiveMode::Primary, p.clone());
            }
        }
        (ActiveMode::Local, self.local.clone())
    }

    fn set_mode(&self, mode: ActiveMode, pin_local: bool) {
        if let Ok(mut g) = self.mode.lock() {
            *g = mode;
        }
        if let Ok(mut p) = self.pinned_local.lock() {
            *p = pin_local;
        }
    }

    fn is_pinned_local(&self) -> bool {
        *self.pinned_local.lock().unwrap_or_else(|e| e.into_inner())
    }
}

struct ManagedServer {
    child: Arc<Mutex<Option<Child>>>,
}

impl ManagedServer {
    fn stop(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

fn find_repo_root() -> Option<PathBuf> {
    if let Ok(env_root) = std::env::var("AI_HUD_ROOT") {
        let p = PathBuf::from(env_root);
        if p.join("server.js").exists() {
            return Some(p);
        }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.clone());
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.to_path_buf());
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent().map(Path::to_path_buf);
        for _ in 0..5 {
            if let Some(dir) = cur {
                candidates.push(dir.clone());
                cur = dir.parent().map(Path::to_path_buf);
            }
        }
    }

    candidates.into_iter().find(|p| p.join("server.js").exists())
}

fn read_hud_config(root: Option<&Path>) -> HudConfig {
    let config_path = std::env::var("AI_HUD_DATA_DIR")
        .ok()
        .map(|d| PathBuf::from(d).join("config.json"))
        .or_else(|| root.map(|r| r.join("data").join("config.json")));

    let Some(path) = config_path else {
        return HudConfig::default();
    };
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<HudConfig>(&raw).ok())
        .unwrap_or_default()
}

fn port_open(port: u16) -> bool {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

fn ensure_local_server(root: Option<&Path>, port: u16) -> Option<Child> {
    if port_open(port) {
        return None;
    }
    let root_dir = root?;
    let mut cmd = Command::new("node");
    cmd.arg("server.js").current_dir(root_dir);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let child = cmd.spawn().ok()?;
    for _ in 0..24 {
        if port_open(port) {
            break;
        }
        thread::sleep(Duration::from_millis(250));
    }
    Some(child)
}

fn build_target_from_url(label: String, raw_url: &str, probe_override: Option<String>) -> Option<TargetUrls> {
    let trimmed = raw_url.trim().trim_end_matches('/').to_string();
    if trimmed.is_empty() {
        return None;
    }
    let workspace = if trimmed.contains("/workspace") {
        trimmed.clone()
    } else if let Some((base, query)) = trimmed.split_once('?') {
        format!("{}/workspace?{}", base.trim_end_matches('/'), query)
    } else {
        format!("{}/workspace", trimmed)
    };
    let sessions = trimmed.replace("/workspace", "");
    let probe_url = probe_override.unwrap_or_else(|| workspace.clone());
    Some(TargetUrls {
        label,
        workspace,
        sessions,
        probe_url,
    })
}

fn build_endpoints(cfg: &HudConfig) -> (Option<TargetUrls>, TargetUrls, u16, String) {
    let port = cfg.port.unwrap_or(8787);
    let local_token = cfg.token.clone().unwrap_or_default();
    let q = if local_token.is_empty() {
        String::new()
    } else {
        format!("?t={}", local_token)
    };
    let local = TargetUrls {
        label: "Local (Offline)".to_string(),
        workspace: format!("http://127.0.0.1:{}/workspace{}", port, q),
        sessions: format!("http://127.0.0.1:{}/{}", port, q),
        probe_url: format!("http://127.0.0.1:{}/api/workspace/index{}", port, q),
    };

    // Peer marcado como primary: true em config.json
    let primary_peer = cfg
        .peers
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .find(|p| p.primary == Some(true) && p.url.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false));

    let peer_probe = primary_peer.and_then(|p| {
        let base = p.url.as_deref()?.trim().trim_end_matches('/');
        let tok = p.token.as_deref().unwrap_or("").trim();
        if tok.is_empty() {
            Some(format!("{}/api/workspace/index", base))
        } else {
            Some(format!("{}/api/workspace/index?t={}", base, tok))
        }
    });

    // 1. AI_HUD_URL env var
    if let Ok(env_url) = std::env::var("AI_HUD_URL") {
        if let Some(t) = build_target_from_url("VPS Principal".to_string(), &env_url, peer_probe.clone()) {
            return (Some(t), local, port, local_token);
        }
    }

    // 2. config.primaryHubUrl
    if let Some(ref hub_url) = cfg.primary_hub_url {
        if let Some(t) = build_target_from_url("VPS Principal".to_string(), hub_url, peer_probe.clone()) {
            return (Some(t), local, port, local_token);
        }
    }

    // 3. Peer com primary: true (usa publicUrl HTTPS se configurado, senão url direta)
    if let Some(p) = primary_peer {
        let base = p
            .public_url
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or(p.url.as_deref())
            .unwrap_or("")
            .trim()
            .trim_end_matches('/');
        let tok = p.token.as_deref().unwrap_or("").trim();
        let full = if tok.is_empty() {
            base.to_string()
        } else {
            format!("{}/?t={}", base, tok)
        };
        let label = p.name.clone().unwrap_or_else(|| "VPS Principal".to_string());
        if let Some(t) = build_target_from_url(label, &full, peer_probe) {
            return (Some(t), local, port, local_token);
        }
    }

    (None, local, port, local_token)
}

fn is_endpoint_reachable(probe_url: &str) -> bool {
    let Ok(url) = Url::parse(probe_url) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    let scheme = url.scheme();
    let port = url.port_or_known_default().unwrap_or(if scheme == "https" { 443 } else { 80 });
    let Ok(mut addrs) = (host, port).to_socket_addrs() else {
        return false;
    };
    let Some(addr) = addrs.next() else {
        return false;
    };
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(1800)) else {
        return false;
    };
    if scheme != "http" {
        return true;
    }
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1800)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(1200)));
    let path_q = match url.query() {
        Some(q) => format!("{}?{}", url.path(), q),
        None => url.path().to_string(),
    };
    let req = format!(
        "GET {} HTTP/1.1\r\nHost: {}:{}\r\nConnection: close\r\n\r\n",
        path_q, host, port
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 256];
    let Ok(n) = stream.read(&mut buf) else {
        return false;
    };
    let head = String::from_utf8_lossy(&buf[..n]);
    head.starts_with("HTTP/1.1 200") || head.starts_with("HTTP/1.0 200")
}

fn trigger_local_peer_sync(port: u16, token: &str) {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(1200)) else {
        return;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(12)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(1500)));
    let path = if token.is_empty() {
        "/api/workspace/peer-sync".to_string()
    } else {
        format!("/api/workspace/peer-sync?t={}", token)
    };
    let body = "{}";
    let req = format!(
        "POST {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        path,
        port,
        body.len(),
        body
    );
    let _ = stream.write_all(req.as_bytes());
    let mut drain = [0u8; 512];
    let _ = stream.read(&mut drain);
}

fn window_title(base: &str, label: &str) -> String {
    format!("{} — {}", base, label)
}

fn open_or_focus_window(app: &AppHandle, label: &str, title: &str, url_str: &str, w: f64, h: f64) {
    if let Some(win) = app.get_webview_window(label) {
        let _ = win.set_title(title);
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        return;
    }
    if let Ok(url) = Url::parse(url_str) {
        let _ = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
            .title(title)
            .background_color(APP_BG)
            .inner_size(w, h)
            .min_inner_size(840.0, 560.0)
            .center()
            .build();
    }
}

fn switch_workspace_window(app: &AppHandle, target: &TargetUrls, focus: bool) {
    let title = window_title("AI Workspace", &target.label);
    if let Some(win) = app.get_webview_window("workspace") {
        let _ = win.set_title(&title);
        if let Ok(url) = Url::parse(&target.workspace) {
            let _ = win.navigate(url);
        }
        if focus {
            let _ = win.show();
            let _ = win.unminimize();
            let _ = win.set_focus();
        }
    } else if focus {
        open_or_focus_window(app, "workspace", &title, &target.workspace, 1360.0, 860.0);
    }
}

fn open_in_browser(url: &str) {
    let Ok(parsed) = Url::parse(url) else {
        return;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return;
    }
    let clean_url = parsed.as_str();
    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("rundll32.exe");
        cmd.args(["url.dll,FileProtocolHandler", clean_url]);
        cmd.creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(clean_url).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = Command::new("xdg-open").arg(clean_url).spawn();
    }
}

const APP_BG: Color = Color(14, 15, 18, 255);

fn update_boot_progress(app: &AppHandle, pct: u8, text: &str, step_idx: u8) {
    if let Some(ws) = app.get_webview_window("workspace") {
        let escaped = text.replace('\\', "\\\\").replace('\'', "\\'");
        let js = format!(
            "if(window.__setBootProgress){{window.__setBootProgress({}, '{}', {});}}",
            pct, escaped, step_idx
        );
        let _ = ws.eval(&js);
    }
}

fn extract_open_url_arg(args: &[String]) -> Option<String> {
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        if arg == "--open-url" {
            if let Some(u) = it.next() {
                if u.starts_with("http://") || u.starts_with("https://") {
                    return Some(u.clone());
                }
            }
        } else if let Some(rest) = arg.strip_prefix("--open-url=") {
            if rest.starts_with("http://") || rest.starts_with("https://") {
                return Some(rest.to_string());
            }
        }
    }
    None
}

fn detect_local_machine(cfg: &HudConfig) -> String {
    if let Some(ref name) = cfg.name {
        let clean = name.trim();
        if !clean.is_empty() {
            return clean.to_string();
        }
    }
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_default()
        .trim()
        .to_string()
}

fn strip_windows_verbatim(path: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        let s = path.to_string_lossy();
        if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{}", rest));
        }
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    path.to_path_buf()
}

fn resolve_workspace_dir(root: Option<&Path>, cfg: &HudConfig) -> Option<PathBuf> {
    if let Some(ref custom) = cfg.workspace_dir {
        let clean = custom.trim();
        if !clean.is_empty() {
            return Some(PathBuf::from(clean));
        }
    }
    if let Ok(data_dir) = std::env::var("AI_HUD_DATA_DIR") {
        let clean = data_dir.trim();
        if !clean.is_empty() {
            return Some(PathBuf::from(clean).join("workspace"));
        }
    }
    root.map(|r| r.join("data").join("workspace"))
}

fn origin_matches_url(candidate: &Url, allowed_raw: &str) -> bool {
    let Ok(allowed) = Url::parse(allowed_raw) else {
        return false;
    };
    candidate.scheme() == allowed.scheme()
        && candidate.host_str() == allowed.host_str()
        && candidate.port_or_known_default() == allowed.port_or_known_default()
}

fn is_trusted_url(url: &Url, rt: &RuntimeState) -> bool {
    if url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost") {
        return true;
    }
    if origin_matches_url(url, &rt.local.workspace) {
        return true;
    }
    if url.scheme() == "http"
        && matches!(url.host_str(), Some("127.0.0.1") | Some("localhost"))
        && url.port_or_known_default() == Some(rt.local_port)
    {
        return true;
    }
    if let Some(ref p) = rt.primary {
        if origin_matches_url(url, &p.workspace) || origin_matches_url(url, &p.probe_url) {
            return true;
        }
    }
    false
}

fn ensure_trusted_window(window: &tauri::WebviewWindow, rt: &RuntimeState) -> Result<(), String> {
    let current = window
        .url()
        .map_err(|_| "Origem da janela indisponível.".to_string())?;
    if !is_trusted_url(&current, rt) {
        return Err("Origem não autorizada para comandos nativos.".to_string());
    }
    Ok(())
}

fn collect_authorized_roots(rt: &RuntimeState) -> Vec<PathBuf> {
    let mut raw_roots: Vec<String> = rt.allowed_roots.clone();
    if let Some(ref ws_dir) = rt.workspace_dir {
        let ws_file = ws_dir.join("workspace.json");
        if let Ok(raw) = fs::read_to_string(ws_file) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(entities) = val.get("entities").and_then(|v| v.as_array()) {
                    for ent in entities {
                        if let Some(bindings) = ent.get("projectBindings").and_then(|v| v.as_array()) {
                            for b in bindings {
                                if let Some(c) = b.get("cwd").and_then(|v| v.as_str()) {
                                    if !c.trim().is_empty() {
                                        raw_roots.push(c.trim().to_string());
                                    }
                                }
                            }
                        }
                    }
                }
                if let Some(gm) = val.get("groupMeta").and_then(|v| v.as_object()) {
                    for meta in gm.values() {
                        if let Some(c) = meta.get("rootCwd").and_then(|v| v.as_str()) {
                            if !c.trim().is_empty() {
                                raw_roots.push(c.trim().to_string());
                            }
                        }
                    }
                }
            }
        }
    }
    raw_roots
        .into_iter()
        .filter_map(|p| fs::canonicalize(p).ok())
        .collect()
}

fn is_authorized_project_cwd(real_cwd: &Path, rt: &RuntimeState) -> bool {
    let roots = collect_authorized_roots(rt);
    if roots.is_empty() {
        return false;
    }
    roots.iter().any(|r| real_cwd.starts_with(r))
}

fn is_protected_for_trash(rel_path: &str) -> bool {
    let norm = rel_path.replace('\\', "/").to_lowercase();
    let segs: Vec<&str> = norm
        .split('/')
        .map(|s| s.trim_end_matches(|c| c == '.' || c == ' '))
        .filter(|s| !s.is_empty())
        .collect();
    if segs.is_empty() {
        return true;
    }
    if segs.iter().any(|&s| s == ".git" || s == ".ai-workspace" || s == ".ai-memory") {
        return true;
    }
    if let Some(last) = segs.last() {
        if *last == ".env"
            || last.starts_with(".env.")
            || last.ends_with(".key")
            || last.ends_with(".pem")
            || last.ends_with(".p12")
            || last.starts_with("id_rsa")
            || *last == "config.json"
        {
            return true;
        }
    }
    false
}

fn resolve_contained_project_path(
    cwd: &str,
    rel_path: &str,
    rt: &RuntimeState,
    for_trash: bool,
) -> Result<PathBuf, String> {
    let clean_cwd = cwd.trim();
    let clean_rel = rel_path.trim().replace('\\', "/");
    if clean_cwd.is_empty() || clean_rel.is_empty() {
        return Err("Caminho do projeto ou arquivo inválido.".to_string());
    }
    if clean_rel.contains('\0')
        || clean_rel.starts_with('/')
        || clean_rel.contains(':')
    {
        return Err("Caminho relativo inválido.".to_string());
    }

    let real_cwd = fs::canonicalize(clean_cwd)
        .map_err(|_| "Pasta do projeto não encontrada nesta máquina.".to_string())?;
    if !real_cwd.is_dir() {
        return Err("Pasta do projeto inválida.".to_string());
    }
    if !is_authorized_project_cwd(&real_cwd, rt) {
        return Err("Pasta fora dos projetos autorizados do AI Workspace.".to_string());
    }

    let mut joined = real_cwd.clone();
    let mut depth = 0usize;
    for comp in Path::new(&clean_rel).components() {
        match comp {
            Component::Normal(part) => {
                joined.push(part);
                depth += 1;
                if for_trash {
                    let meta = fs::symlink_metadata(&joined)
                        .map_err(|_| "Arquivo não encontrado.".to_string())?;
                    if meta.file_type().is_symlink() {
                        return Err("Links simbólicos/junctions não podem ser enviados para a Lixeira.".to_string());
                    }
                }
            }
            Component::CurDir => {}
            _ => return Err("Caminho relativo contém segmento proibido.".to_string()),
        }
    }
    if depth == 0 {
        return Err("Não é permitido operar na raiz do projeto.".to_string());
    }
    let leaf_meta = fs::symlink_metadata(&joined)
        .map_err(|_| "Arquivo ou pasta não encontrado.".to_string())?;
    if for_trash && !leaf_meta.is_file() {
        return Err("Apenas arquivos comuns podem ser enviados para a Lixeira.".to_string());
    }

    let real_target = fs::canonicalize(&joined)
        .map_err(|_| "Não foi possível resolver o destino.".to_string())?;
    if !real_target.starts_with(&real_cwd) || real_target == real_cwd {
        return Err("Destino fora da pasta do projeto (bloqueado por segurança).".to_string());
    }
    if for_trash {
        let rel_real = real_target
            .strip_prefix(&real_cwd)
            .map_err(|_| "Destino fora da pasta do projeto.".to_string())?;
        let rel_real_str = rel_real.to_string_lossy();
        if is_protected_for_trash(&rel_real_str) {
            return Err("Arquivo protegido não pode ser enviado para a Lixeira.".to_string());
        }
    }
    Ok(strip_windows_verbatim(&real_target))
}

fn toggle_workspace_window(app: &AppHandle) {
    let rt = app.state::<Arc<RuntimeState>>();
    let (_, target) = rt.active_target();
    let title = window_title("AI Workspace", &target.label);
    if let Some(win) = app.get_webview_window("workspace") {
        let visible = win.is_visible().unwrap_or(false);
        let minimized = win.is_minimized().unwrap_or(false);
        let focused = win.is_focused().unwrap_or(false);
        if visible && !minimized && focused {
            let _ = win.hide();
        } else {
            let _ = win.set_title(&title);
            let _ = win.show();
            let _ = win.unminimize();
            let _ = win.set_focus();
        }
    } else {
        open_or_focus_window(app, "workspace", &title, &target.workspace, 1360.0, 860.0);
    }
}

fn register_global_shortcut(app: &AppHandle, configured: Option<&str>) -> Option<String> {
    let env_val = std::env::var("AI_HUD_SHORTCUT").ok();
    let raw_pref = env_val
        .as_deref()
        .or(configured)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if let Some(pref) = raw_pref {
        if pref.eq_ignore_ascii_case("none") || pref.eq_ignore_ascii_case("off") {
            return None;
        }
        if app.global_shortcut().register(pref).is_ok() {
            return Some(pref.to_string());
        }
    }

    for candidate in ["Ctrl+Alt+Space", "Ctrl+Shift+Alt+Space"] {
        if app.global_shortcut().register(candidate).is_ok() {
            return Some(candidate.to_string());
        }
    }
    None
}

#[tauri::command]
fn desktop_info(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<RuntimeState>>,
) -> Result<DesktopInfo, String> {
    ensure_trusted_window(&window, &state)?;
    let shortcut = state
        .shortcut_label
        .lock()
        .ok()
        .and_then(|g| g.clone());
    let hostname = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_default()
        .trim()
        .to_string();
    Ok(DesktopInfo {
        desktop: true,
        platform: std::env::consts::OS.to_string(),
        local_machine: state.local_machine.clone(),
        hostname,
        shortcut,
    })
}

#[tauri::command]
async fn pick_folder_native(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<RuntimeState>>,
    initial_dir: Option<String>,
) -> Result<PickFolderResult, String> {
    ensure_trusted_window(&window, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new().set_title("Selecionar pasta do projeto");
        if let Some(dir) = initial_dir {
            let clean = dir.trim();
            if !clean.is_empty() {
                let p = PathBuf::from(clean);
                if p.is_dir() {
                    dialog = dialog.set_directory(p);
                }
            }
        }
        match dialog.pick_folder() {
            Some(picked) => Ok(PickFolderResult {
                ok: true,
                path: strip_windows_verbatim(&picked).to_string_lossy().to_string(),
                canceled: false,
            }),
            None => Ok(PickFolderResult {
                ok: true,
                path: String::new(),
                canceled: true,
            }),
        }
    })
    .await
    .map_err(|e| format!("Falha ao abrir seletor nativo: {}", e))?
}

#[tauri::command]
async fn trash_path_native(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<RuntimeState>>,
    cwd: String,
    rel_path: String,
) -> Result<TrashResult, String> {
    ensure_trusted_window(&window, &state)?;
    if is_protected_for_trash(&rel_path) {
        return Err("Arquivo protegido não pode ser enviado para a Lixeira.".to_string());
    }
    let target = resolve_contained_project_path(&cwd, &rel_path, &state, true)?;
    tauri::async_runtime::spawn_blocking(move || {
        trash::delete(&target).map_err(|e| format!("Falha ao mover para a Lixeira: {}", e))?;
        Ok(TrashResult {
            ok: true,
            trashed: rel_path,
        })
    })
    .await
    .map_err(|e| format!("Falha ao mover para a Lixeira: {}", e))?
}

#[tauri::command]
fn reveal_in_explorer(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<RuntimeState>>,
    cwd: String,
    rel_path: Option<String>,
) -> Result<bool, String> {
    ensure_trusted_window(&window, &state)?;
    let target = match rel_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(rel) => resolve_contained_project_path(&cwd, rel, &state, false)?,
        None => {
            let real_cwd = fs::canonicalize(cwd.trim())
                .map_err(|_| "Pasta do projeto não encontrada nesta máquina.".to_string())?;
            if !real_cwd.is_dir() {
                return Err("Pasta do projeto inválida.".to_string());
            }
            if !is_authorized_project_cwd(&real_cwd, &state) {
                return Err("Pasta fora dos projetos autorizados do AI Workspace.".to_string());
            }
            strip_windows_verbatim(&real_cwd)
        }
    };
    let select_file = rel_path.as_deref().map(str::trim).map(|s| !s.is_empty()).unwrap_or(false);

    #[cfg(target_os = "windows")]
    {
        let target_str = target.to_string_lossy();
        if target_str.contains('"') || target_str.contains('\0') || target_str.contains('\r') || target_str.contains('\n') {
            return Err("Caminho inválido para o Windows Explorer.".to_string());
        }
        let mut cmd = Command::new("explorer.exe");
        if select_file {
            cmd.raw_arg(format!("/select,\"{}\"", target_str));
        } else {
            cmd.arg(target.as_os_str());
        }
        cmd.spawn()
            .map_err(|e| format!("Falha ao abrir o Explorer: {}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("open");
        if select_file {
            cmd.arg("-R");
        }
        cmd.arg(target.as_os_str());
        cmd.spawn()
            .map_err(|e| format!("Falha ao abrir o Finder: {}", e))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = if select_file {
            target.parent().unwrap_or(&target)
        } else {
            target.as_path()
        };
        Command::new("xdg-open")
            .arg(dir.as_os_str())
            .spawn()
            .map_err(|e| format!("Falha ao abrir gerenciador de arquivos: {}", e))?;
    }
    Ok(true)
}

fn main() {
    let startup_args: Vec<String> = std::env::args().collect();
    let initial_open_url = extract_open_url_arg(&startup_args);
    let root = find_repo_root();
    let cfg = read_hud_config(root.as_deref());
    let local_machine = detect_local_machine(&cfg);
    let workspace_dir = resolve_workspace_dir(root.as_deref(), &cfg);
    let mut allowed_roots: Vec<String> = Vec::new();
    if let Some(ref roots) = cfg.allowed_roots {
        allowed_roots.extend(roots.iter().cloned());
    }
    if let Some(ref pins) = cfg.pinned_projects {
        allowed_roots.extend(pins.iter().cloned());
    }
    let configured_shortcut = cfg.desktop_shortcut.clone();
    let (primary, local, local_port, local_token) = build_endpoints(&cfg);

    let managed = ManagedServer {
        child: Arc::new(Mutex::new(None)),
    };
    let managed_child_boot = managed.child.clone();
    let runtime = Arc::new(RuntimeState {
        primary,
        local,
        local_port,
        local_token,
        local_machine,
        workspace_dir,
        allowed_roots,
        shortcut_label: Mutex::new(None),
        mode: Mutex::new(ActiveMode::Local),
        pinned_local: Mutex::new(false),
    });
    let runtime_setup = runtime.clone();
    let root_boot = root.clone();

    let app = tauri::Builder::default()
        .manage(managed)
        .manage(runtime)
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let rt = app.state::<Arc<RuntimeState>>();
            let (_, target) = rt.active_target();
            let title = window_title("AI Workspace", &target.label);
            if let Some(deep_url) = extract_open_url_arg(&args) {
                if let Ok(parsed) = Url::parse(&deep_url) {
                    if is_trusted_url(&parsed, &rt) {
                        if let Some(win) = app.get_webview_window("workspace") {
                            let _ = win.set_title(&title);
                            let _ = win.navigate(parsed);
                            let _ = win.show();
                            let _ = win.unminimize();
                            let _ = win.set_focus();
                        } else {
                            open_or_focus_window(app, "workspace", &title, &deep_url, 1360.0, 860.0);
                        }
                        return;
                    }
                }
            }
            open_or_focus_window(app, "workspace", &title, &target.workspace, 1360.0, 860.0);
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_workspace_window(app);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            desktop_info,
            pick_folder_native,
            trash_path_native,
            reveal_in_explorer
        ])
        .on_window_event(|window, event| {
            if window.label() == "workspace" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(move |app| {
            // 1. Janela ÚNICA real do AI Workspace aberta instantaneamente em boot.html (skeleton 3 colunas embutido em RAM).
            // Evita criar 2ª janela oculta (que o WebView2 congela no Windows causando segundos de tela preta).
            let _ = WebviewWindowBuilder::new(app, "workspace", WebviewUrl::App("boot.html".into()))
                .title("AI Workspace")
                .background_color(APP_BG)
                .inner_size(1360.0, 860.0)
                .min_inner_size(840.0, 560.0)
                .center()
                .build();

            // 2. Boot assíncrono na mesma janela: reporta cada etapa no skeleton e navega diretamente para o Hub ativo.
            // O Chromium mantém o skeleton de boot.html pintado na tela até o primeiro byte de index.html (que continua o mesmo skeleton!).
            {
                let app_boot = app.handle().clone();
                let rt_boot = runtime_setup.clone();
                let managed_child = managed_child_boot.clone();
                let root_dir = root_boot.clone();
                let start_url_override = initial_open_url.clone();
                thread::spawn(move || {
                    thread::sleep(Duration::from_millis(80));
                    update_boot_progress(&app_boot, 18, "Verificando servidor local…", 0);
                    let spawned = ensure_local_server(root_dir.as_deref(), rt_boot.local_port);
                    if let Ok(mut g) = managed_child.lock() {
                        *g = spawned;
                    }

                    let mode = match rt_boot.primary {
                        Some(ref p) => {
                            let msg = format!("Conectando ao Hub ({})…", p.label);
                            update_boot_progress(&app_boot, 44, &msg, 1);
                            if is_endpoint_reachable(&p.probe_url) {
                                ActiveMode::Primary
                            } else {
                                ActiveMode::Local
                            }
                        }
                        None => ActiveMode::Local,
                    };
                    rt_boot.set_mode(mode, false);
                    let (_, target) = rt_boot.active_target();
                    let load_msg = if mode == ActiveMode::Primary {
                        format!("Carregando interface de {}…", target.label)
                    } else {
                        "VPS indisponível — carregando modo Local…".to_string()
                    };
                    update_boot_progress(&app_boot, 68, &load_msg, 2);

                    let title = window_title("AI Workspace", &target.label);
                    let trusted_override = start_url_override.filter(|raw| {
                        Url::parse(raw).map(|u| is_trusted_url(&u, &rt_boot)).unwrap_or(false)
                    });
                    let nav_url = trusted_override.unwrap_or_else(|| target.workspace.clone());
                    if let Some(ws) = app_boot.get_webview_window("workspace") {
                        let _ = ws.set_title(&title);
                        if let Ok(url) = Url::parse(&nav_url) {
                            let _ = ws.navigate(url);
                        }
                    } else {
                        open_or_focus_window(&app_boot, "workspace", &title, &nav_url, 1360.0, 860.0);
                    }
                });
            }

            // Monitor em segundo plano: se abriu em Fallback Local e a VPS voltar,
            // sincroniza alterações offline e reconecta na VPS Principal automaticamente.
            if let Some(ref primary_target) = runtime_setup.primary {
                let app_bg = app.handle().clone();
                let rt_bg = runtime_setup.clone();
                let primary_bg = primary_target.clone();
                thread::spawn(move || {
                    let mut fail_streak: u8 = 0;
                    loop {
                        thread::sleep(Duration::from_secs(15));
                        if rt_bg.is_pinned_local() {
                            fail_streak = 0;
                            continue;
                        }
                        let (cur_mode, _) = rt_bg.active_target();
                        let vps_up = is_endpoint_reachable(&primary_bg.probe_url);
                        if vps_up {
                            fail_streak = 0;
                            if cur_mode == ActiveMode::Local {
                                trigger_local_peer_sync(rt_bg.local_port, &rt_bg.local_token);
                                rt_bg.set_mode(ActiveMode::Primary, false);
                                switch_workspace_window(&app_bg, &primary_bg, false);
                            }
                        } else if cur_mode == ActiveMode::Primary {
                            fail_streak = fail_streak.saturating_add(1);
                            if fail_streak >= 2 {
                                rt_bg.set_mode(ActiveMode::Local, false);
                                switch_workspace_window(&app_bg, &rt_bg.local, false);
                            }
                        }
                    }
                });
            }

            let active_shortcut = register_global_shortcut(app.handle(), configured_shortcut.as_deref());
            if let Ok(mut g) = runtime_setup.shortcut_label.lock() {
                *g = active_shortcut.clone();
            }
            let open_ws_label = match active_shortcut.as_deref() {
                Some(sc) => format!("Mostrar / Ocultar AI Workspace ({})", sc),
                None => "Abrir AI Workspace".to_string(),
            };
            let open_ws = MenuItem::with_id(app, "open_workspace", open_ws_label, true, None::<&str>)?;
            let open_hud = MenuItem::with_id(app, "open_sessions", "Abrir Sessões HUD (2ª janela)", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let use_vps = MenuItem::with_id(
                app,
                "use_primary",
                "Usar VPS Principal",
                runtime_setup.primary.is_some(),
                None::<&str>,
            )?;
            let use_local = MenuItem::with_id(app, "use_local", "Usar Local (Fallback)", true, None::<&str>)?;
            let sync_now = MenuItem::with_id(app, "sync_now", "Sincronizar Workspace agora", true, None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let open_ext = MenuItem::with_id(app, "open_browser", "Abrir no navegador", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Sair", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &open_ws, &open_hud, &sep1, &use_vps, &use_local, &sync_now, &sep2, &open_ext,
                    &quit,
                ],
            )?;

            let mut tray = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("AI Workspace & AI HUD")
                .on_menu_event(|app, event| {
                    let rt = app.state::<Arc<RuntimeState>>();
                    match event.id.as_ref() {
                        "open_workspace" => {
                            let (_, target) = rt.active_target();
                            let title = window_title("AI Workspace", &target.label);
                            open_or_focus_window(app, "workspace", &title, &target.workspace, 1360.0, 860.0);
                        }
                        "open_sessions" => {
                            let (_, target) = rt.active_target();
                            let title = window_title("AI HUD — Sessões", &target.label);
                            open_or_focus_window(app, "sessions", &title, &target.sessions, 1080.0, 780.0);
                        }
                        "use_primary" => {
                            if let Some(ref p) = rt.primary {
                                if is_endpoint_reachable(&p.probe_url) {
                                    let port = rt.local_port;
                                    let tok = rt.local_token.clone();
                                    let app_c = app.clone();
                                    let p_c = p.clone();
                                    let rt_c = rt.inner().clone();
                                    thread::spawn(move || {
                                        trigger_local_peer_sync(port, &tok);
                                        rt_c.set_mode(ActiveMode::Primary, false);
                                        switch_workspace_window(&app_c, &p_c, true);
                                    });
                                } else {
                                    rt.set_mode(ActiveMode::Local, false);
                                    switch_workspace_window(app, &rt.local, true);
                                }
                            }
                        }
                        "use_local" => {
                            rt.set_mode(ActiveMode::Local, true);
                            switch_workspace_window(app, &rt.local, true);
                        }
                        "sync_now" => {
                            let port = rt.local_port;
                            let tok = rt.local_token.clone();
                            thread::spawn(move || {
                                trigger_local_peer_sync(port, &tok);
                            });
                        }
                        "open_browser" => {
                            let (_, target) = rt.active_target();
                            open_in_browser(&target.workspace);
                        }
                        "quit" => {
                            app.state::<ManagedServer>().stop();
                            app.exit(0);
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        let rt = app.state::<Arc<RuntimeState>>();
                        let (_, target) = rt.active_target();
                        let title = window_title("AI Workspace", &target.label);
                        open_or_focus_window(app, "workspace", &title, &target.workspace, 1360.0, 860.0);
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            let _ = tray.build(app)?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("erro ao inicializar AI Workspace desktop");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            app_handle.state::<ManagedServer>().stop();
        }
    });
}
