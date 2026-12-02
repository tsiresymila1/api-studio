//! Deterministic, panic-free workflow interpreter.
//!
//! Semantics follow `packages/api-ir/src/executor.ts`: steps run in array
//! order, `next === null` terminates the chain, every step stores an `output`
//! or an `error` under `steps[nodeId]`, and a stopped chain produces a final
//! HTTP response. No input can make this module panic.

use crate::template::{evaluate_template, render_scalar, resolve_in, TemplateContext};
use crate::{ExecutionEvent, ExecutionRequest, ExecutionResult, RuntimePlan, RuntimeStep};
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::time::Duration;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, Serialize)]
struct ResponseValue {
    status: u16,
    headers: HashMap<String, String>,
    body: Value,
}

struct ExecutionContext {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Value,
    params: HashMap<String, String>,
    steps: HashMap<String, Value>,
    datasets: HashMap<String, Vec<Value>>,
    events: Vec<ExecutionEvent>,
    response: Option<ResponseValue>,
    stopped: bool,
}

fn json_headers() -> HashMap<String, String> {
    let mut headers = HashMap::new();
    headers.insert("content-type".to_string(), "application/json".to_string());
    headers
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

fn create_context(plan: &RuntimePlan, request: &ExecutionRequest) -> ExecutionContext {
    let configured_method = request
        .method
        .as_deref()
        .filter(|text| !text.is_empty())
        .unwrap_or(plan.method.as_str());
    let method = if configured_method.is_empty() {
        "GET".to_string()
    } else {
        configured_method.to_uppercase()
    };
    let path = normalize_path(request.path.as_deref().or(Some(plan.path.as_str())));
    ExecutionContext {
        method,
        path,
        headers: request.headers.clone(),
        body: request.body.clone(),
        params: request.params.clone(),
        steps: HashMap::new(),
        // Cloned so `insert` can never mutate the compiled plan.
        datasets: plan.datasets.clone(),
        events: Vec::new(),
        response: None,
        stopped: false,
    }
}

fn context_for<'a>(ctx: &'a ExecutionContext) -> TemplateContext<'a> {
    crate::template::TemplateContext {
        body: &ctx.body,
        params: &ctx.params,
        headers: &ctx.headers,
        steps: &ctx.steps,
        datasets: &ctx.datasets,
    }
}

fn step_error(code: &str, message: impl Into<String>) -> Value {
    json!({ "code": code, "message": message.into() })
}

fn store_output(ctx: &mut ExecutionContext, id: &str, output: Value) {
    ctx.steps
        .insert(id.to_string(), json!({ "output": output }));
}

fn store_error(ctx: &mut ExecutionContext, id: &str, error: Value) {
    ctx.steps.insert(id.to_string(), json!({ "error": error }));
}

fn stop_with(
    ctx: &mut ExecutionContext,
    status: u16,
    error: Value,
    headers: HashMap<String, String>,
) {
    ctx.response = Some(ResponseValue {
        status,
        headers,
        body: json!({ "error": error }),
    });
    ctx.stopped = true;
}

fn as_string_record(value: &Value) -> HashMap<String, String> {
    match value {
        Value::Object(map) => map
            .iter()
            .map(|(key, item)| (key.clone(), render_scalar(item)))
            .collect(),
        _ => HashMap::new(),
    }
}

fn run_trigger(step: &RuntimeStep, plan: &RuntimePlan, ctx: &mut ExecutionContext) {
    let configured_method = step
        .config
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or(plan.method.as_str());
    let expected_method = if configured_method.is_empty() {
        "GET".to_string()
    } else {
        configured_method.to_uppercase()
    };
    let configured_path = step
        .config
        .get("path")
        .and_then(Value::as_str)
        .unwrap_or(plan.path.as_str());
    let expected_path = normalize_path(Some(configured_path));

    if ctx.path != expected_path {
        let error = step_error(
            "NOT_FOUND",
            format!("No endpoint matches {} {}", ctx.method, ctx.path),
        );
        store_error(ctx, &step.id, error.clone());
        stop_with(ctx, 404, error, json_headers());
        return;
    }
    if ctx.method != expected_method {
        let error = step_error(
            "METHOD_NOT_ALLOWED",
            format!(
                "{} {} is not allowed; expected {}",
                ctx.method, ctx.path, expected_method
            ),
        );
        store_error(ctx, &step.id, error.clone());
        let mut headers = json_headers();
        headers.insert("allow".to_string(), expected_method);
        stop_with(ctx, 405, error, headers);
        return;
    }
    store_output(
        ctx,
        &step.id,
        json!({ "method": ctx.method, "path": ctx.path }),
    );
}

