//! HTTP gateway tests using a local axum router (tower::oneshot), no sockets
//! and no external network.

use axum::body::{to_bytes, Body};
use axum::http::Request;
use axum::response::Response;
use runtime_rust::app::{build_router, insert_plan, load_plan_from_file, AppState};
use serde_json::{json, Value};
use std::future::{poll_fn, Future};
use tower::Service;
use tower::ServiceExt;

fn test_state() -> AppState {
    let state = AppState::new();
    let plan = load_plan_from_file(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/fixtures/hello-plan.json"
    ))
    .expect("fixture must load");
    insert_plan(&state, plan);
    state
}

async fn json_body(response: Response) -> Value {
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body must be readable");
    serde_json::from_slice(&bytes).expect("body must be JSON")
}

#[tokio::test]
async fn health_reports_loaded_plan_count() {
    let response = build_router(test_state())
        .oneshot(
            Request::builder()
                .uri("/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(json_body(response).await, json!({ "ok": true, "plans": 1 }));
}

#[tokio::test]
async fn demo_plan_executes_over_http() {
    let response = build_router(test_state())
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/r/hello")
                .header("content-type", "application/json")
                .body(Body::from(json!({ "name": "Ada" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(
        json_body(response).await,
        json!({ "greeting": "Hello Ada" })
    );
}

#[tokio::test]
async fn unknown_route_and_wrong_method_return_404() {
    let app = build_router(test_state());
    let unknown = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/r/unknown")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unknown.status(), 404);
    assert_eq!(
        json_body(unknown).await["error"]["code"],
        json!("NOT_FOUND")
    );

    let wrong_method = app
        .oneshot(
            Request::builder()
                .uri("/r/hello")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(wrong_method.status(), 404);
}

#[tokio::test]
async fn validation_errors_are_returned_over_http() {
    let response = build_router(test_state())
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/r/hello")
                .header("content-type", "application/json")
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), 422);
    let body = json_body(response).await;
    assert_eq!(body["error"]["code"], json!("VALIDATION_FAILED"));
    assert_eq!(body["error"]["issues"][0]["field"], json!("name"));
}

#[tokio::test]
async fn events_route_streams_server_sent_events() {
    let mut app = build_router(test_state());
    let request = Request::builder()
        .uri("/events")
        .body(Body::empty())
        .unwrap();
    // Poll the service once: SSE headers are available immediately, while the
    // body intentionally stays open waiting for execution events.
    let call = app.call(request);
    tokio::pin!(call);
    let response = poll_fn(|cx| call.as_mut().poll(cx)).await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(
        response.headers()["content-type"].to_str().unwrap(),
        "text/event-stream"
    );
}

#[tokio::test]
async fn inline_execute_works_without_a_registered_plan() {
    let plan = load_plan_from_file(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/fixtures/hello-plan.json"
    ))
    .expect("fixture must load");
    let payload = json!({
        "plan": plan,
        "request": {
            "method": "POST",
            "path": "/hello",
            "body": { "name": "Ada" },
            "headers": {},
            "params": {}
        }
    });
    // No plan is inserted into the router state: only the inline plan can serve.
    let response = build_router(AppState::new())
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/execute")
                .header("content-type", "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let body = json_body(response).await;
    assert_eq!(body["status"], 200);
    assert_eq!(body["body"]["greeting"], "Hello Ada");
    assert!(body["headers"].is_object());
    assert!(body["steps"].is_object());
    assert!(body["events"].is_array());
}
