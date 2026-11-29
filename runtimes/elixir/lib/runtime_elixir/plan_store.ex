defmodule RuntimeElixir.PlanStore do
  @moduledoc """
  In-memory registry of plans accepted by `POST /execute`.

  It lets a caller execute a plan once inline and then refer to it by
  `planId` on later requests. Plans are immutable snapshots: replacing a plan
  never modifies a previously executed one.
  """

  use Agent

  def start_link(_opts) do
    Agent.start_link(fn -> %{} end, name: __MODULE__)
  end

  @doc "Stores a plan under its id (or `METHOD /path` when it has no id)."
  def put(plan) when is_map(plan) do
    key =
      case Map.get(plan, "id") do
        id when is_binary(id) and id != "" ->
          id

        _ ->
          "#{String.upcase(to_string(Map.get(plan, "method", "GET")))} #{Map.get(plan, "path", "/")}"
      end

    Agent.update(__MODULE__, &Map.put(&1, key, plan))
    key
  end

  @doc "Looks a plan up by id."
  def get(id) do
    Agent.get(__MODULE__, &Map.get(&1, to_string(id)))
  end

  @doc "Number of registered plans (reported by `GET /health`)."
  def count do
    Agent.get(__MODULE__, &map_size/1)
  end
end