fn matches_type(value: &Value, kind: &str) -> bool {
    match kind.to_lowercase().as_str() {
        "string" => value.is_string(),
        "number" => value.as_f64().is_some(),
        "integer" => value.as_i64().is_some() || value.as_u64().is_some(),
        "boolean" => value.is_boolean(),
        "object" => value.is_object(),
        "array" => value.is_array(),
        // Unknown rule types are ignored rather than fatal.
        _ => true,
    }
}

fn length_of(value: &Value) -> Option<usize> {
    match value {
        Value::String(text) => Some(text.chars().count()),
        Value::Array(items) => Some(items.len()),
        _ => None,
    }
}

fn run_validate(step: &RuntimeStep, ctx: &mut ExecutionContext) {
    let rules = step
        .config
        .get("rules")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut issues: Vec<Value> = Vec::new();

    for rule in rules {
        let field = rule
            .get("field")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let value = resolve_in(&ctx.body, &field);

        if rule.get("required") == Some(&Value::Bool(true))
            && (value.is_null() || value.as_str() == Some(""))
        {
            issues.push(json!({
                "field": field,
                "code": "required",
                "message": format!("{} is required", if field.is_empty() { "body" } else { field.as_str() }),
            }));
            continue;
        }
        if value.is_null() {
            continue;
        }

        if let Some(kind) = rule.get("type").and_then(Value::as_str) {
            if !matches_type(&value, kind) {
                issues.push(json!({
                    "field": field,
                    "code": "type",
                    "message": format!("{} must be a {}", field, kind),
                }));
                continue;
            }
        }
        if let Some(minimum) = rule.get("minLength").and_then(Value::as_u64) {
            if let Some(length) = length_of(&value) {
                if (length as u64) < minimum {
                    issues.push(json!({
                        "field": field,
                        "code": "minLength",
                        "message": format!("{} must have at least {} characters", field, minimum),
                    }));
                }
            }
        }
        if let Some(pattern) = rule.get("pattern").and_then(Value::as_str) {
            match Regex::new(pattern) {
                Ok(regex) => {
                    let text = value
                        .as_str()
                        .map(str::to_string)
                        .unwrap_or_else(|| render_scalar(&value));
                    if !regex.is_match(&text) {
                        issues.push(json!({
                            "field": field,
                            "code": "pattern",
                            "message": format!("{} does not match {}", field, pattern),
                        }));
                    }
                }
                Err(_) => issues.push(json!({
                    "field": field,
                    "code": "invalidPattern",
                    "message": format!("{} has an invalid pattern rule", field),
                })),
            }
        }
    }

    if !issues.is_empty() {
        let error = json!({
            "code": "VALIDATION_FAILED",
            "message": "Request validation failed",
            "issues": issues,
        });
        store_error(ctx, &step.id, error.clone());
        stop_with(ctx, 422, error, json_headers());
        return;
    }
    store_output(ctx, &step.id, ctx.body.clone());
}

fn run_transform(step: &RuntimeStep, ctx: &mut ExecutionContext) {
    let mapping = step
        .config
        .get("mapping")
        .filter(|value| value.is_object())
        .cloned()
        .unwrap_or(Value::Object(Map::new()));
    let output = {
        let tctx = context_for(ctx);
        evaluate_template(&mapping, &tctx)
    };
    store_output(ctx, &step.id, output);
}

