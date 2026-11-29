import Config

# Tests must never depend on an external control plane. The embedded-dataset
# and invalid-URL conformance cases do not need outbound network access.
config :runtime_elixir,
  sse_enabled: false,
  port: 0
