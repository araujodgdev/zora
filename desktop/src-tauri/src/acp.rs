//! Agent Client Protocol (ACP) v1 stdio client for `agy acp`.
//!
//! Spawns the unmodified official `agy acp` subprocess, exchanges newline-delimited
//! JSON-RPC 2.0 messages over stdin/stdout, streams `session/update` notifications
//! and `session/request_permission` prompts to the webview via Tauri events, and
//! keeps user credentials strictly inside the official Antigravity runtime.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::Emitter;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Tauri event name emitted for all live ACP notifications, permission prompts,
/// turn completions, and subprocess lifecycle events.
pub const ACP_EVENT_NAME: &str = "zora-desktop:acp-event";

/// Standard ACP JSON-RPC error code when the user has not signed in yet.
const ACP_AUTH_REQUIRED_CODE: i64 = -32000;

const RPC_TIMEOUT_DEFAULT: Duration = Duration::from_secs(30);
const RPC_TIMEOUT_AUTH: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpAuthMethod {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpAgentInfo {
    pub name: String,
    #[serde(default)]
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpStatus {
    pub installed: bool,
    pub binary_path: Option<String>,
    pub running: bool,
    pub session_id: Option<String>,
    pub agent_info: Option<AcpAgentInfo>,
    pub auth_methods: Vec<AcpAuthMethod>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpConnectResult {
    /// `"not_installed"` | `"auth_required"` | `"ready"`
    pub status: String,
    pub binary_path: Option<String>,
    pub session_id: Option<String>,
    pub agent_info: Option<AcpAgentInfo>,
    pub auth_methods: Vec<AcpAuthMethod>,
    pub config_options: Vec<Value>,
}

#[derive(Debug, Clone)]
struct RpcError {
    code: i64,
    message: String,
}

type PendingMap = Arc<Mutex<HashMap<u64, mpsc::Sender<Result<Value, RpcError>>>>>;

struct AcpProcess {
    child: Child,
    stdin: Arc<Mutex<ChildStdin>>,
    pending: PendingMap,
    next_id: AtomicU64,
    agent_info: Option<AcpAgentInfo>,
    auth_methods: Vec<AcpAuthMethod>,
    session_id: Option<String>,
    config_options: Vec<Value>,
}

/// Shared manager stored in Tauri app state.
#[derive(Default, Clone)]
pub struct AcpManager {
    inner: Arc<Mutex<Option<AcpProcess>>>,
}

impl AcpManager {
    pub fn status(&self) -> AcpStatus {
        let binary = find_agy_binary();
        let guard = self.inner.lock().unwrap();
        if let Some(proc) = guard.as_ref() {
            AcpStatus {
                installed: true,
                binary_path: binary.map(|p| p.to_string_lossy().into_owned()),
                running: true,
                session_id: proc.session_id.clone(),
                agent_info: proc.agent_info.clone(),
                auth_methods: proc.auth_methods.clone(),
            }
        } else {
            AcpStatus {
                installed: binary.is_some(),
                binary_path: binary.map(|p| p.to_string_lossy().into_owned()),
                running: false,
                session_id: None,
                agent_info: None,
                auth_methods: Vec::new(),
            }
        }
    }

    /// Starts `agy acp` (if not already running), runs `initialize`, and tries
    /// `session/new`. Returns `auth_required` instead of an error when the user
    /// needs to sign in with Google.
    pub fn connect(&self, app: &tauri::AppHandle) -> Result<AcpConnectResult, String> {
        let Some(binary) = find_agy_binary() else {
            return Ok(AcpConnectResult {
                status: "not_installed".to_string(),
                binary_path: None,
                session_id: None,
                agent_info: None,
                auth_methods: Vec::new(),
                config_options: Vec::new(),
            });
        };
        let binary_str = binary.to_string_lossy().into_owned();

        // Reuse an already-ready session if the subprocess is still alive.
        {
            let mut guard = self.inner.lock().unwrap();
            if let Some(proc) = guard.as_mut() {
                let alive = proc.child.try_wait().ok().flatten().is_none();
                if !alive {
                    *guard = None;
                } else if let Some(session_id) = proc.session_id.clone() {
                    return Ok(AcpConnectResult {
                        status: "ready".to_string(),
                        binary_path: Some(binary_str),
                        session_id: Some(session_id),
                        agent_info: proc.agent_info.clone(),
                        auth_methods: proc.auth_methods.clone(),
                        config_options: proc.config_options.clone(),
                    });
                }
            }
        }

        // Spawn and initialize if no live process exists.
        if self.inner.lock().unwrap().is_none() {
            self.spawn_and_initialize(app, &binary)?;
        }

        // Attempt to open a session; -32000 means the user needs to sign in.
        self.try_open_session(Some(binary_str))
    }

    /// Runs ACP `authenticate` (e.g. `oauth-personal`, which opens the browser
    /// Google sign-in flow) and then creates a new session.
    pub fn authenticate(
        &self,
        app: &tauri::AppHandle,
        method_id: &str,
    ) -> Result<AcpConnectResult, String> {
        let Some(binary) = find_agy_binary() else {
            return Err("Antigravity CLI (agy) não encontrado neste computador.".to_string());
        };
        let binary_str = binary.to_string_lossy().into_owned();

        if self.inner.lock().unwrap().is_none() {
            self.spawn_and_initialize(app, &binary)?;
        }

        let (stdin, pending, id) = self.prepare_request()?;
        send_rpc_request(
            &stdin,
            &pending,
            id,
            "authenticate",
            json!({ "methodId": method_id }),
            RPC_TIMEOUT_AUTH,
        )
        .map_err(|err| format!("Falha na autenticação ({}): {}", err.code, err.message))?;

        self.try_open_session(Some(binary_str))
    }

    /// Starts a fresh ACP session on the running `agy acp` server.
    pub fn new_session(&self) -> Result<AcpConnectResult, String> {
        let binary_str = find_agy_binary().map(|p| p.to_string_lossy().into_owned());
        self.try_open_session(binary_str)
    }

    /// Sends a prompt for the current session in a background thread so Tauri's
    /// command thread never blocks; streams updates and finishes with a
    /// `turn_complete` or `turn_error` event.
    pub fn prompt(&self, app: tauri::AppHandle, text: String) -> Result<(), String> {
        let (stdin, pending, id, session_id) = {
            let guard = self.inner.lock().unwrap();
            let proc = guard
                .as_ref()
                .ok_or_else(|| "Sessão do Antigravity não conectada.".to_string())?;
            let session_id = proc
                .session_id
                .clone()
                .ok_or_else(|| "Autenticação necessária antes de enviar mensagens.".to_string())?;
            let id = proc.next_id.fetch_add(1, Ordering::SeqCst);
            (proc.stdin.clone(), proc.pending.clone(), id, session_id)
        };

        let (tx, rx) = mpsc::channel();
        pending.lock().unwrap().insert(id, tx);

        let payload = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "session/prompt",
            "params": {
                "sessionId": session_id,
                "prompt": [
                    { "type": "text", "text": text }
                ]
            }
        });

        if let Err(err) = write_json_line(&stdin, &payload) {
            pending.lock().unwrap().remove(&id);
            return Err(err);
        }

        std::thread::spawn(move || match rx.recv() {
            Ok(Ok(result)) => {
                let stop_reason = result
                    .get("stopReason")
                    .and_then(Value::as_str)
                    .unwrap_or("end_turn")
                    .to_string();
                let _ = app.emit(
                    ACP_EVENT_NAME,
                    json!({
                        "type": "turn_complete",
                        "stopReason": stop_reason,
                    }),
                );
            }
            Ok(Err(err)) => {
                let _ = app.emit(
                    ACP_EVENT_NAME,
                    json!({
                        "type": "turn_error",
                        "code": err.code,
                        "message": err.message,
                    }),
                );
            }
            Err(_) => {
                let _ = app.emit(
                    ACP_EVENT_NAME,
                    json!({
                        "type": "turn_error",
                        "code": -32001,
                        "message": "O servidor Antigravity ACP encerrou antes de concluir a resposta.",
                    }),
                );
            }
        });

        Ok(())
    }

    /// Cancels the in-flight turn for the current session.
    pub fn cancel(&self) -> Result<(), String> {
        let (stdin, session_id) = {
            let guard = self.inner.lock().unwrap();
            let proc = guard
                .as_ref()
                .ok_or_else(|| "Sessão do Antigravity não conectada.".to_string())?;
            let session_id = proc
                .session_id
                .clone()
                .ok_or_else(|| "Nenhuma sessão ativa para cancelar.".to_string())?;
            (proc.stdin.clone(), session_id)
        };

        let payload = json!({
            "jsonrpc": "2.0",
            "method": "session/cancel",
            "params": {
                "sessionId": session_id
            }
        });
        write_json_line(&stdin, &payload)
    }

    /// Answers an incoming `session/request_permission` request from the agent.
    pub fn respond_permission(
        &self,
        request_id: Value,
        option_id: Option<String>,
    ) -> Result<(), String> {
        let stdin = {
            let guard = self.inner.lock().unwrap();
            let proc = guard
                .as_ref()
                .ok_or_else(|| "Sessão do Antigravity não conectada.".to_string())?;
            proc.stdin.clone()
        };

        let outcome = match option_id {
            Some(id) => json!({ "outcome": "selected", "optionId": id }),
            None => json!({ "outcome": "cancelled" }),
        };

        let payload = json!({
            "jsonrpc": "2.0",
            "id": request_id,
            "result": {
                "outcome": outcome
            }
        });
        write_json_line(&stdin, &payload)
    }

    /// Terminates the `agy acp` subprocess cleanly.
    pub fn disconnect(&self) {
        let taken = self.inner.lock().unwrap().take();
        if let Some(mut proc) = taken {
            let _ = proc.child.kill();
            let _ = proc.child.wait();
            proc.pending.lock().unwrap().clear();
        }
    }

    fn spawn_and_initialize(&self, app: &tauri::AppHandle, binary: &Path) -> Result<(), String> {
        let mut cmd = Command::new(binary);
        cmd.arg("acp")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd
            .spawn()
            .map_err(|err| format!("Não foi possível iniciar o `agy acp`: {err}"))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Não foi possível abrir stdin do `agy acp`.".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Não foi possível abrir stdout do `agy acp`.".to_string())?;

        let stdin = Arc::new(Mutex::new(stdin));
        let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));

        let reader_pending = pending.clone();
        let reader_manager = self.clone();
        let reader_app = app.clone();

        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                let Ok(line) = line else {
                    break;
                };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                dispatch_incoming_message(&reader_app, &reader_pending, msg);
            }

            // Subprocess closed stdout: fail any pending requests and notify UI.
            reader_pending.lock().unwrap().clear();
            let exit_code = {
                let mut guard = reader_manager.inner.lock().unwrap();
                guard
                    .take()
                    .and_then(|mut proc| proc.child.wait().ok())
                    .and_then(|status| status.code())
            };
            let _ = reader_app.emit(
                ACP_EVENT_NAME,
                json!({
                    "type": "exited",
                    "exitCode": exit_code,
                }),
            );
        });

        let proc = AcpProcess {
            child,
            stdin: stdin.clone(),
            pending: pending.clone(),
            next_id: AtomicU64::new(1),
            agent_info: None,
            auth_methods: Vec::new(),
            session_id: None,
            config_options: Vec::new(),
        };

        {
            let mut guard = self.inner.lock().unwrap();
            *guard = Some(proc);
        }

        // Send ACP `initialize`.
        let (stdin, pending, id) = self.prepare_request()?;
        let init_result = send_rpc_request(
            &stdin,
            &pending,
            id,
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": {},
                "clientInfo": {
                    "name": "zora-desktop",
                    "version": env!("CARGO_PKG_VERSION"),
                }
            }),
            RPC_TIMEOUT_DEFAULT,
        );

        let result = match init_result {
            Ok(val) => val,
            Err(err) => {
                self.disconnect();
                return Err(format!(
                    "Falha ao inicializar `agy acp` ({}): {}",
                    err.code, err.message
                ));
            }
        };

        let agent_info = parse_agent_info(&result);
        let auth_methods = parse_auth_methods(&result);

        if let Some(proc) = self.inner.lock().unwrap().as_mut() {
            proc.agent_info = agent_info;
            proc.auth_methods = auth_methods;
        }

        Ok(())
    }

    fn try_open_session(&self, binary_path: Option<String>) -> Result<AcpConnectResult, String> {
        let cwd = default_session_cwd();
        let (stdin, pending, id) = self.prepare_request()?;
        let response = send_rpc_request(
            &stdin,
            &pending,
            id,
            "session/new",
            json!({
                "cwd": cwd,
                "mcpServers": []
            }),
            RPC_TIMEOUT_DEFAULT,
        );

        let mut guard = self.inner.lock().unwrap();
        let proc = guard
            .as_mut()
            .ok_or_else(|| "O processo `agy acp` foi encerrado inesperadamente.".to_string())?;

        match response {
            Ok(result) => {
                let session_id = result
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
                    .ok_or_else(|| "Resposta `session/new` sem `sessionId`.".to_string())?;
                let config_options = result
                    .get("configOptions")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();

                proc.session_id = Some(session_id.clone());
                proc.config_options = config_options.clone();

                Ok(AcpConnectResult {
                    status: "ready".to_string(),
                    binary_path,
                    session_id: Some(session_id),
                    agent_info: proc.agent_info.clone(),
                    auth_methods: proc.auth_methods.clone(),
                    config_options,
                })
            }
            Err(err) if err.code == ACP_AUTH_REQUIRED_CODE => {
                proc.session_id = None;
                Ok(AcpConnectResult {
                    status: "auth_required".to_string(),
                    binary_path,
                    session_id: None,
                    agent_info: proc.agent_info.clone(),
                    auth_methods: proc.auth_methods.clone(),
                    config_options: Vec::new(),
                })
            }
            Err(err) => Err(format!(
                "Não foi possível iniciar sessão ACP ({}): {}",
                err.code, err.message
            )),
        }
    }

    fn prepare_request(&self) -> Result<(Arc<Mutex<ChildStdin>>, PendingMap, u64), String> {
        let guard = self.inner.lock().unwrap();
        let proc = guard
            .as_ref()
            .ok_or_else(|| "Sessão do Antigravity não conectada.".to_string())?;
        let id = proc.next_id.fetch_add(1, Ordering::SeqCst);
        Ok((proc.stdin.clone(), proc.pending.clone(), id))
    }
}