fn row_matches(row: &Value, filter: &Value) -> bool {
    match filter {
        Value::Object(expected) => expected
            .iter()
            .all(|(key, value)| resolve_in(row, key) == *value),
        _ => true,
    }
}

fn run_database_query(step: &RuntimeStep, ctx: &mut ExecutionContext) {
    let table = step
        .config
        .get("table")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let raw_operation = step
        .config
        .get("operation")
        .and_then(Value::as_str)
        .unwrap_or("find");
    let operation = raw_operation.to_lowercase();

    let data = step
        .config
        .get("data")
        .cloned()
        .unwrap_or(Value::Object(Map::new()));
    let filter = step
        .config
        .get("filter")
        .cloned()
        .unwrap_or(Value::Object(Map::new()));
    let (evaluated_data, evaluated_filter) = {
        let tctx = context_for(ctx);
        (
            evaluate_template(&data, &tctx),
            evaluate_template(&filter, &tctx),
        )
    };

    if operation == "insert" {
        {
            let rows = ctx.datasets.entry(table).or_default();
            rows.push(evaluated_data.clone());
        }
        store_output(ctx, &step.id, evaluated_data);
        return;
    }
    if operation != "find" && operation != "findone" {
        let error = step_error(
            "UNSUPPORTED_OPERATION",
            format!("Unsupported database operation: {}", raw_operation),
        );
        store_error(ctx, &step.id, error.clone());
        stop_with(ctx, 500, error, json_headers());
        return;
    }

    let output = {
        let rows = ctx.datasets.entry(table).or_default();
        let matches: Vec<Value> = rows
            .iter()
            .filter(|row| row_matches(row, &evaluated_filter))
            .cloned()
            .collect();
        if operation == "findone" {
            matches.first().cloned().unwrap_or(Value::Null)
        } else {
            Value::Array(matches)
        }
    };
    store_output(ctx, &step.id, output);
}

fn request_headers(headers: &HashMap<String, String>) -> reqwest::header::HeaderMap {
    use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
    let mut result = HeaderMap::new();
    for (key, value) in headers {
        if let (Ok(name), Ok(header_value)) = (
            HeaderName::from_bytes(key.as_bytes()),
            HeaderValue::from_str(value),
        ) {
            result.insert(name, header_value);
        }
    }
    result
}

fn parse_body(bytes: &bytes::Bytes) -> Value {
    if bytes.is_empty() {
        return Value::String(String::new());
    }
    match serde_json::from_slice::<Value>(bytes) {
        Ok(value) => value,
        Err(_) => {
            let text = String::from_utf8_lossy(bytes).to_string();
            if text.starts_with('{') || text.starts_with('[') {
                serde_json::from_str(&text).unwrap_or(Value::String(text))
            } else {
                Value::String(text)
            }
        }
    }
}

async fn run_code(step: &RuntimeStep, ctx: &mut ExecutionContext) {
    let source = step
        .config
        .get("source")
        .and_then(|value| value.as_str())
        .unwrap_or("");
    let timeout_ms = step
        .config
        .get("timeoutMs")
        .and_then(|value| value.as_u64())
        .unwrap_or(50)
        .clamp(1, 100);
    let base = std::env::var("CONTROL_PLANE_URL").unwrap_or_else(|_| "http://localhost:8787".to_string());
    let token = std::env::var("INTERNAL_API_TOKEN").unwrap_or_default();
    let payload = json!({
        "source": source,
        "timeoutMs": timeout_ms,
        "input": {
            "body": ctx.body,
            "params": ctx.params,
            "headers": ctx.headers,
            "steps": ctx.steps,
            "datasets": ctx.datasets,
        }
    });
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(timeout_ms + 2000))
        .build()
    {
        Ok(client) => client,
        Err(error) => {
            let failure = step_error("CODE_UNAVAILABLE", error.to_string());
            store_error(ctx, &step.id, failure.clone());
            stop_with(ctx, 500, failure, json_headers());
            return;
        }
    };
    let response = client
        .post(format!("{}/internal/code", base.trim_end_matches('/')))
        .header("x-api-studio-internal", token)
        .json(&payload)
        .send()
        .await;
    match response {
        Ok(response) if response.status().is_success() => match response.json::<Value>().await {
            Ok(value) => store_output(ctx, &step.id, value.get("output").cloned().unwrap_or(Value::Null)),
            Err(error) => {
                let failure = step_error("CODE_ERROR", error.to_string());
                store_error(ctx, &step.id, failure.clone());
                stop_with(ctx, 500, failure, json_headers());
            }
        },
        Ok(response) => {
            let failure = step_error("CODE_ERROR", format!("code service returned {}", response.status()));
            store_error(ctx, &step.id, failure.clone());
            stop_with(ctx, 500, failure, json_headers());
        }
        Err(error) => {
            let failure = step_error("CODE_UNAVAILABLE", error.to_string());
            store_error(ctx, &step.id, failure.clone());
            stop_with(ctx, 500, failure, json_headers());
        }
    }
}

