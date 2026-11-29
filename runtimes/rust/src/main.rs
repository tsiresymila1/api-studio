//! Binary entry point for the API Studio HTTP runtime.

use runtime_rust::app::{
    build_router, insert_plan, load_plan_from_file, load_plans_from_control_plane,
    load_plans_from_directory, AppState,
};
use std::env;
use std::path::Path;

const DEFAULT_PORT: u16 = 8788;
const DEFAULT_CONTROL_PLANE: &str = "http://localhost:3000";

fn usage() {
    eprintln!(
        "usage: runtime-rust [--plan <file-or-directory>] [--port <port>]\n\
         env: PORT, RUNTIME_PLANS_URL (or CONTROL_PLANE_URL)"
    );
}

#[tokio::main]
async fn main() {
    let mut plan_target: Option<String> = None;
    let mut port: u16 = env::var("PORT")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(DEFAULT_PORT);

    let mut args = env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--plan" | "--plans-dir" => plan_target = args.next(),
            "--port" => match args.next() {
                Some(value) => match value.parse::<u16>() {
                    Ok(parsed) => port = parsed,
                    Err(_) => eprintln!("ignoring invalid port: {}", value),
                },
                None => eprintln!("--port requires a value"),
            },
            "--help" | "-h" => {
                usage();
                return;
            }
            other if other.starts_with("--plan=") => {
                plan_target = Some(other["--plan=".len()..].to_string());
            }
            other if other.starts_with("--port=") => {
                match other["--port=".len()..].parse::<u16>() {
                    Ok(parsed) => port = parsed,
                    Err(_) => eprintln!("ignoring invalid port: {}", other),
                }
            }
            other => eprintln!("ignoring unknown argument: {}", other),
        }
    }

    let state = AppState::new();
    match plan_target {
        Some(target) if Path::new(&target).is_dir() => match load_plans_from_directory(&target) {
            Ok(plans) => {
                for plan in plans {
                    insert_plan(&state, plan);
                }
            }
            Err(error) => eprintln!("could not load plans from {}: {}", target, error),
        },
        Some(target) => match load_plan_from_file(&target) {
            Ok(plan) => insert_plan(&state, plan),
            Err(error) => eprintln!("could not load plan from {}: {}", target, error),
        },
        None => {
            let base = env::var("RUNTIME_PLANS_URL")
                .or_else(|_| env::var("CONTROL_PLANE_URL"))
                .unwrap_or_else(|_| DEFAULT_CONTROL_PLANE.to_string());
            match load_plans_from_control_plane(&base).await {
                Ok(plans) => {
                    for plan in plans {
                        insert_plan(&state, plan);
                    }
                }
                Err(error) => eprintln!("could not load plans from {}: {}", base, error),
            }
        }
    }

    let listener = match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("cannot bind port {}: {}", port, error);
            return;
        }
    };
    let plan_count = state
        .plans
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .len();
    println!(
        "runtime listening on 0.0.0.0:{} with {} plan(s)",
        port, plan_count
    );
    if let Err(error) = axum::serve(listener, build_router(state)).await {
        eprintln!("runtime server failed: {}", error);
    }
}