fn dispatch_incoming_message(app: &tauri::AppHandle, pending: &PendingMap, msg: Value) {
    let has_method = msg.get("method").and_then(Value::as_str).is_some();
    let has_id = msg.get("id").is_some() && !msg["id"].is_null();

    // Response to a client-initiated JSON-RPC request.
    if !has_method && has_id {
        if let Some(id) = msg.get("id").and_then(Value::as_u64) {
            if let Some(tx) = pending.lock().unwrap().remove(&id) {
                if let Some(error) = msg.get("error") {
                    let code = error.get("code").and_then(Value::as_i64).unwrap_or(-1);
                    let message = error
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("Erro desconhecido no servidor ACP")
                        .to_string();
                    let _ = tx.send(Err(RpcError { code, message }));
                } else {
                    let result = msg.get("result").cloned().unwrap_or(Value::Null);
                    let _ = tx.send(Ok(result));
                }
            }
        }
        return;
    }

    let Some(method) = msg.get("method").and_then(Value::as_str) else {
        return;
    };
    let params = msg.get("params").cloned().unwrap_or(Value::Null);

    // Agent -> Client request expecting a response (e.g., permission prompt).
    if has_id {
        let request_id = msg.get("id").cloned().unwrap_or(Value::Null);
        if method == "session/request_permission" {
            let _ = app.emit(
                ACP_EVENT_NAME,
                json!({
                    "type": "permission_request",
                    "requestId": request_id,
                    "params": params,
                }),
            );
        } else {
            let _ = app.emit(
                ACP_EVENT_NAME,
                json!({
                    "type": "agent_request",
                    "requestId": request_id,
                    "method": method,
                    "params": params,
                }),
            );
        }
        return;
    }

    // Notification (no id), e.g., `session/update`.
    if method == "session/update" {
        let _ = app.emit(
            ACP_EVENT_NAME,
            json!({
                "type": "session_update",
                "params": params,
            }),
        );
    }
}