async fn run_http_request(step: &RuntimeStep, ctx: &mut ExecutionContext) {
    let raw_method = step
        .config
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or("GET");
    let method = match reqwest::Method::from_bytes(raw_method.to_uppercase().as_bytes()) {
        Ok(method) => method,
        Err(_) => {
            let error = step_error(
                "HTTP_REQUEST_FAILED",
                format!("Invalid HTTP method: {}", raw_method),
            );
            store_error(ctx, &step.id, error.clone());
            stop_with(ctx, 502, error, json_headers());
            return;
        }
    };

    let url_template = step
        .config
        .get("url")
        .cloned()
        .unwrap_or(Value::String(String::new()));
    let headers_template = step
        .config
        .get("headers")
        .cloned()
        .unwrap_or(Value::Object(Map::new()));
    let body_template = step.config.get("bodyTemplate").cloned();
    let (url, mut headers, evaluated_body) = {
        let tctx = context_for(ctx);
        (
            render_scalar(&evaluate_template(&url_template, &tctx)),
            as_string_record(&evaluate_template(&headers_template, &tctx)),
            body_template.map(|value| evaluate_template(&value, &tctx)),
        )
    };

    let mut body: Option<String> = None;
    if let Some(value) = evaluated_body {
        let has_body = !value.is_null()
            && value.as_str() != Some("")
            && method != reqwest::Method::GET
            && method != reqwest::Method::HEAD;
        if has_body {
            match value {
                Value::String(text) => body = Some(text),
                other => {
                    body = Some(serde_json::to_string(&other).unwrap_or_else(|_| "{}".to_string()));
                    if !headers
                        .keys()
                        .any(|key| key.eq_ignore_ascii_case("content-type"))
                    {
                        headers.insert("content-type".to_string(), "application/json".to_string());
                    }
                }
            }
        }
    }

    let client = match reqwest::Client::builder().timeout(REQUEST_TIMEOUT).build() {
        Ok(client) => client,
        Err(error) => {
            let failure = step_error(
                "HTTP_REQUEST_FAILED",
                format!("Could not build HTTP client for {}: {}", url, error),
            );
            store_error(ctx, &step.id, failure.clone());
            stop_with(ctx, 502, failure, json_headers());
            return;
        }
    };

    let mut request = client
        .request(method, url.clone())
        .headers(request_headers(&headers));
    if let Some(payload) = body {
        request = request.body(payload);
    }
    let response = match request.send().await {
        Ok(response) => response,
        Err(error) => {
            let failure = json!({
                "code": "HTTP_REQUEST_FAILED",
                "message": format!("HTTP request to {} failed", url),
                "detail": error.to_string(),
            });
            store_error(ctx, &step.id, failure.clone());
            stop_with(ctx, 502, failure, json_headers());
            return;
        }
    };

    let status = response.status().as_u16();
    let response_headers: HashMap<String, String> = response
        .headers()
        .iter()
        .map(|(name, value)| {
            (
                name.as_str().to_string(),
                value.to_str().unwrap_or_default().to_string(),
            )
        })
        .collect();
    let payload = response.bytes().await.unwrap_or_default();
    let response_body = parse_body(&payload);

    if !(200..300).contains(&status) {
        let failure = json!({
            "code": "HTTP_REQUEST_FAILED",
            "message": format!("HTTP request to {} returned {}", url, status),
            "status": status,
            "body": response_body,
        });
        store_error(ctx, &step.id, failure.clone());
        stop_with(ctx, 502, failure, json_headers());
        return;
    }

    store_output(
        ctx,
        &step.id,
        json!({
            "status": status,
            "headers": response_headers,
            "body": response_body,
        }),
    );
}

