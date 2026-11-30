//! HTTP gateway: health, plan execution and execution-event SSE stream.

use crate::executor::execute_plan;
use crate::{ExecutionEvent, ExecutionRequest, RuntimePlan};
use axum::body::to_bytes;
use axum::extract::Request;
use axum::extract::State;
use axum::http::{HeaderName, HeaderValue, StatusCode};
use axum::response::sse::Event;
use axum::response::{IntoResponse, Response, Sse};
use axum::routing::{any, get, post};
use axum::{Json, Router};
use futures_util::stream;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::convert::Infallible;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::broadcast;

const MAX_BODY_BYTES: usize = 1024 * 1024;
const EVENT_BUFFER: usize = 256;

/// Shared, immutable-at-request-time runtime state.
#[derive(Clone)]
pub struct AppState {
    pub plans: Arc<Mutex<HashMap<String, RuntimePlan>>>,
    pub events: Arc<Mutex<Vec<ExecutionEvent>>>,
    pub event_tx: broadcast::Sender<ExecutionEvent>,
}

impl Default for AppState {
    fn default() -> Self {
        let (event_tx, _) = broadcast::channel(EVENT_BUFFER);
        Self {
            plans: Arc::new(Mutex::new(HashMap::new())),
            events: Arc::new(Mutex::new(Vec::new())),
            event_tx,
        }
    }
}

impl AppState {
    pub fn new() -> Self {
        Self::default()
    }
}

/// Inserts (or replaces) a plan under its `METHOD /path` key.
pub fn insert_plan(state: &AppState, plan: RuntimePlan) {
    let key = plan_key(&plan.method, &plan.path);
    let mut plans = state
        .plans
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    plans.insert(key, plan);
}

/// Loads a single plan from a JSON file.
pub fn load_plan_from_file(path: impl AsRef<Path>) -> Result<RuntimePlan, String> {
    let path = path.as_ref();
    let text = std::fs::read_to_string(path)
        .map_err(|error| format!("cannot read {}: {}", path.display(), error))?;
    serde_json::from_str::<RuntimePlan>(&text)
        .map_err(|error| format!("invalid plan in {}: {}", path.display(), error))
}

/// Loads every `*.json` plan from a directory in deterministic filename order.
pub fn load_plans_from_directory(dir: impl AsRef<Path>) -> Result<Vec<RuntimePlan>, String> {
    let dir = dir.as_ref();
    let entries = std::fs::read_dir(dir)
        .map_err(|error| format!("cannot read directory {}: {}", dir.display(), error))?;
    let mut files: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("json"))
        .collect();
    files.sort();
    let mut plans = Vec::new();
    for file in files {
        match load_plan_from_file(&file) {
            Ok(plan) => plans.push(plan),
            Err(error) => eprintln!("skipping {}: {}", file.display(), error),
        }
    }
    Ok(plans)
}