fn send_rpc_request(
    stdin: &Arc<Mutex<ChildStdin>>,
    pending: &PendingMap,
    id: u64,
    method: &str,
    params: Value,
    timeout: Duration,
) -> Result<Value, RpcError> {
    let (tx, rx) = mpsc::channel();
    pending.lock().unwrap().insert(id, tx);

    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    });

    if let Err(message) = write_json_line(stdin, &payload) {
        pending.lock().unwrap().remove(&id);
        return Err(RpcError { code: -32002, message });
    }

    match rx.recv_timeout(timeout) {
        Ok(res) => res,
        Err(_) => {
            pending.lock().unwrap().remove(&id);
            Err(RpcError {
                code: -32003,
                message: format!("Tempo esgotado aguardando resposta de `{method}`."),
            })
        }
    }
}

fn write_json_line(stdin: &Arc<Mutex<ChildStdin>>, payload: &Value) -> Result<(), String> {
    let serialized =
        serde_json::to_string(payload).map_err(|err| format!("Erro ao serializar JSON: {err}"))?;
    let mut writer = stdin.lock().unwrap();
    writeln!(writer, "{serialized}")
        .and_then(|()| writer.flush())
        .map_err(|err| format!("Erro ao enviar comando para o `agy acp`: {err}"))
}

