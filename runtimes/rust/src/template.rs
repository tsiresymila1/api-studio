//! Safe, deterministic template evaluation.
//!
//! Grammar: `{{body.a.b}}`, `{{params.x}}`, `{{headers.x-token}}`,
//! `{{steps.id.output.x}}`, `{{dataset.table[0].x}}`, `{{dataset.table[0]}}`
//! and plain literals. Only identifier/dot/decimal-index paths are accepted;
//! there is no eval, shell access or code execution. Missing paths resolve to
//! `Value::Null` (or to `""` inside a larger interpolated string).

use serde::{Deserialize, Deserializer};
use serde_json::Value;
use std::collections::HashMap;

/// The read-only roots available to template expressions.
#[derive(Clone, Debug)]
pub struct TemplateContext<'a> {
    pub body: &'a Value,
    pub params: &'a HashMap<String, String>,
    pub headers: &'a HashMap<String, String>,
    pub steps: &'a HashMap<String, Value>,
    pub datasets: &'a HashMap<String, Vec<Value>>,
}

#[derive(Clone, Copy, Debug)]
enum PathToken<'a> {
    Key(&'a str),
    Index(usize),
}

/// Renders a scalar for interpolation: null/missing -> "", objects -> JSON.
pub fn render_scalar(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        other => serde_json::to_string(other).unwrap_or_default(),
    }
}

/// Parses `a.b[0].c`. Whitespace is ignored, array indexes must be decimal
/// digits. Hyphens are allowed so header names such as `x-token` work.
fn tokenize_path(expression: &str) -> Option<Vec<PathToken<'_>>> {
    let bytes = expression.as_bytes();
    let mut tokens = Vec::new();
    let mut cursor = 0usize;

    while cursor < bytes.len() {
        let byte = bytes[cursor];
        if byte.is_ascii_whitespace() || byte == b'.' {
            cursor += 1;
            continue;
        }
        if byte == b'[' {
            let end = expression[cursor + 1..].find(']')? + cursor + 1;
            let raw = expression[cursor + 1..end].trim();
            if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            tokens.push(PathToken::Index(raw.parse::<usize>().ok()?));
            cursor = end + 1;
            continue;
        }
        let valid_first = byte.is_ascii_alphabetic() || byte == b'_' || byte == b'$';
        if !valid_first {
            return None;
        }
        let start = cursor;
        cursor += 1;
        while cursor < bytes.len() {
            let b = bytes[cursor];
            if b.is_ascii_alphanumeric() || b == b'_' || b == b'$' || b == b'-' {
                cursor += 1;
            } else {
                break;
            }
        }
        tokens.push(PathToken::Key(&expression[start..cursor]));
    }
    Some(tokens)
}

