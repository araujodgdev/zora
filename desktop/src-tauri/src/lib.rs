//! Zora Desktop shell: a lightweight Tauri v2 window onto the Zora web app,
//! plus an Agent Client Protocol (ACP) bridge for local `agy acp` sessions.

mod acp;

use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::webview::NewWindowResponse;
use tauri::{Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;
use url::Url;

use acp::{AcpConnectResult, AcpManager, AcpStatus};

const DEFAULT_SERVER_URL: &str = "https://zora.lume.software";

/// App-wide state shared with every command.
pub struct DesktopState {
    server_url: String,
    acp: AcpManager,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopInfo {
    version: String,
    platform: String,
    server_url: String,
    studio_available: bool,
    lightcraft_available: bool,
    agy_installed: bool,
}

/// Resolve the server URL from `--url <url>` / `--url=<url>`, then
/// `ZORA_DESKTOP_URL`, then the production default. Exits on invalid input.
fn resolve_server_url() -> String {
    let mut args = std::env::args().skip(1);
    let mut candidate: Option<String> = None;
    while let Some(arg) = args.next() {
        if arg == "--url" {
            candidate = args.next();
            break;
        }
        if let Some(value) = arg.strip_prefix("--url=") {
            candidate = Some(value.to_string());
            break;
        }
    }
    let raw = candidate
        .or_else(|| std::env::var("ZORA_DESKTOP_URL").ok())
        .unwrap_or_else(|| DEFAULT_SERVER_URL.to_string());
    normalize_server_url(&raw).unwrap_or_else(|message| {
        eprintln!("{message}");
        std::process::exit(1);
    })
}

/// Accept only the production origin and the local dev origin, trimming a
/// trailing slash. Rejects paths, queries, credentials and unexpected ports.
fn normalize_server_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let invalid = || {
        format!(
            "URL do servidor Zora inválida: \"{raw}\". Use https://zora.lume.software ou http://localhost:3000."
        )
    };
    let parsed = Url::parse(trimmed).map_err(|_| invalid())?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(invalid());
    }
    if (parsed.path() != "/" && !parsed.path().is_empty())
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(invalid());
    }
    let host = parsed.host_str().ok_or_else(invalid)?;
    match (parsed.scheme(), host, parsed.port()) {
        ("https", "zora.lume.software", None | Some(443)) => {
            Ok("https://zora.lume.software".to_string())
        }
        ("http", "localhost" | "127.0.0.1", Some(3000)) => Ok(format!("http://{host}:3000")),
        _ => Err(invalid()),
    }
}

/// Validate an external URL before handing it to the OS default browser.
/// Only `http:` and `https:` URLs are allowed.
fn validate_external_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    let parsed = Url::parse(trimmed)
        .map_err(|_| format!("URL externa inválida: \"{trimmed}\"."))?;
    match parsed.scheme() {
        "http" | "https" if parsed.host_str().is_some() => Ok(parsed),
        _ => Err(format!(
            "Esquema de URL não permitido: \"{}\". Use http:// ou https://.",
            parsed.scheme()
        )),
    }
}

/// Returns `true` when `target` shares scheme, host and effective port with `origin`.
fn is_same_origin(target: &Url, origin: &Url) -> bool {
    target.scheme() == origin.scheme()
        && target.host_str() == origin.host_str()
        && target.port_or_known_default() == origin.port_or_known_default()
}

/// Cheap TCP reachability probe used to decide between the remote app and the
/// local offline fallback at startup (and while reconnecting).
fn server_reachable(server_url: &str) -> bool {
    let Ok(url) = Url::parse(server_url) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    let port = url.port_or_known_default().unwrap_or(443);
    let Ok(addrs) = (host, port).to_socket_addrs() else {
        return false;
    };
    let timeout = if host == "localhost" || host == "127.0.0.1" {
        Duration::from_millis(400)
    } else {
        Duration::from_millis(1500)
    };
    addrs
        .into_iter()
        .any(|addr| TcpStream::connect_timeout(&addr, timeout).is_ok())
}

/// While the offline fallback is shown, poll the server and navigate the main
/// window to it automatically as soon as it comes back.
fn spawn_reconnect_watcher(window: tauri::WebviewWindow, server_url: String) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(3));
        if server_reachable(&server_url) {
            let script = format!("location.replace({});", serde_json::json!(server_url));
            let _ = window.eval(&script);
            break;
        }
    });
}

#[tauri::command]
fn desktop_info(state: State<'_, DesktopState>) -> DesktopInfo {
    DesktopInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: std::env::consts::OS.to_string(),
        server_url: state.server_url.clone(),
        studio_available: false,
        lightcraft_available: false,
        agy_installed: acp::find_agy_binary().is_some(),
    }
}

#[tauri::command]
fn open_external_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let parsed = validate_external_url(&url)?;
    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|err| format!("Não foi possível abrir o navegador: {err}"))
}

#[tauri::command]
fn acp_status(state: State<'_, DesktopState>) -> AcpStatus {
    state.acp.status()
}

#[tauri::command]
async fn acp_connect(
    app: tauri::AppHandle,
    state: State<'_, DesktopState>,
) -> Result<AcpConnectResult, String> {
    let manager = state.acp.clone();
    tauri::async_runtime::spawn_blocking(move || manager.connect(&app))
        .await
        .map_err(|err| format!("Erro interno ao conectar ao Antigravity: {err}"))?
}

#[tauri::command]
async fn acp_authenticate(
    app: tauri::AppHandle,
    state: State<'_, DesktopState>,
    method_id: String,
) -> Result<AcpConnectResult, String> {
    let manager = state.acp.clone();
    tauri::async_runtime::spawn_blocking(move || manager.authenticate(&app, &method_id))
        .await
        .map_err(|err| format!("Erro interno na autenticação: {err}"))?
}

