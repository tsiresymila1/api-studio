defmodule Runtime.Endpoint do
  @moduledoc """
  Plug router exposing the runtime over HTTP.

  - `GET /health` — liveness and number of registered plans.
  - `POST /execute` — executes an inline `plan` or a previously stored
    `planId`, with an optional `request` object.
  - `GET /events` — SSE relay of execution and control-plane events.

  Every execution emits a `[:api_studio, :request, :stop]` telemetry event.
  """

  use Plug.Router

  import Plug.Conn

  alias RuntimeElixir.{PlanStore, Workflow}

  @max_body_bytes 1_000_000
  @heartbeat_ms 15_000

  plug(:match)
  plug(:dispatch)

  get "/health" do
    send_json(conn, 200, %{"ok" => true, "plans" => PlanStore.count()})
  end

  post "/execute" do
    case read_body(conn, length: @max_body_bytes) do
      {:ok, body, conn} ->
        case Jason.decode(body) do
          {:ok, payload} when is_map(payload) -> execute_payload(conn, payload)
          _ -> bad_request(conn, "invalid JSON body")
        end

      {:error, _reason} ->
        bad_request(conn, "unreadable request body")

      {:more, _body, conn} ->
        send_json(conn, 413, %{
          "error" => %{"code" => "BODY_TOO_LARGE", "message" => "Request body too large"}
        })
    end
  end

  get "/events" do
    relay_events(conn)
  end

  match _ do
    send_json(conn, 404, %{"error" => %{"code" => "NOT_FOUND", "message" => "Route not found"}})
  end

  # ------------------------------------------------------------------
  # Execution
  # ------------------------------------------------------------------

  defp execute_payload(conn, payload) do
    started_at = System.monotonic_time(:microsecond)
    request = request_source(payload)

    case resolve_plan(payload) do
      {:ok, plan} ->
        result = Workflow.execute(plan, request)
        PlanStore.put(plan)
        emit_telemetry(System.monotonic_time(:microsecond) - started_at, result, plan, request)
        Enum.each(List.wrap(result["events"]), &Realtime.EventStream.publish/1)
        send_result(conn, result)

      {:error, status, code, message} ->
        send_json(conn, status, %{"error" => %{"code" => code, "message" => message}})
    end
  end

  defp request_source(%{"request" => request}) when is_map(request), do: request

  defp request_source(%{"plan" => _} = payload), do: Map.drop(payload, ["plan", "planId"])

  defp request_source(%{"planId" => _} = payload), do: Map.drop(payload, ["plan", "planId"])

  defp request_source(payload), do: payload

  defp resolve_plan(%{"plan" => plan}) when is_map(plan), do: {:ok, plan}

  defp resolve_plan(%{"planId" => id}) do
    case PlanStore.get(id) do
      nil -> fetch_plan(id)
      plan -> {:ok, plan}
    end
  end

  defp resolve_plan(payload) do
    if is_map(payload) and is_list(Map.get(payload, "steps")) do
      {:ok, payload}
    else
      {:error, 400, "BAD_REQUEST", "Expected a 'plan' or 'planId'"}
    end
  end

  defp fetch_plan(id) do
    base =
      Application.get_env(:runtime_elixir, :control_plane_url, "http://localhost:8787")
      |> to_string()
      |> String.trim_trailing("/")

    url = "#{base}/runtime/plans/#{URI.encode_www_form(to_string(id))}"

    result =
      try do
        :httpc.request(:get, {url, []}, [timeout: 5_000, connect_timeout: 5_000],
          body_format: :binary
        )
      rescue
        error -> {:error, Exception.message(error)}
      catch
        kind, error -> {:error, inspect({kind, error})}
      end

    case result do
      {:ok, {{_version, status, _reason}, _headers, body}} when status >= 200 and status < 300 ->
        case Jason.decode(body) do
          {:ok, plan} when is_map(plan) -> {:ok, plan}
          _ -> {:error, 502, "PLAN_FETCH_FAILED", "Invalid plan returned by control plane"}
        end

      _ ->
        {:error, 404, "UNKNOWN_PLAN", "Unknown planId: #{to_string(id)}"}
    end
  end

  defp emit_telemetry(duration, result, plan, request) do
    if function_exported?(:telemetry, :execute, 3) do
      :telemetry.execute(
        [:api_studio, :request, :stop],
        %{duration: duration, status: result["status"]},
        %{
          plan_id: plan["id"],
          api_id: plan["apiId"],
          endpoint_id: plan["endpointId"],
          method: request["method"],
          path: request["path"]
        }
      )
    end
  end

  # ------------------------------------------------------------------
  # Responses
  # ------------------------------------------------------------------

  defp send_result(conn, result) do
    result_headers = Map.get(result, "headers", %{})
    headers = if is_map(result_headers), do: result_headers, else: %{}

    conn =
      if Enum.any?(headers, fn {name, _} -> String.downcase(name) == "content-type" end) do
        conn
      else
        put_resp_content_type(conn, "application/json")
      end

    conn =
      Enum.reduce(headers, conn, fn {name, value}, acc ->
        if String.downcase(name) in ["content-length", "transfer-encoding"] do
          acc
        else
          put_resp_header(acc, name, to_string(value))
        end
      end)

    # Return the full execution envelope (status/headers/body/steps/events)
    # so callers can inspect the workflow trace, not just the final body.
    send_resp(conn, Map.get(result, "status", 200), encode(result))
  end

  defp bad_request(conn, message) do
    send_json(conn, 400, %{"error" => %{"code" => "BAD_REQUEST", "message" => message}})
  end

  defp send_json(conn, status, data) do
    conn
    |> put_resp_content_type("application/json")
    |> send_resp(status, encode(data))
  end

  defp encode(value), do: Jason.encode!(value)

  # ------------------------------------------------------------------
  # SSE relay
  # ------------------------------------------------------------------

  defp relay_events(conn) do
    conn =
      conn
      |> put_resp_content_type("text/event-stream")
      |> put_resp_header("cache-control", "no-cache")
      |> put_resp_header("x-accel-buffering", "no")
      |> send_chunked(200)

    :ok = Realtime.EventStream.subscribe()

    try do
      stream_loop(conn)
    after
      Realtime.EventStream.unsubscribe()
    end
  end

  defp stream_loop(conn) do
    receive do
      {:sse_event, event} ->
        frame = "event: #{Map.get(event, "type", "message")}\ndata: #{encode(event)}\n\n"

        case chunk(conn, frame) do
          {:ok, conn} -> stream_loop(conn)
          {:error, _} -> conn
        end

      :stop ->
        conn
    after
      @heartbeat_ms ->
        case chunk(conn, ": ping\n\n") do
          {:ok, conn} -> stream_loop(conn)
          {:error, _} -> conn
        end
    end
  end
end