/// Loads plans from `<base>/runtime/plans`, following string ids to
/// `<base>/runtime/plans/<id>`. Plans returned inline are accepted as-is.
pub async fn load_plans_from_control_plane(base_url: &str) -> Result<Vec<RuntimePlan>, String> {
    let base = base_url.trim_end_matches('/');
    if base.is_empty() {
        return Ok(Vec::new());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|error| format!("cannot build HTTP client: {}", error))?;
    let listing_url = format!("{}/runtime/plans", base);
    let response = client
        .get(&listing_url)
        .send()
        .await
        .map_err(|error| format!("cannot load {}: {}", listing_url, error))?;
    if !response.status().is_success() {
        return Err(format!("{} returned {}", listing_url, response.status()));
    }
    let listing: Value = response
        .json()
        .await
        .map_err(|error| format!("invalid plan listing from {}: {}", listing_url, error))?;
    let entries: Vec<Value> = match listing {
        Value::Array(items) => items,
        Value::Object(map) => map
            .get("plans")
            .or_else(|| map.get("ids"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        _ => Vec::new(),
    };

    let mut plans = Vec::new();
    for entry in entries {
        let inline = match &entry {
            Value::Object(_) if entry.get("steps").is_some() => Some(entry.clone()),
            _ => None,
        };
        let value = match inline {
            Some(value) => value,
            None => {
                let id = match &entry {
                    Value::String(id) => Some(id.clone()),
                    Value::Object(map) => map.get("id").and_then(Value::as_str).map(str::to_string),
                    _ => None,
                };
                let Some(id) = id else { continue };
                let url = format!("{}/runtime/plans/{}", base, id);
                match client.get(&url).send().await {
                    Ok(response) if response.status().is_success() => response
                        .json::<Value>()
                        .await
                        .map_err(|error| format!("invalid plan from {}: {}", url, error))?,
                    Ok(response) => {
                        eprintln!("skipping {}: HTTP {}", url, response.status());
                        continue;
                    }
                    Err(error) => {
                        eprintln!("skipping {}: {}", url, error);
                        continue;
                    }
                }
            }
        };
        match serde_json::from_value::<RuntimePlan>(value) {
            Ok(plan) => plans.push(plan),
            Err(error) => eprintln!("skipping invalid plan: {}", error),
        }
    }
    Ok(plans)
}

/// Canonical lookup key shared by the loader and the request handler.
pub fn plan_key(method: &str, path: &str) -> String {
    format!("{} {}", method.to_uppercase(), normalize_path(Some(path)))
}

fn normalize_path(value: Option<&str>) -> String {
    let raw = value.filter(|text| !text.is_empty()).unwrap_or("/");
    let mut path = if raw.starts_with('/') {
        raw.to_string()
    } else {
        format!("/{}", raw)
    };
    while path.len() > 1 && path.ends_with('/') {
        path.pop();
    }
    path
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut cursor = 0usize;
    while cursor < bytes.len() {
        if bytes[cursor] == b'%' && cursor + 2 < bytes.len() {
            if let (Some(high), Some(low)) =
                (hex_value(bytes[cursor + 1]), hex_value(bytes[cursor + 2]))
            {
                out.push(high * 16 + low);
                cursor += 3;
                continue;
            }
        }
        out.push(if bytes[cursor] == b'+' {
            b' '
        } else {
            bytes[cursor]
        });
        cursor += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn parse_query(query: &str) -> HashMap<String, String> {
    let mut params = HashMap::new();
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        params.insert(percent_decode(key), percent_decode(value));
    }
    params
}

fn json_response(status: u16, body: Value) -> Response {
    let status = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    (status, Json(body)).into_response()
}

fn publish_events(state: &AppState, events: &[ExecutionEvent]) {
    {
        let mut history = state
            .events
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        for event in events {
            history.push(event.clone());
        }
    }
    for event in events {
        let _ = state.event_tx.send(event.clone());
    }
}

async fn health(State(state): State<AppState>) -> impl IntoResponse {
    let count = state
        .plans
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .len();
    Json(json!({ "ok": true, "plans": count }))
}

async fn run_endpoint(State(state): State<AppState>, request: Request) -> Response {
    let method = request.method().to_string();
    let raw_path = request.uri().path().to_string();
    let suffix = raw_path.strip_prefix("/r").unwrap_or(&raw_path);
    let path = normalize_path(Some(suffix));
    let params = parse_query(request.uri().query().unwrap_or(""));
    let (parts, body) = request.into_parts();
    let headers: HashMap<String, String> = parts
        .headers
        .iter()
        .map(|(name, value)| {
            (
                name.as_str().to_lowercase(),
                value.to_str().unwrap_or_default().to_string(),
            )
        })
        .collect();
    let bytes = match to_bytes(body, MAX_BODY_BYTES).await {
        Ok(bytes) => bytes,
        Err(_) => {
            return json_response(
                400,
                json!({ "error": { "code": "BAD_REQUEST", "message": "Request body too large" } }),
            )
        }
    };
    let request_body = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice::<Value>(&bytes)
            .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).to_string()))
    };

    let key = plan_key(&method, &path);
    let plan = {
        let plans = state
            .plans
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        plans.get(&key).cloned()
    };
    let Some(plan) = plan else {
        return json_response(
            404,
            json!({
                "error": {
                    "code": "NOT_FOUND",
                    "message": format!("No endpoint matches {} {}", method, path),
                }
            }),
        );
    };

    let execution_request = ExecutionRequest {
        method: Some(method),
        path: Some(path),
        headers,
        body: request_body,
        params,
    };
    let result = execute_plan(&plan, &execution_request).await;
    publish_events(&state, &result.events);

    let mut response = json_response(result.status, result.body);
    let response_headers = result.headers;
    for (name, value) in response_headers {
        if name.eq_ignore_ascii_case("content-length")
            || name.eq_ignore_ascii_case("transfer-encoding")
        {
            continue;
        }
        if let (Ok(name), Ok(value)) = (
            HeaderName::from_bytes(name.as_bytes()),
            HeaderValue::from_str(&value),
        ) {
            response.headers_mut().insert(name, value);
        }
    }
    response
}

fn to_sse_event(event: ExecutionEvent) -> Event {
    let name = event.event_type.clone();
    let data = serde_json::to_string(&event).unwrap_or_else(|_| "{}".to_string());
    Event::default().event(name).data(data)
}

async fn events(State(state): State<AppState>) -> impl IntoResponse {
    let rx = state.event_tx.subscribe();
    // `unfold` yields an SSE stream backed by the broadcast channel.
    let stream = stream::unfold(rx, |mut rx| async move {
        match rx.recv().await {
            Ok(event) => Some((Ok::<Event, Infallible>(to_sse_event(event)), rx)),
            Err(broadcast::error::RecvError::Lagged(skipped)) => {
                let warning = Event::default()
                    .event("warning")
                    .data(format!(r#"{{ "skipped": {} }}"#, skipped));
                Some((Ok::<Event, Infallible>(warning), rx))
            }
            Err(broadcast::error::RecvError::Closed) => None,
        }
    });
    Sse::new(stream)
}

/// Executes an inline plan, mirroring the Elixir runtime's `/execute` contract.
/// This keeps delegations working immediately after a new publication, before
/// the runtime has reloaded the control-plane plan catalogue.
async fn execute_inline(State(state): State<AppState>, Json(payload): Json<Value>) -> Response {
    let plan_value = payload.get("plan").cloned().unwrap_or(Value::Null);
    let plan: RuntimePlan = match serde_json::from_value(plan_value) {
        Ok(plan) => plan,
        Err(error) => {
            return json_response(
                400,
                json!({ "error": { "code": "BAD_REQUEST", "message": format!("invalid plan: {}", error) } }),
            )
        }
    };
    let request_value = payload.get("request").cloned().unwrap_or(Value::Null);
    let request: ExecutionRequest = serde_json::from_value(request_value).unwrap_or_default();
    let result = execute_plan(&plan, &request).await;
    publish_events(&state, &result.events);
    let status = result.status;
    match serde_json::to_value(result) {
        Ok(body) => json_response(status, body),
        Err(error) => json_response(
            500,
            json!({ "error": { "code": "INTERNAL_ERROR", "message": error.to_string() } }),
        ),
    }
}

/// Assembles the runtime router. Tests use this directly with `oneshot`.
pub fn build_router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/execute", post(execute_inline))
        .route("/r/{*path}", any(run_endpoint))
        .route("/events", get(events))
        .with_state(state)
}