#[tauri::command]
async fn acp_new_session(state: State<'_, DesktopState>) -> Result<AcpConnectResult, String> {
    let manager = state.acp.clone();
    tauri::async_runtime::spawn_blocking(move || manager.new_session())
        .await
        .map_err(|err| format!("Erro interno ao criar sessão: {err}"))?
}

#[tauri::command]
fn acp_prompt(
    app: tauri::AppHandle,
    state: State<'_, DesktopState>,
    text: String,
) -> Result<(), String> {
    state.acp.prompt(app, text)
}

#[tauri::command]
fn acp_cancel(state: State<'_, DesktopState>) -> Result<(), String> {
    state.acp.cancel()
}

#[tauri::command]
fn acp_respond_permission(
    state: State<'_, DesktopState>,
    request_id: Value,
    option_id: Option<String>,
) -> Result<(), String> {
    state.acp.respond_permission(request_id, option_id)
}

#[tauri::command]
fn acp_disconnect(state: State<'_, DesktopState>) {
    state.acp.disconnect();
}

pub fn run() {
    let server_url = resolve_server_url();
    let acp_manager = AcpManager::default();
    let exit_acp = acp_manager.clone();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            app.manage(DesktopState {
                server_url: server_url.clone(),
                acp: acp_manager.clone(),
            });

            let parsed = Url::parse(&server_url)?;
            let reachable = server_reachable(&server_url);
            let url = if reachable {
                WebviewUrl::External(parsed.clone())
            } else {
                WebviewUrl::App("index.html".into())
            };

            let opener_handle = app.handle().clone();
            let app_origin = parsed.clone();

            let mut builder = WebviewWindowBuilder::new(app, "main", url)
                .title("Zora")
                .inner_size(1440.0, 900.0)
                .min_inner_size(900.0, 600.0)
                .center()
                .resizable(true)
                .visible(true)
                .focused(true)
                .on_new_window(move |target_url, _features| {
                    if is_same_origin(&target_url, &app_origin) {
                        return NewWindowResponse::Allow;
                    }
                    if let Ok(valid) = validate_external_url(target_url.as_str()) {
                        let _ = opener_handle
                            .opener()
                            .open_url(valid.as_str(), None::<&str>);
                    }
                    NewWindowResponse::Deny
                });

            if !reachable {
                // Expose the server URL to the offline fallback page.
                builder = builder.initialization_script(format!(
                    "window.__ZORA_SERVER_URL__ = {};",
                    serde_json::json!(server_url)
                ));
            }
            let window = builder.build()?;
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
            if !reachable {
                spawn_reconnect_watcher(window, server_url.clone());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            desktop_info,
            open_external_url,
            acp_status,
            acp_connect,
            acp_authenticate,
            acp_new_session,
            acp_prompt,
            acp_cancel,
            acp_respond_permission,
            acp_disconnect
        ])
        .build(tauri::generate_context!())
        .expect("Falha ao iniciar o Zora Desktop.");

    app.run(move |_handle, event| {
        if let RunEvent::Exit = event {
            exit_acp.disconnect();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_production_origin() {
        for raw in [
            "https://zora.lume.software",
            "https://zora.lume.software/",
            "https://zora.lume.software:443",
            "  https://zora.lume.software/  ",
        ] {
            assert_eq!(
                normalize_server_url(raw).as_deref(),
                Ok("https://zora.lume.software"),
                "expected accept: {raw}"
            );
        }
    }

    #[test]
    fn accepts_local_dev_origin() {
        assert_eq!(
            normalize_server_url("http://localhost:3000").as_deref(),
            Ok("http://localhost:3000")
        );
        assert_eq!(
            normalize_server_url("http://127.0.0.1:3000/").as_deref(),
            Ok("http://127.0.0.1:3000")
        );
    }

    #[test]
    fn rejects_everything_else() {
        for raw in [
            "",
            "not a url",
            "http://zora.lume.software",
            "https://evil.example",
            "https://zora.lume.software.evil.example",
            "https://zora.lume.software:8443",
            "http://localhost:3001",
            "http://localhost",
            "https://zora.lume.software/app",
            "https://zora.lume.software/?x=1",
            "https://zora.lume.software/#frag",
            "https://user:pass@zora.lume.software",
            "file:///etc/passwd",
        ] {
            assert!(
                normalize_server_url(raw).is_err(),
                "expected reject: {raw}"
            );
        }
    }

    #[test]
    fn validates_external_urls() {
        assert!(validate_external_url("https://www.instagram.com/oauth/authorize?x=1").is_ok());
        assert!(validate_external_url("http://localhost:8080/callback").is_ok());
        for bad in [
            "",
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "data:text/html,hi",
            "cmd://test",
            "https://",
        ] {
            assert!(
                validate_external_url(bad).is_err(),
                "expected reject external url: {bad}"
            );
        }
    }

    #[test]
    fn detects_same_origin() {
        let prod = Url::parse("https://zora.lume.software").unwrap();
        assert!(is_same_origin(
            &Url::parse("https://zora.lume.software/api/assets/123").unwrap(),
            &prod
        ));
        assert!(is_same_origin(
            &Url::parse("https://zora.lume.software:443/calendar").unwrap(),
            &prod
        ));
        assert!(!is_same_origin(
            &Url::parse("https://instagram.com/p/123").unwrap(),
            &prod
        ));
        assert!(!is_same_origin(
            &Url::parse("http://zora.lume.software/api/assets/123").unwrap(),
            &prod
        ));
    }
}
