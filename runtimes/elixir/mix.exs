defmodule RuntimeElixir.MixProject do
  use Mix.Project

  def project do
    [
      app: :runtime_elixir,
      version: "0.1.0",
      elixir: "~> 1.14",
      start_permanent: Mix.env() == :prod,
      deps: deps()
    ]
  end

  def application do
    [
      mod: {RuntimeElixir.Application, []},
      extra_applications: [:logger, :inets, :ssl]
    ]
  end

  defp deps do
    [
      {:plug_cowboy, "~> 2.7"},
      {:ranch, "2.3.0"},  # Pin: ranch 2.4.0 has syntax error on OTP 24
      {:plug, "1.19.0"},  # Pin: plug 1.20+ requires Elixir 1.15+
      {:jason, "~> 1.4"}
    ]
  end
end
