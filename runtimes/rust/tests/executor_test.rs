//! Node semantics and template conformance tests (cargo test equivalent of
//! packages/api-ir executor tests). No external network is used.

use runtime_rust::executor::execute_plan;
use runtime_rust::template::{evaluate_template, TemplateContext};
use runtime_rust::{ExecutionRequest, ExecutionResult, RuntimePlan};
use serde_json::{json, Value};
use std::collections::HashMap;

fn fixture_plan() -> RuntimePlan {
    serde_json::from_str(include_str!("../fixtures/hello-plan.json")).expect("fixture must parse")
}

fn request(method: &str, path: &str, body: Value) -> ExecutionRequest {
    ExecutionRequest {
        method: Some(method.to_string()),
        path: Some(path.to_string()),
        body,
        ..Default::default()
    }
}

fn custom_plan(steps: Value, datasets: Value) -> RuntimePlan {
    serde_json::from_value(json!({
        "id": "plan-test",
        "apiId": "api-test",
        "endpointId": "endpoint-test",
        "version": "1.0.0",
        "method": "GET",
        "path": "/items",
        "steps": steps,
        "datasets": datasets
    }))
    .expect("custom plan must parse")
}

fn response_step() -> Value {
    json!({
        "id": "response",
        "type": "http-response",
        "config": { "status": 200, "bodyTemplate": "{{steps.work.output}}" },
        "next": null
    })
}

#[tokio::test]
async fn demo_plan_returns_transformed_greeting() {
    let plan = fixture_plan();
    let result = execute_plan(&plan, &request("POST", "/hello", json!({ "name": "Ada" }))).await;

    assert_eq!(result.status, 200);
    assert_eq!(result.body, json!({ "greeting": "Hello Ada" }));
    assert_eq!(
        result.steps["transform"]["output"]["greeting"],
        json!("Hello Ada")
    );
    assert_eq!(result.steps["trigger"]["output"]["path"], json!("/hello"));
    assert_eq!(result.events.len(), 4);
    assert_eq!(result.events[0].event_type, "step");
    assert_eq!(result.events[3].node_id, "response");
}

#[tokio::test]
async fn missing_required_field_stops_with_422() {
    let plan = fixture_plan();
    let result = execute_plan(&plan, &request("POST", "/hello", json!({}))).await;

    assert_eq!(result.status, 422);
    assert_eq!(result.body["error"]["code"], json!("VALIDATION_FAILED"));
    assert_eq!(result.body["error"]["issues"][0]["code"], json!("required"));
    assert!(result.steps.get("validate").unwrap().get("error").is_some());
    assert!(result.steps.get("transform").is_none());
    assert_eq!(result.events.len(), 2);
    assert_eq!(result.events[1].event_type, "step.error");
}

#[tokio::test]
async fn trigger_rejects_wrong_path_and_method() {
    let plan = fixture_plan();
    let wrong_path =
        execute_plan(&plan, &request("POST", "/other", json!({ "name": "Ada" }))).await;
    assert_eq!(wrong_path.status, 404);
    assert_eq!(wrong_path.body["error"]["code"], json!("NOT_FOUND"));

    let wrong_method =
        execute_plan(&plan, &request("GET", "/hello", json!({ "name": "Ada" }))).await;
    assert_eq!(wrong_method.status, 405);
    assert_eq!(
        wrong_method.body["error"]["code"],
        json!("METHOD_NOT_ALLOWED")
    );
    assert_eq!(
        wrong_method.headers.get("allow").map(String::as_str),
        Some("POST")
    );
}

#[test]
fn template_grammar_is_safe_and_tolerant() {
    let body = json!({ "a": { "b": "value", "count": 3, "list": ["first", "second"] } });
    let steps = HashMap::from([(
        "transform".to_string(),
        json!({ "output": { "greeting": "Hi" } }),
    )]);
    let datasets = HashMap::from([(
        "users".to_string(),
        vec![json!({ "name": "Ada" }), json!({ "name": "Grace" })],
    )]);
    let headers = HashMap::from([("x-token".to_string(), "secret".to_string())]);
    let params = HashMap::from([("id".to_string(), "7".to_string())]);
    let ctx = TemplateContext {
        body: &body,
        params: &params,
        headers: &headers,
        steps: &steps,
        datasets: &datasets,
    };

    let evaluate = |text: &str| evaluate_template(&Value::String(text.to_string()), &ctx);

    assert_eq!(evaluate("{{body.a.b}}"), json!("value"));
    assert_eq!(evaluate("{{params.id}}"), json!("7"));
    assert_eq!(evaluate("{{headers.X-TOKEN}}"), json!("secret"));
    assert_eq!(evaluate("{{steps.transform.output.greeting}}"), json!("Hi"));
    assert_eq!(evaluate("{{dataset.users[0].name}}"), json!("Ada"));
    assert_eq!(
        evaluate("{{datasets.users[1]}}"),
        json!({ "name": "Grace" })
    );
    assert_eq!(evaluate("{{dataset.users[9]}}"), Value::Null);
    assert_eq!(evaluate("{{body.a.list[0]}}"), json!("first"));
    assert_eq!(evaluate("Hello {{body.missing}}!"), json!("Hello !"));
    assert_eq!(evaluate("n={{body.a.count}}"), json!("n=3"));
    // No code execution or arithmetic is possible.
    assert_eq!(evaluate("{{ 1 + 1 }}"), Value::Null);
    assert_eq!(evaluate("{{body.a[0]}}"), Value::Null);
    assert_eq!(evaluate("plain literal"), json!("plain literal"));
}

