FROM rust:1.85-bookworm AS build
WORKDIR /build
COPY runtimes/rust/Cargo.toml runtimes/rust/Cargo.lock ./
COPY runtimes/rust/src ./src
RUN cargo build --release

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /build/target/release/runtime-rust /usr/local/bin/runtime-rust
EXPOSE 8788
CMD ["runtime-rust", "--port", "8788"]