fn resolve_tokens(root: &Value, tokens: &[PathToken<'_>]) -> Value {
    let mut current = root.clone();
    for token in tokens {
        current = match (current, token) {
            (Value::Object(map), PathToken::Key(key)) => match map.get(*key) {
                Some(value) => value.clone(),
                None => return Value::Null,
            },
            (Value::Array(items), PathToken::Index(index)) => match items.get(*index) {
                Some(value) => value.clone(),
                None => return Value::Null,
            },
            (Value::String(text), PathToken::Index(index)) => match text.chars().nth(*index) {
                Some(ch) => Value::String(ch.to_string()),
                None => return Value::Null,
            },
            _ => return Value::Null,
        };
    }
    current
}

/// Walks a dotted/indexed path from an arbitrary JSON value.
pub fn resolve_in(root: &Value, expression: &str) -> Value {
    match tokenize_path(expression) {
        Some(tokens) if !tokens.is_empty() => resolve_tokens(root, &tokens),
        _ => Value::Null,
    }
}

fn string_map_value(map: &HashMap<String, String>) -> Value {
    Value::Object(
        map.iter()
            .map(|(key, value)| (key.clone(), Value::String(value.clone())))
            .collect(),
    )
}

fn datasets_value(datasets: &HashMap<String, Vec<Value>>) -> Value {
    Value::Object(
        datasets
            .iter()
            .map(|(key, rows)| (key.clone(), Value::Array(rows.clone())))
            .collect(),
    )
}

/// Resolves one supported root expression to its native JSON value.
pub fn resolve_expression(expression: &str, ctx: &TemplateContext<'_>) -> Value {
    let tokens = match tokenize_path(expression) {
        Some(tokens) if !tokens.is_empty() => tokens,
        _ => return Value::Null,
    };
    let root = match tokens[0] {
        PathToken::Key(key) => key,
        PathToken::Index(_) => return Value::Null,
    };
    let rest = &tokens[1..];
    match root {
        "body" => resolve_tokens(ctx.body, rest),
        "params" => resolve_tokens(&string_map_value(ctx.params), rest),
        "headers" => {
            // Header names are case-insensitive for the direct `headers.x` form.
            if let [PathToken::Key(name)] = rest {
                return ctx
                    .headers
                    .iter()
                    .find(|(key, _)| key.eq_ignore_ascii_case(name))
                    .map(|(_, value)| Value::String(value.clone()))
                    .unwrap_or(Value::Null);
            }
            resolve_tokens(&string_map_value(ctx.headers), rest)
        }
        "steps" => resolve_tokens(
            &Value::Object(
                ctx.steps
                    .iter()
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect(),
            ),
            rest,
        ),
        "dataset" | "datasets" => resolve_tokens(&datasets_value(ctx.datasets), rest),
        _ => Value::Null,
    }
}

/// Returns the inner expression when the whole string is one `{{ ... }}`.
fn whole_expression(text: &str) -> Option<&str> {
    let trimmed = text.trim();
    let inner = trimmed.strip_prefix("{{")?.strip_suffix("}}")?.trim();
    if inner.is_empty() || inner.contains('{') || inner.contains('}') {
        return None;
    }
    Some(inner)
}

fn interpolate(text: &str, ctx: &TemplateContext<'_>) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        match after.find("}}") {
            Some(end) => {
                let expression = after[..end].trim();
                let rendered = if expression.is_empty() {
                    String::new()
                } else {
                    render_scalar(&resolve_expression(expression, ctx))
                };
                out.push_str(&rendered);
                rest = &after[end + 2..];
            }
            None => {
                out.push_str(&rest[start..]);
                return out;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Recursively evaluates every template in a JSON value.
pub fn evaluate_template(value: &Value, ctx: &TemplateContext<'_>) -> Value {
    match value {
        Value::String(text) => match whole_expression(text) {
            Some(expression) => resolve_expression(expression, ctx),
            None if text.contains("{{") => Value::String(interpolate(text, ctx)),
            None => value.clone(),
        },
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|item| evaluate_template(item, ctx))
                .collect(),
        ),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(key, item)| (key.clone(), evaluate_template(item, ctx)))
                .collect(),
        ),
        _ => value.clone(),
    }
}

/// Tolerant deserializer for `Record<string, string>`: any JSON value is
/// rendered to a string, malformed shapes become an empty map.
pub fn deserialize_string_map<'de, D>(deserializer: D) -> Result<HashMap<String, String>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Value::deserialize(deserializer)?;
    Ok(match value {
        Value::Object(map) => map
            .into_iter()
            .map(|(key, item)| (key, render_scalar(&item)))
            .collect(),
        _ => HashMap::new(),
    })
}

/// Tolerant deserializer for `Record<string, unknown[]>`: non-array tables
/// become empty arrays instead of failing the whole plan.
pub fn deserialize_dataset_map<'de, D>(
    deserializer: D,
) -> Result<HashMap<String, Vec<Value>>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Value::deserialize(deserializer)?;
    Ok(match value {
        Value::Object(map) => map
            .into_iter()
            .map(|(key, rows)| match rows {
                Value::Array(items) => (key, items),
                _ => (key, Vec::new()),
            })
            .collect(),
        _ => HashMap::new(),
    })
}
