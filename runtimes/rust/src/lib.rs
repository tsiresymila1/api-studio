//! Shared, JSON-serialisable contract types for the Rust API runtime.
//!
//! The shapes below mirror `packages/api-ir/src/compiler.ts` (RuntimePlan /
//! RuntimeStep) and `packages/api-ir/src/executor.ts` (ExecutionRequest /
//! ExecutionResult). Field names are the wire names (`apiId`, `endpointId`,
//! `nodeId`, `type`), never Rust internal names.

pub mod app;
pub mod executor;
pub mod template;

pub use executor::execute_plan;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

/// One executable instruction of a compiled, immutable plan.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RuntimeStep {
    #[serde(default)]
    pub id: String,
    #[serde(rename = "type", default)]
    pub node_type: String,
    #[serde(default)]
    pub config: Value,
    #[serde(default)]
    pub next: Option<String>,
}

/// Compiled workflow loaded from the control plane or from a JSON file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimePlan {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub api_id: String,
    #[serde(default)]
    pub endpoint_id: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub method: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub steps: Vec<RuntimeStep>,
    #[serde(default, deserialize_with = "crate::template::deserialize_dataset_map")]
    pub datasets: HashMap<String, Vec<Value>>,
}

/// Inputs supplied by the HTTP runtime for one endpoint invocation.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ExecutionRequest {
    pub method: Option<String>,
    pub path: Option<String>,
    #[serde(deserialize_with = "crate::template::deserialize_string_map")]
    pub headers: HashMap<String, String>,
    pub body: Value,
    #[serde(deserialize_with = "crate::template::deserialize_string_map")]
    pub params: HashMap<String, String>,
}

/// One workflow node event. `at` is intentionally absent by default so that
/// equal inputs produce byte-identical results (same as the TS executor).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionEvent {
    #[serde(rename = "type")]
    pub event_type: String,
    pub node_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
}

impl ExecutionEvent {
    pub fn new(event_type: impl Into<String>, node_id: impl Into<String>) -> Self {
        Self {
            event_type: event_type.into(),
            node_id: node_id.into(),
            at: None,
        }
    }
}

/// Structured, JSON-serialisable output of one endpoint invocation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionResult {
    pub status: u16,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub body: Value,
    #[serde(default)]
    pub steps: HashMap<String, Value>,
    #[serde(default)]
    pub events: Vec<ExecutionEvent>,
}