fn run_http_response(step: &RuntimeStep, ctx: &mut ExecutionContext) {
    let status_template = step.config.get("status").cloned().unwrap_or(json!(200));
    let headers_template = step
        .config
        .get("headers")
        .cloned()
        .unwrap_or(Value::Object(Map::new()));
    let body_template = step
        .config
        .get("bodyTemplate")
        .cloned()
        .unwrap_or(Value::String(String::new()));

    let (evaluated_status, evaluated_headers, evaluated_body) = {
        let tctx = context_for(ctx);
        (
            evaluate_template(&status_template, &tctx),
            evaluate_template(&headers_template, &tctx),
            evaluate_template(&body_template, &tctx),
        )
    };
    let candidate = match evaluated_status {
        Value::Number(number) => number.as_u64(),
        Value::String(text) => text.parse::<u64>().ok(),
        _ => None,
    };
    let status = candidate
        .filter(|value| *value >= 100 && *value <= 599)
        .map(|value| value as u16)
        .unwrap_or(500);
    let body = if evaluated_body.is_null() {
        Value::String(String::new())
    } else {
        evaluated_body
    };
    let response = ResponseValue {
        status,
        headers: as_string_record(&evaluated_headers),
        body,
    };
    store_output(
        ctx,
        &step.id,
        serde_json::to_value(&response).unwrap_or(Value::Null),
    );
    ctx.response = Some(response);
    ctx.stopped = true;
}

async fn run_step(
    step: &RuntimeStep,
    plan: &RuntimePlan,
    ctx: &mut ExecutionContext,
) -> Result<(), String> {
    match step.node_type.as_str() {
        "http-trigger" => run_trigger(step, plan, ctx),
        "validate" => run_validate(step, ctx),
        "transform" => run_transform(step, ctx),
        "database-query" => run_database_query(step, ctx),
        "http-request" => run_http_request(step, ctx).await,
        "http-response" => run_http_response(step, ctx),
        "code" => run_code(step, ctx).await,
        other => {
            let error = step_error("UNKNOWN_NODE_TYPE", format!("Unknown node type: {}", other));
            store_error(ctx, &step.id, error.clone());
            stop_with(ctx, 500, error, json_headers());
        }
    }
    Ok(())
}

/// Executes a compiled plan deterministically. Malformed plans, failing HTTP
/// calls and bad templates become structured results rather than errors.
pub async fn execute_plan(plan: &RuntimePlan, request: &ExecutionRequest) -> ExecutionResult {
    let mut ctx = create_context(plan, request);
    for step in &plan.steps {
        if ctx.stopped {
            break;
        }
        if let Err(message) = run_step(step, plan, &mut ctx).await {
            let failure = step_error("INTERNAL_ERROR", message);
            store_error(&mut ctx, &step.id, failure.clone());
            if ctx.response.is_none() {
                stop_with(&mut ctx, 500, failure, json_headers());
            }
        }
        let failed = ctx
            .steps
            .get(&step.id)
            .map(|record| record.get("error").is_some())
            .unwrap_or(false);
        ctx.events.push(ExecutionEvent::new(
            if failed { "step.error" } else { "step" },
            step.id.clone(),
        ));
        if step.next.is_none() {
            ctx.stopped = true;
        }
    }
    let response = ctx.response.unwrap_or(ResponseValue {
        status: 200,
        headers: HashMap::new(),
        body: Value::Null,
    });
    ExecutionResult {
        status: response.status,
        headers: response.headers,
        body: response.body,
        steps: ctx.steps,
        events: ctx.events,
    }
}