fn parse_agent_info(init_result: &Value) -> Option<AcpAgentInfo> {
    let info = init_result.get("agentInfo")?;
    let name = info.get("name")?.as_str()?.to_string();
    let version = info
        .get("version")
        .and_then(Value::as_str)
        .map(ToString::to_string);
    Some(AcpAgentInfo { name, version })
}

fn parse_auth_methods(init_result: &Value) -> Vec<AcpAuthMethod> {
    init_result
        .get("authMethods")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let id = item.get("id")?.as_str()?.to_string();
                    let name = item.get("name")?.as_str()?.to_string();
                    let description = item
                        .get("description")
                        .and_then(Value::as_str)
                        .map(ToString::to_string);
                    Some(AcpAuthMethod {
                        id,
                        name,
                        description,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn default_session_cwd() -> String {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("."))
        .to_string_lossy()
        .into_owned()
}

/// Locates the official `agy` binary on `PATH` or common user install directories.
pub fn find_agy_binary() -> Option<PathBuf> {
    let names: &[&str] = if cfg!(windows) {
        &["agy.exe", "agy.cmd", "agy"]
    } else {
        &["agy"]
    };

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in names {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    for candidate in fallback_agy_candidates() {
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    None
}

fn fallback_agy_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    #[cfg(windows)]
    {
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
            let base = PathBuf::from(local_app_data);
            out.push(base.join("Programs").join("antigravity").join("agy.exe"));
            out.push(base.join("antigravity").join("agy.exe"));
        }
        if let Some(profile) = std::env::var_os("USERPROFILE") {
            let base = PathBuf::from(profile);
            out.push(base.join(".local").join("bin").join("agy.exe"));
            out.push(base.join(".gemini").join("antigravity-cli").join("bin").join("agy.exe"));
        }
    }
    #[cfg(not(windows))]
    {
        if let Some(home) = std::env::var_os("HOME") {
            let base = PathBuf::from(home);
            out.push(base.join(".local").join("bin").join("agy"));
            out.push(base.join(".gemini").join("antigravity-cli").join("bin").join("agy"));
        }
        out.push(PathBuf::from("/opt/homebrew/bin/agy"));
        out.push(PathBuf::from("/usr/local/bin/agy"));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_initialize_agent_info_and_auth_methods() {
        let sample = json!({
            "protocolVersion": 1,
            "agentInfo": {
                "name": "Antigravity ACP Server",
                "version": "1.5.18"
            },
            "authMethods": [
                {
                    "id": "oauth-personal",
                    "name": "Log in with Google",
                    "description": "Log in with your Google account"
                },
                {
                    "id": "gemini-api-key",
                    "name": "Gemini API key"
                }
            ]
        });

        assert_eq!(
            parse_agent_info(&sample),
            Some(AcpAgentInfo {
                name: "Antigravity ACP Server".to_string(),
                version: Some("1.5.18".to_string()),
            })
        );

        assert_eq!(
            parse_auth_methods(&sample),
            vec![
                AcpAuthMethod {
                    id: "oauth-personal".to_string(),
                    name: "Log in with Google".to_string(),
                    description: Some("Log in with your Google account".to_string()),
                },
                AcpAuthMethod {
                    id: "gemini-api-key".to_string(),
                    name: "Gemini API key".to_string(),
                    description: None,
                }
            ]
        );
    }

    #[test]
    fn handles_missing_initialize_fields_gracefully() {
        let empty = json!({});
        assert_eq!(parse_agent_info(&empty), None);
        assert!(parse_auth_methods(&empty).is_empty());
    }
}