#[tokio::test]
async fn validation_rules_cover_type_min_length_and_pattern() {
    let plan = custom_plan(
        json!([
            { "id": "trigger", "type": "http-trigger", "config": { "method": "GET", "path": "/items" }, "next": "validate" },
            { "id": "validate", "type": "validate", "config": { "rules": [
                { "field": "name", "required": true, "type": "string", "minLength": 3, "pattern": "^[A-Z]" }
            ] }, "next": "response" },
            response_step()
        ]),
        json!({}),
    );

    let invalid = execute_plan(&plan, &request("GET", "/items", json!({ "name": "ab" }))).await;
    assert_eq!(invalid.status, 422);
    let codes: Vec<&str> = invalid.body["error"]["issues"]
        .as_array()
        .unwrap()
        .iter()
        .map(|issue| issue["code"].as_str().unwrap())
        .collect();
    assert!(codes.contains(&"minLength"));
    assert!(codes.contains(&"pattern"));

    let wrong_type = execute_plan(&plan, &request("GET", "/items", json!({ "name": 7 }))).await;
    assert_eq!(wrong_type.body["error"]["issues"][0]["code"], json!("type"));

    let valid = execute_plan(&plan, &request("GET", "/items", json!({ "name": "Alice" }))).await;
    assert_eq!(valid.status, 200);
}

#[tokio::test]
async fn database_query_supports_find_find_one_and_insert_without_mutating_plan() {
    let plan = custom_plan(
        json!([
            { "id": "trigger", "type": "http-trigger", "config": { "method": "GET", "path": "/items" }, "next": "work" },
            { "id": "work", "type": "database-query", "config": {
                "table": "items", "operation": "find", "filter": { "kind": "book" }
            }, "next": null },
            response_step()
        ]),
        json!({ "items": [
            { "id": 1, "kind": "book", "title": "Dune" },
            { "id": 2, "kind": "film", "title": "Arrival" }
        ] }),
    );
    let original = plan.clone();

    let found = execute_plan(&plan, &request("GET", "/items", Value::Null)).await;
    assert_eq!(found.steps["work"]["output"][0]["title"], json!("Dune"));
    assert_eq!(found.steps["work"]["output"].as_array().unwrap().len(), 1);

    let mut one_plan = plan.clone();
    one_plan.steps[1].config["operation"] = json!("findOne");
    let one = execute_plan(&one_plan, &request("GET", "/items", Value::Null)).await;
    assert_eq!(one.steps["work"]["output"]["id"], json!(1));

    let mut insert_plan = plan.clone();
    insert_plan.steps[1].config = json!({
        "table": "items",
        "operation": "insert",
        "data": { "id": 3, "kind": "book", "title": "{{body.title}}" }
    });
    let inserted = execute_plan(
        &insert_plan,
        &request("GET", "/items", json!({ "title": "New" })),
    )
    .await;
    assert_eq!(inserted.steps["work"]["output"]["title"], json!("New"));
    assert_eq!(insert_plan.datasets, original.datasets);
    assert_eq!(plan.datasets, original.datasets);
}

#[tokio::test]
async fn http_request_failure_is_structured_502() {
    let plan = custom_plan(
        json!([
            { "id": "trigger", "type": "http-trigger", "config": { "method": "GET", "path": "/items" }, "next": "work" },
            { "id": "work", "type": "http-request", "config": {
                "method": "GET", "url": "http://127.0.0.1:1/unreachable"
            }, "next": null },
            response_step()
        ]),
        json!({}),
    );

    let result = execute_plan(&plan, &request("GET", "/items", Value::Null)).await;
    assert_eq!(result.status, 502);
    assert_eq!(result.body["error"]["code"], json!("HTTP_REQUEST_FAILED"));
    assert_eq!(
        result.steps["work"]["error"]["code"],
        json!("HTTP_REQUEST_FAILED")
    );
}

#[tokio::test]
async fn malformed_plan_and_unknown_node_type_never_panic() {
    let empty: RuntimePlan = serde_json::from_value(json!({
        "id": "empty", "method": "GET", "path": "/items", "steps": []
    }))
    .expect("partial plan must deserialize with defaults");
    let result = execute_plan(&empty, &ExecutionRequest::default()).await;
    assert_eq!(result.status, 200);
    assert!(result.body.is_null());

    let unknown = custom_plan(
        json!([
            { "id": "work", "type": "mystery", "config": {}, "next": null }
        ]),
        json!({}),
    );
    let result = execute_plan(&unknown, &request("GET", "/items", Value::Null)).await;
    assert_eq!(result.status, 500);
    assert_eq!(result.body["error"]["code"], json!("UNKNOWN_NODE_TYPE"));
}

#[tokio::test]
async fn execution_result_round_trips_to_contract_json() {
    let plan = custom_plan(
        json!([
            { "id": "work", "type": "transform", "config": { "mapping": { "ok": true } }, "next": null }
        ]),
        json!({}),
    );
    // A plan with no trigger still yields a serialisable result.
    let result = execute_plan(&plan, &request("GET", "/items", Value::Null)).await;
    let encoded = serde_json::to_value(&result).expect("result must serialise");
    assert_eq!(encoded["status"], json!(200));
    assert_eq!(encoded["steps"]["work"]["output"]["ok"], json!(true));
    let decoded: ExecutionResult =
        serde_json::from_value(encoded).expect("result must deserialise");
    assert_eq!(decoded.status, result.status);
}
