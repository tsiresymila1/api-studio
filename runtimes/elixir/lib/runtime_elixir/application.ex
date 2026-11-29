defmodule RuntimeElixir.Application do
  @moduledoc """
  OTP supervision tree for the Elixir runtime.

  A bounded restart intensity keeps a repeatedly crashing child from taking
  down the whole VM silently; failures are logged by the supervisor.
  """

  use Application

  @impl true
  def start(_type, _args) do
    port = Application.get_env(:runtime_elixir, :port, 8789)

    children = [
      RuntimeElixir.PlanStore,
      Realtime.EventStream,
      {Plug.Cowboy, scheme: :http, plug: Runtime.Endpoint, options: [port: port]}
    ]

    Supervisor.start_link(children,
      strategy: :one_for_one,
      name: RuntimeElixir.Supervisor,
      max_restarts: 3,
      max_seconds: 10
    )
  end
end
