defmodule RuntimeElixirTest.LocalSSE do
  use Plug.Router

  import Plug.Conn

  plug(:match)
  plug(:dispatch)

  get "/events" do
    conn =
      conn
      |> put_resp_content_type("text/event-stream")
      |> send_chunked(200)

    {:ok, conn} =
      Plug.Conn.chunk(conn, "event: step\ndata: {\"type\":\"step\",\"nodeId\":\"remote\"}\n\n")

    conn
  end

  match _ do
    send_resp(conn, 404, "")
  end
end

defmodule RuntimeElixirTest.LocalUpstream do
  use Plug.Router

  import Plug.Conn

  plug(:match)
  plug(:dispatch)

  get "/ok" do
    conn
    |> put_resp_content_type("application/json")
    |> send_resp(200, "{\"ok\":true}")
  end

  match _ do
    send_resp(conn, 404, "")
  end
end

defmodule RuntimeElixirTest do
  use ExUnit.Case, async: false

  import Plug.Test
  import ExUnit.CaptureLog

  @fixtures_dir Path.expand("../../../packages/runtime-conformance/fixtures", __DIR__)

  defp fixtures do
    @fixtures_dir
    |> Path.join("*.json")
    |> Path.wildcard()
    |> Enum.map(&(&1 |> File.read!() |> Jason.decode!()))
    |> Enum.sort_by(& &1["name"])
  end

  defp fixture(name), do: Enum.find(fixtures(), &(&1["name"] == name))

  defp header_value(headers, name) do
    Enum.find_value(headers, fn {key, value} ->
      if String.downcase(key) == String.downcase(name), do: value, else: nil
    end)
  end

  def handle_event([:api_studio, :request, :stop], measurements, metadata, {ref, pid}) do
    send(pid, {ref, measurements, metadata})
  end

  defp free_port do
    {:ok, socket} = :gen_tcp.listen(0, [:binary, active: false, reuseaddr: true])
    {:ok, {_address, port}} = :inet.sockname(socket)
    :gen_tcp.close(socket)
    port
  end

  defp assert_conformance(fixture) do
    result = RuntimeElixir.Workflow.execute(fixture["plan"], fixture["request"])
    expected = fixture["expected"]

    assert result["status"] == expected["status"],
           "#{fixture["name"]}: expected status #{expected["status"]}, got #{result["status"]}: #{inspect(result["body"])}"

    assert result["body"] == expected["body"],
           "#{fixture["name"]}: expected #{inspect(expected["body"])}, got #{inspect(result["body"])}"

    for {name, value} <- Map.get(expected, "headers", %{}) do
      assert header_value(result["headers"], name) == value,
             "#{fixture["name"]}: header #{name} mismatch"
    end

    result
  end

  test "shared conformance fixtures are present" do
    names = Enum.map(fixtures(), & &1["name"])

    assert names == [
             "database-find-embedded-dataset",
             "greeting-happy-path",
             "http-request-failure-502",
             "validation-failure-422"
           ]
  end

  test "conformance: greeting happy path" do
    result = assert_conformance(fixture("greeting-happy-path"))

    assert Enum.map(result["events"], & &1["nodeId"]) == [
             "trigger",
             "validate",
             "transform",
             "response"
           ]
  end

  test "conformance: validation failure 422" do
    result = assert_conformance(fixture("validation-failure-422"))

    assert header_value(result["headers"], "content-type") == "application/json"
    assert result["steps"]["validate"]["error"]["code"] == "VALIDATION_FAILED"
  end

  test "conformance: database find over embedded dataset" do
    result = assert_conformance(fixture("database-find-embedded-dataset"))
    assert result["steps"]["db"]["output"] == [%{"active" => true, "id" => 1, "name" => "Ada"}]
  end

  test "conformance: http-request failure yields structured 502" do
    fixture = fixture("http-request-failure-502")
    result = RuntimeElixir.Workflow.execute(fixture["plan"], fixture["request"])

    assert result["status"] == 502
    assert header_value(result["headers"], "content-type") == "application/json"

    assert result["body"]["error"]["code"] == "HTTP_REQUEST_FAILED"
    assert result["body"]["error"]["message"] == "HTTP request to not-a-url failed"
    # The `detail` string is runtime-specific (fetch vs :httpc), so only the
    # stable contract fields are asserted here.
    assert is_binary(result["body"]["error"]["detail"])
    assert result["steps"]["call"]["error"]["code"] == "HTTP_REQUEST_FAILED"
    refute Map.has_key?(result["steps"]["call"], "output")
  end

  test "safe template evaluation supports dotted paths, indexes and headers" do
    plan = %{
      "method" => "POST",
      "path" => "/t",
      "steps" => [
        %{
          "id" => "first",
          "type" => "transform",
          "config" => %{
            "mapping" => %{
              "name" => "{{body.user.name}}",
              "greeting" => "Hello {{body.user.name}}!",
              "second_item" => "{{body.items[1]}}",
              "missing" => "{{body.unknown}}",
              "token" => "{{headers.X-Token}}",
              "count" => "{{body.count}}"
            }
          },
          "next" => "second"
        },
        %{
          "id" => "second",
          "type" => "transform",
          "config" => %{"mapping" => %{"from_step" => "{{steps.first.output.name}}"}},
          "next" => "response"
        },
        %{
          "id" => "response",
          "type" => "http-response",
          "config" => %{
            "status" => 200,
            "bodyTemplate" => %{
              "first" => "{{steps.first.output}}",
              "second" => "{{steps.second.output}}"
            }
          },
          "next" => nil
        }
      ]
    }

    request = %{
      "method" => "POST",
      "path" => "/t",
      "headers" => %{"x-token" => "abc"},
      "body" => %{"user" => %{"name" => "Ada"}, "items" => ["a", "b"], "count" => 7}
    }

    result = RuntimeElixir.Workflow.execute(plan, request)

    assert result["status"] == 200

    assert result["body"] == %{
             "first" => %{
               "name" => "Ada",
               "greeting" => "Hello Ada!",
               "second_item" => "b",
               "missing" => nil,
               "token" => "abc",
               "count" => 7
             },
             "second" => %{"from_step" => "Ada"}
           }
  end

  test "templates never execute code contained in values" do
    plan = %{
      "steps" => [
        %{
          "id" => "transform",
          "type" => "transform",
          "config" => %{"mapping" => %{"literal" => "{{body.code}}"}},
          "next" => "response"
        },
        %{
          "id" => "response",
          "type" => "http-response",
          "config" => %{"bodyTemplate" => "{{steps.transform.output}}"},
          "next" => nil
        }
      ]
    }

    result = RuntimeElixir.Workflow.execute(plan, %{"body" => %{"code" => "{{ 1 + 1 }}"}})
    assert result["body"]["literal"] == "{{ 1 + 1 }}"
  end

  test "database insert works on a clone and never mutates the plan" do
    plan = %{
      "steps" => [
        %{
          "id" => "db",
          "type" => "database-query",
          "config" => %{
            "table" => "users",
            "operation" => "insert",
            "data" => %{"name" => "{{body.name}}"}
          },
          "next" => "response"
        },
        %{
          "id" => "response",
          "type" => "http-response",
          "config" => %{"bodyTemplate" => "{{steps.db.output}}"},
          "next" => nil
        }
      ],
      "datasets" => %{"users" => [%{"name" => "Ada"}]}
    }

    first = RuntimeElixir.Workflow.execute(plan, %{"body" => %{"name" => "Grace"}})
    second = RuntimeElixir.Workflow.execute(plan, %{"body" => %{"name" => "Lin"}})

    assert first["body"] == %{"name" => "Grace"}
    assert second["body"] == %{"name" => "Lin"}
    assert plan["datasets"] == %{"users" => [%{"name" => "Ada"}]}
  end

  test "database findOne returns only the first matching row" do
    plan = %{
      "steps" => [
        %{
          "id" => "db",
          "type" => "database-query",
          "config" => %{
            "table" => "users",
            "operation" => "findOne",
            "filter" => %{"active" => true}
          },
          "next" => "response"
        },
        %{
          "id" => "response",
          "type" => "http-response",
          "config" => %{"bodyTemplate" => "{{steps.db.output}}"},
          "next" => nil
        }
      ],
      "datasets" => %{
        "users" => [%{"id" => 1, "active" => false}, %{"id" => 2, "active" => true}]
      }
    }

    result = RuntimeElixir.Workflow.execute(plan, %{})
    assert result["body"] == %{"id" => 2, "active" => true}
  end

  test "malformed input never crashes the interpreter" do
    assert %{"status" => 200, "headers" => %{}, "body" => nil} =
             RuntimeElixir.Workflow.execute(nil, nil)

    result =
      RuntimeElixir.Workflow.execute(
        %{"steps" => [%{"id" => "bad", "type" => "does-not-exist", "next" => nil}]},
        %{}
      )

    assert result["status"] == 500
    assert result["body"]["error"]["code"] == "UNKNOWN_NODE_TYPE"
  end

  test "supervision tree starts the runtime children" do
    children = Supervisor.which_children(RuntimeElixir.Supervisor)
    ids = Enum.map(children, fn {id, _pid, _type, _modules} -> id end)

    assert length(children) >= 3
    assert RuntimeElixir.PlanStore in ids
    assert Realtime.EventStream in ids
    assert is_pid(Process.whereis(RuntimeElixir.PlanStore))
    assert is_pid(Process.whereis(Realtime.EventStream))
  end

  test "health endpoint answers over Plug.Test" do
    conn = conn(:get, "/health") |> Runtime.Endpoint.call([])

    assert conn.status == 200
    assert %{"ok" => true, "plans" => _count} = Jason.decode!(conn.resp_body)
  end

  test "POST /execute accepts an inline plan and a planId" do
    fixture = fixture("greeting-happy-path")
    payload = %{"plan" => fixture["plan"], "request" => fixture["request"]}

    conn =
      conn(:post, "/execute", Jason.encode!(payload))
      |> Runtime.Endpoint.call([])

    assert conn.status == 200

    assert %{"status" => 200, "body" => %{"greeting" => "Hello Ada"}} =
             Jason.decode!(conn.resp_body)

    by_id = %{
      "planId" => fixture["plan"]["id"],
      "request" => fixture["request"]
    }

    conn = conn(:post, "/execute", Jason.encode!(by_id)) |> Runtime.Endpoint.call([])
    assert conn.status == 200

    assert %{"status" => 200, "body" => %{"greeting" => "Hello Ada"}} =
             Jason.decode!(conn.resp_body)
  end

  test "POST /execute emits api_studio request stop telemetry" do
    fixture = fixture("greeting-happy-path")
    payload = %{"plan" => fixture["plan"], "request" => fixture["request"]}
    ref = make_ref()

    :telemetry.attach(
      ref,
      [:api_studio, :request, :stop],
      &__MODULE__.handle_event/4,
      {ref, self()}
    )

    on_exit(fn -> :telemetry.detach(ref) end)

    conn = conn(:post, "/execute", Jason.encode!(payload)) |> Runtime.Endpoint.call([])
    assert conn.status == 200

    assert_receive {^ref, %{status: 200}, metadata}, 1_000
    assert metadata.plan_id == "plan-demo-1.0.0"
    assert metadata.endpoint_id == "hello"

    :telemetry.detach(ref)
  end

  test "POST /execute rejects malformed bodies" do
    conn = conn(:post, "/execute", "not json") |> Runtime.Endpoint.call([])
    assert conn.status == 400
    assert Jason.decode!(conn.resp_body)["error"]["code"] == "BAD_REQUEST"
  end

  test "http-request node calls a local HTTP endpoint" do
    port = free_port()
    {:ok, _server} = Plug.Cowboy.http(RuntimeElixirTest.LocalUpstream, [], port: port)
    on_exit(fn -> Plug.Cowboy.shutdown(RuntimeElixirTest.LocalUpstream) end)

    plan = %{
      "steps" => [
        %{
          "id" => "call",
          "type" => "http-request",
          "config" => %{
            "method" => "GET",
            "url" => "http://localhost:#{port}/ok",
            "headers" => %{"x-test" => "yes"}
          },
          "next" => "response"
        },
        %{
          "id" => "response",
          "type" => "http-response",
          "config" => %{"bodyTemplate" => "{{steps.call.output.body}}"},
          "next" => nil
        }
      ]
    }

    result = RuntimeElixir.Workflow.execute(plan, %{})

    assert result["status"] == 200
    assert result["body"] == %{"ok" => true}
    assert result["steps"]["call"]["output"]["status"] == 200
  end

  test "event stream broadcasts and bounds buffered events" do
    assert :ok = Realtime.EventStream.subscribe()

    event = %{"type" => "step", "nodeId" => "trigger"}
    Realtime.EventStream.publish(event)

    assert_receive {:sse_event, ^event}, 1_000
    assert event in Realtime.EventStream.recent()

    Enum.each(1..300, fn index ->
      Realtime.EventStream.publish(%{"type" => "step", "nodeId" => "n#{index}"})
    end)

    assert length(Realtime.EventStream.recent()) == 256

    :ok = Realtime.EventStream.unsubscribe()
  end

  test "event stream consumes control-plane SSE over :httpc" do
    # The local stream closes after one frame; silence the expected
    # reconnect warning so test output stays signal-only.
    capture_log(fn ->
      port = free_port()
      {:ok, _server} = Plug.Cowboy.http(RuntimeElixirTest.LocalSSE, [], port: port)
      on_exit(fn -> Plug.Cowboy.shutdown(RuntimeElixirTest.LocalSSE) end)

      {:ok, pid} =
        GenServer.start(Realtime.EventStream,
          url: "http://localhost:#{port}",
          enabled: true,
          reconnect_ms: 60_000,
          buffer_limit: 2
        )

      :ok = GenServer.call(pid, {:subscribe, self()})
      event = %{"type" => "step", "nodeId" => "remote"}

      assert_receive {:sse_event, ^event}, 3_000
      assert GenServer.call(pid, :recent) == [event]

      GenServer.stop(pid)
    end)
  end
end
