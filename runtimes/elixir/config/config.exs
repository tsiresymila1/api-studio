import Config

port =
  case Integer.parse(System.get_env("PORT") || "8789") do
    {value, ""} -> value
    _ -> 8789
  end

config :runtime_elixir,
  # HTTP listener for the runtime endpoint (PORT overrides the default).
  port: port,
  # Control plane used to resolve `planId` and to relay SSE events.
  control_plane_url: System.get_env("CONTROL_PLANE_URL") || "http://localhost:8787",
  # Set to false in the test environment so no test reaches the network.
  sse_enabled: true

import_config "#{config_env()}.exs"
