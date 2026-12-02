defmodule RuntimeElixir.Workflow do
  @moduledoc """
  Deterministic, panic-free interpreter for compiled runtime plans.

  The semantics mirror `packages/api-ir/src/executor.ts`: steps run in array
  order, `next === null` ends the chain, every step stores an `output` or an
  `error` under `steps[nodeId]`, and a stopped chain yields a final HTTP
  response. Templates are interpreted by a small, bounded parser — no code is
  ever evaluated. Malformed plans, requests and failing HTTP calls become
  structured results instead of crashes.
  """

  @json_headers %{"content-type" => "application/json"}
  @expression ~r/\{\{\s*([^{}]+?)\s*\}\}/
  @whole_expression ~r/^\s*\{\{\s*([^{}]+?)\s*\}\}\s*$/
  @request_timeout_ms 5_000

  @doc """
  Executes a compiled plan (a decoded JSON map) for one simulated HTTP request.

  Always returns a map with string keys: `status`, `headers`, `body`, `steps`
  and `events`.
  """
  def execute(plan, request) do
    ctx = create_context(plan, request)

    final =
      try do
        steps = plan |> plan_get("steps") |> list_or_empty()

        Enum.reduce_while(steps, ctx, fn step, acc ->
          cond do
            acc.stopped ->
              {:halt, acc}

            not is_map(step) ->
              {:cont, acc}

            true ->
              acc = run_step(step, plan, acc)
              id = step_id(step)
              record = Map.get(acc.steps, id)
              failed = is_map(record) and Map.has_key?(record, "error")

              event = %{"type" => if(failed, do: "step.error", else: "step"), "nodeId" => id}
              acc = %{acc | events: acc.events ++ [event]}

              if Map.has_key?(step, "next") and is_nil(Map.get(step, "next")) do
                {:halt, %{acc | stopped: true}}
              else
                {:cont, acc}
              end
          end
        end)
      rescue
        error -> fatal(ctx, error)
      catch
        kind, error -> fatal(ctx, {kind, error})
      end

    response = final.response || %{"status" => 200, "headers" => %{}, "body" => nil}

    %{
      "status" => Map.get(response, "status"),
      "headers" => Map.get(response, "headers", %{}),
      "body" => Map.get(response, "body"),
      "steps" => final.steps,
      "events" => final.events
    }
  end

  @doc "Alias kept in sync with the TypeScript entry point name."
  def execute_plan(plan, request), do: execute(plan, request)

  # ------------------------------------------------------------------
  # Context
  # ------------------------------------------------------------------

  defp create_context(plan, request) do
    plan = if is_map(plan), do: plan, else: %{}
    source = if is_map(request), do: request, else: %{}

    headers = source |> plan_get("headers") |> string_map()
    params = source |> plan_get("params") |> string_map()

    method =
      case {plan_get(source, "method"), plan_get(plan, "method")} do
        {value, _} when is_binary(value) and value != "" -> String.upcase(value)
        {_, value} when is_binary(value) and value != "" -> String.upcase(value)
        _ -> "GET"
      end

    path =
      case plan_get(source, "path") do
        value when is_binary(value) and value != "" -> normalize_path(value)
        _ -> plan_get(plan, "path") |> normalize_path()
      end

    datasets =
      case plan_get(plan, "datasets") do
        value when is_map(value) ->
          Map.new(value, fn {table, rows} ->
            {render_scalar(table), if(is_list(rows), do: rows, else: [])}
          end)

        _ ->
          %{}
      end

    %{
      method: method,
      path: path,
      headers: headers,
      body: plan_get(source, "body"),
      params: params,
      steps: %{},
      datasets: datasets,
      events: [],
      response: nil,
      stopped: false
    }
  end

  defp plan_get(map, key) when is_map(map), do: Map.get(map, key)
  defp plan_get(_, _), do: nil

  defp list_or_empty(value) when is_list(value), do: value
  defp list_or_empty(_), do: []

  defp map_or_empty(value) when is_map(value), do: value
  defp map_or_empty(_), do: %{}

  defp string_or(value, _fallback) when is_binary(value), do: value
  defp string_or(_, fallback), do: fallback

  defp normalize_path(value) when is_binary(value) and value != "" do
    with_slash = if String.starts_with?(value, "/"), do: value, else: "/" <> value
    trimmed = String.replace_trailing(with_slash, "/", "")
    if trimmed == "", do: "/", else: trimmed
  end

  defp normalize_path(_), do: "/"

  defp step_id(step) do
    case plan_get(step, "id") do
      value when is_binary(value) -> value
      value -> render_scalar(value)
    end
  end

  defp store_output(ctx, step, output) do
    %{ctx | steps: Map.put(ctx.steps, step_id(step), %{"output" => output})}
  end

  defp store_error(ctx, step, error) do
    %{ctx | steps: Map.put(ctx.steps, step_id(step), %{"error" => error})}
  end

  defp stop_with(ctx, status, error, headers \\ @json_headers) do
    %{
      ctx
      | response: %{"status" => status, "headers" => headers, "body" => %{"error" => error}},
        stopped: true
    }
  end

  defp step_error(code, message), do: %{"code" => code, "message" => message}

  # ------------------------------------------------------------------
  # Safe template grammar
  # ------------------------------------------------------------------

  defp evaluate(value, ctx) when is_binary(value) do
    case Regex.run(@whole_expression, value) do
      [_, expression] ->
        resolve_expression(expression, ctx)

      nil ->
        if String.contains?(value, "{{") do
          Regex.replace(@expression, value, fn _match, expression ->
            expression |> resolve_expression(ctx) |> render_scalar()
          end)
        else
          value
        end
    end
  end

  defp evaluate(value, ctx) when is_list(value), do: Enum.map(value, &evaluate(&1, ctx))

  defp evaluate(value, ctx) when is_map(value) do
    Map.new(value, fn {key, item} -> {key, evaluate(item, ctx)} end)
  end

  defp evaluate(value, _ctx), do: value

  # `a.b[0].c` -> ["a", "b", 0, "c"]. Anything else is rejected wholesale.
  defp tokenize(expression) when is_binary(expression) do
    expression
    |> String.trim()
    |> String.to_charlist()
    |> do_tokenize([])
    |> case do
      :invalid -> nil
      [] -> nil
      tokens -> Enum.reverse(tokens)
    end
  end

  defp tokenize(_), do: nil

  defp do_tokenize([], acc), do: acc

  defp do_tokenize([?\[ | rest], acc) do
    {raw, tail} = Enum.split_while(rest, fn char -> char != ?] end)

    case tail do
      [?] | remaining] ->
        digits = Enum.drop_while(raw, fn char -> char == ?\s end)

        if digits != [] and Enum.all?(digits, fn char -> char >= ?0 and char <= ?9 end) do
          do_tokenize(remaining, [List.to_integer(digits) | acc])
        else
          :invalid
        end

      _ ->
        :invalid
    end
  end

  defp do_tokenize([char | rest], acc) when char == ?. or char in ~c" \t\n\r" do
    do_tokenize(rest, acc)
  end

  defp do_tokenize([char | _] = rest, acc)
       when (char >= ?a and char <= ?z) or (char >= ?A and char <= ?Z) or char == ?_ or char == ?$ do
    {name, tail} = Enum.split_while(rest, &valid_rest?/1)
    do_tokenize(tail, [List.to_string(name) | acc])
  end

  defp do_tokenize(_, _acc), do: :invalid

  defp valid_first?(char),
    do: (char >= ?a and char <= ?z) or (char >= ?A and char <= ?Z) or char == ?_ or char == ?$

  defp valid_rest?(char), do: valid_first?(char) or (char >= ?0 and char <= ?9) or char == ?-

  # Resolves tokens from an arbitrary root. Empty paths resolve to nothing,
  # matching the TypeScript `resolveIn` helper.
  defp resolve_in(value, tokens) when is_list(tokens) and tokens != [],
    do: do_resolve(value, tokens)

  defp resolve_in(_, _), do: nil

  defp do_resolve(value, []), do: value

  defp do_resolve(value, [token | rest]) do
    next =
      cond do
        is_integer(token) and is_list(value) ->
          if(token < length(value), do: Enum.at(value, token), else: nil)

        is_integer(token) and is_binary(value) ->
          String.at(value, token)

        is_binary(token) and is_map(value) ->
          Map.get(value, token)

        true ->
          nil
      end

    do_resolve(next, rest)
  end

  defp resolve_expression(expression, ctx) do
    case tokenize(expression) do
      nil ->
        nil

      [root | rest] ->
        case root do
          "body" -> resolve_in(ctx.body, rest)
          "params" -> resolve_in(ctx.params, rest)
          "headers" -> resolve_headers(ctx.headers, rest)
          "steps" -> resolve_in(ctx.steps, rest)
          "dataset" -> resolve_in(ctx.datasets, rest)
          "datasets" -> resolve_in(ctx.datasets, rest)
          _ -> nil
        end
    end
  end

  defp resolve_headers(headers, [name]) when is_binary(name), do: header_value(headers, name)
  defp resolve_headers(headers, rest), do: resolve_in(headers, rest)

  defp header_value(headers, name) when is_binary(name) do
    wanted = String.downcase(name)

    Enum.find_value(headers, fn {key, value} ->
      if String.downcase(render_scalar(key)) == wanted, do: value, else: nil
    end)
  end

  defp header_value(_, _), do: nil

  defp render_scalar(nil), do: ""
  defp render_scalar(value) when is_binary(value), do: value
  defp render_scalar(value) when is_integer(value), do: Integer.to_string(value)

  defp render_scalar(value) when is_float(value) do
    if value == Float.floor(value) and abs(value) < 1.0e21 do
      Integer.to_string(trunc(value))
    else
      :erlang.float_to_binary(value, [:compact])
    end
  end

  defp render_scalar(value) when is_boolean(value), do: if(value, do: "true", else: "false")

  defp render_scalar(value) when is_map(value) or is_list(value), do: encode_json(value, "")

  defp render_scalar(value), do: render_scalar(to_string(value))

  defp encode_json(value, fallback) do
    case Jason.encode(value) do
      {:ok, encoded} -> encoded
      {:error, _} -> fallback
    end
  end

  defp string_map(value) when is_map(value) do
    Map.new(value, fn {key, item} -> {render_scalar(key), render_scalar(item)} end)
  end

  defp string_map(_), do: %{}

  defp headers_to_map(headers) when is_list(headers) do
    Map.new(headers, fn
      {key, value} -> {header_text(key) |> String.downcase(), header_text(value)}
      other -> {render_scalar(other), ""}
    end)
  end

  defp headers_to_map(_), do: %{}

  # httpc delivers header names/values as Erlang charlists.
  defp header_text(value) when is_list(value), do: to_string(value)
  defp header_text(value), do: render_scalar(value)

  defp string_record(value) when is_map(value) do
    Map.new(value, fn {key, item} -> {render_scalar(key), render_scalar(item)} end)
  end

  defp string_record(_), do: %{}

  defp error_message(error) when is_binary(error), do: error
  defp error_message(error) when is_atom(error), do: inspect(error)

  defp error_message(error) do
    try do
      Exception.message(error)
    rescue
      _ -> inspect(error)
    end
  end

  # ------------------------------------------------------------------
  # Nodes
  # ------------------------------------------------------------------

  defp run_code(step, ctx) do
    config = map_or_empty(plan_get(step, "config"))
    source = Map.get(config, "source", "") || ""
    timeout_ms =
      case Map.get(config, "timeoutMs") || 50 do
        value when is_integer(value) -> min(max(value, 1), 100)
        _ -> 50
      end

    base = Application.get_env(:runtime_elixir, :control_plane_url, "http://localhost:8787")
    token = System.get_env("INTERNAL_API_TOKEN", "")
    payload = %{
      "source" => source,
      "timeoutMs" => timeout_ms,
      "input" => %{
        "body" => ctx.body,
        "params" => ctx.params,
        "headers" => ctx.headers,
        "steps" => ctx.steps,
        "datasets" => ctx.datasets
      }
    }
    request = {
      String.to_charlist(String.trim_trailing(base, "/") <> "/internal/code"),
      [
        {~c"x-api-studio-internal", String.to_charlist(token)},
        {~c"content-type", ~c"application/json"}
      ],
      ~c"application/json",
      Jason.encode!(payload)
    }

    case :httpc.request(:post, request, [{:timeout, timeout_ms + 2000}], body_format: :binary) do
      {:ok, {{_, status, _}, _headers, response_body}} when status >= 200 and status < 300 ->
        case Jason.decode(response_body) do
          {:ok, %{"output" => output}} -> store_output(ctx, step, output)
          _ -> stop_with(store_error(ctx, step, step_error("CODE_ERROR", "Invalid code service response")), 500, step_error("CODE_ERROR", "Invalid code service response"))
        end

      {:ok, {{_, status, _}, _headers, _body}} ->
        error = step_error("CODE_ERROR", "code service returned #{status}")
        stop_with(store_error(ctx, step, error), 500, error)

      {:error, reason} ->
        error = step_error("CODE_UNAVAILABLE", inspect(reason))
        stop_with(store_error(ctx, step, error), 500, error)
    end
  end

  defp run_step(step, plan, ctx) do
    try do
      dispatch(step, plan, ctx)
    rescue
      error -> internal_error(ctx, step, error)
    catch
      kind, error -> internal_error(ctx, step, {kind, error})
    end
  end

  defp dispatch(step, plan, ctx) do
    case plan_get(step, "type") do
      "http-trigger" ->
        run_trigger(step, plan, ctx)

      "validate" ->
        run_validate(step, ctx)

      "transform" ->
        run_transform(step, ctx)

      "database-query" ->
        run_database_query(step, ctx)

      "http-request" ->
        run_http_request(step, ctx)

      "code" ->
        run_code(step, ctx)

      "http-response" ->
        run_http_response(step, ctx)

      other ->
        error = step_error("UNKNOWN_NODE_TYPE", "Unknown node type: #{render_scalar(other)}")
        stop_with(store_error(ctx, step, error), 500, error)
    end
  end

  defp internal_error(ctx, step, error) do
    failure = step_error("INTERNAL_ERROR", error_message(error))
    ctx = store_error(ctx, step, failure)
    if is_nil(ctx.response), do: stop_with(ctx, 500, failure), else: ctx
  end

  defp fatal(ctx, error) do
    failure = step_error("INTERNAL_ERROR", error_message(error))
    if is_nil(ctx.response), do: stop_with(ctx, 500, failure), else: ctx
  end

  defp run_trigger(step, plan, ctx) do
    config = map_or_empty(plan_get(step, "config"))

    expected_method =
      [plan_get(config, "method"), plan_get(plan, "method"), "GET"]
      |> Enum.find(fn value -> is_binary(value) and value != "" end)
      |> String.upcase()

    expected_path =
      [plan_get(config, "path"), plan_get(plan, "path"), "/"]
      |> Enum.find(fn value -> is_binary(value) and value != "" end)
      |> normalize_path()

    cond do
      ctx.path != expected_path ->
        error = step_error("NOT_FOUND", "No endpoint matches #{ctx.method} #{ctx.path}")
        stop_with(store_error(ctx, step, error), 404, error)

      ctx.method != expected_method ->
        error =
          step_error(
            "METHOD_NOT_ALLOWED",
            "#{ctx.method} #{ctx.path} is not allowed; expected #{expected_method}"
          )

        headers = Map.put(@json_headers, "allow", expected_method)
        stop_with(store_error(ctx, step, error), 405, error, headers)

      true ->
        store_output(ctx, step, %{"method" => ctx.method, "path" => ctx.path})
    end
  end

  defp run_validate(step, ctx) do
    config = map_or_empty(plan_get(step, "config"))
    rules = plan_get(config, "rules") |> list_or_empty()

    issues =
      Enum.reduce(rules, [], fn rule, acc ->
        if is_map(rule) do
          field = string_or(plan_get(rule, "field"), "")
          value = resolve_in(ctx.body, tokenize(field) || [])

          cond do
            plan_get(rule, "required") == true and (is_nil(value) or value == "") ->
              acc ++
                [
                  %{
                    "field" => field,
                    "code" => "required",
                    "message" => "#{if(field == "", do: "body", else: field)} is required"
                  }
                ]

            is_nil(value) ->
              acc

            true ->
              acc ++ validate_value(rule, field, value)
          end
        else
          acc
        end
      end)

    if issues != [] do
      error = %{
        "code" => "VALIDATION_FAILED",
        "message" => "Request validation failed",
        "issues" => issues
      }

      stop_with(store_error(ctx, step, error), 422, error)
    else
      store_output(ctx, step, ctx.body)
    end
  end

  defp validate_value(rule, field, value) do
    case plan_get(rule, "type") do
      type when is_binary(type) ->
        if matches_type(value, type) do
          length_issue(rule, field, value) ++ pattern_issue(rule, field, value)
        else
          [%{"field" => field, "code" => "type", "message" => "#{field} must be a #{type}"}]
        end

      _ ->
        length_issue(rule, field, value) ++ pattern_issue(rule, field, value)
    end
  end

  defp matches_type(value, type) do
    case String.downcase(type) do
      "string" -> is_binary(value)
      "number" -> is_integer(value) or is_float(value)
      "integer" -> is_integer(value)
      "boolean" -> is_boolean(value)
      "object" -> is_map(value)
      "array" -> is_list(value)
      _ -> true
    end
  end

  defp length_issue(rule, field, value) do
    minimum = plan_get(rule, "minLength")

    if number?(minimum) do
      case value_length(value) do
        {:ok, length} when length < minimum ->
          [
            %{
              "field" => field,
              "code" => "minLength",
              "message" => "#{field} must have at least #{render_scalar(minimum)} characters"
            }
          ]

        _ ->
          []
      end
    else
      []
    end
  end

  defp value_length(value) when is_binary(value), do: {:ok, String.length(value)}
  defp value_length(value) when is_list(value), do: {:ok, length(value)}
  defp value_length(_), do: :error

  defp number?(value), do: is_integer(value) or is_float(value)

  defp pattern_issue(rule, field, value) do
    case plan_get(rule, "pattern") do
      pattern when is_binary(pattern) ->
        case Regex.compile(pattern) do
          {:ok, regex} ->
            if Regex.match?(regex, render_scalar(value)) do
              []
            else
              [
                %{
                  "field" => field,
                  "code" => "pattern",
                  "message" => "#{field} does not match #{pattern}"
                }
              ]
            end

          {:error, _} ->
            [
              %{
                "field" => field,
                "code" => "invalidPattern",
                "message" => "#{field} has an invalid pattern rule"
              }
            ]
        end

      _ ->
        []
    end
  end

  defp run_transform(step, ctx) do
    config = map_or_empty(plan_get(step, "config"))
    mapping = map_or_empty(plan_get(config, "mapping"))
    store_output(ctx, step, evaluate(mapping, ctx))
  end

  defp run_database_query(step, ctx) do
    config = map_or_empty(plan_get(step, "config"))
    table = string_or(plan_get(config, "table"), "")
    raw_operation = string_or(plan_get(config, "operation"), "find")
    operation = String.downcase(raw_operation)

    datasets =
      case Map.get(ctx.datasets, table) do
        rows when is_list(rows) -> ctx.datasets
        _ -> Map.put(ctx.datasets, table, [])
      end

    ctx = %{ctx | datasets: datasets}

    cond do
      operation == "insert" ->
        row = plan_get(config, "data") |> map_or_empty() |> evaluate(ctx)
        rows = Map.fetch!(ctx.datasets, table)
        store_output(%{ctx | datasets: Map.put(ctx.datasets, table, rows ++ [row])}, step, row)

      operation == "find" or operation == "findone" ->
        filter = plan_get(config, "filter") |> map_or_empty() |> evaluate(ctx)
        rows = Map.fetch!(ctx.datasets, table)
        matches = Enum.filter(rows, &row_matches?(&1, filter))
        output = if operation == "findone", do: List.first(matches), else: matches
        store_output(ctx, step, output)

      true ->
        error =
          step_error(
            "UNSUPPORTED_OPERATION",
            "Unsupported database operation: #{render_scalar(plan_get(config, "operation"))}"
          )

        stop_with(store_error(ctx, step, error), 500, error)
    end
  end

  defp row_matches?(row, filter) do
    if is_map(filter) do
      Enum.all?(filter, fn {key, expected} ->
        resolve_in(row, tokenize(key) || []) === expected
      end)
    else
      true
    end
  end

  defp run_http_request(step, ctx) do
    config = map_or_empty(plan_get(step, "config"))
    method = string_or(plan_get(config, "method"), "GET") |> String.upcase()
    url = plan_get(config, "url") |> evaluate(ctx) |> render_scalar()
    headers = plan_get(config, "headers") |> evaluate(ctx) |> string_record()

    raw_body =
      if Map.has_key?(config, "bodyTemplate") do
        plan_get(config, "bodyTemplate") |> evaluate(ctx)
      else
        nil
      end

    {body, headers} = http_body(method, raw_body, headers)

    # httpc requires header *names* as Erlang charlists (lists of bytes).
    headers_list = Enum.map(headers, fn {name, value} -> {String.to_charlist(name), value} end)

    case http_method(method) do
      nil ->
        fail_http(step, ctx, url, "Invalid HTTP method: #{method}", nil)

      verb ->
        request = {url, headers_list}

        options = [
          timeout: @request_timeout_ms,
          connect_timeout: @request_timeout_ms
        ]

        result =
          try do
            case body do
              nil ->
                :httpc.request(verb, request, options, body_format: :binary)

              payload ->
                :httpc.request(verb, {url, headers_list, "application/json", payload}, options,
                  body_format: :binary
                )
            end
          rescue
            error -> {:error, error_message(error)}
          catch
            kind, error -> {:error, error_message({kind, error})}
          end

        case result do
          {:ok, {{_version, status, _reason}, response_headers, payload}} ->
            parsed = parse_body(payload)
            headers_map = headers_to_map(response_headers)

            if status >= 200 and status < 300 do
              store_output(ctx, step, %{
                "status" => status,
                "headers" => headers_map,
                "body" => parsed
              })
            else
              error = %{
                "code" => "HTTP_REQUEST_FAILED",
                "message" => "HTTP request to #{url} returned #{status}",
                "status" => status,
                "body" => parsed
              }

              stop_with(store_error(ctx, step, error), 502, error)
            end

          {:error, reason} ->
            fail_http(step, ctx, url, "HTTP request to #{url} failed", error_message(reason))
        end
    end
  end

  defp fail_http(step, ctx, _url, message, detail) do
    error =
      if is_nil(detail) do
        step_error("HTTP_REQUEST_FAILED", message)
      else
        %{"code" => "HTTP_REQUEST_FAILED", "message" => message, "detail" => detail}
      end

    stop_with(store_error(ctx, step, error), 502, error)
  end

  defp http_body(method, raw_body, headers) do
    if not is_nil(raw_body) and raw_body != "" and method not in ["GET", "HEAD"] do
      case raw_body do
        value when is_binary(value) ->
          {value, headers}

        value ->
          encoded = encode_json(value, "{}")

          headers =
            if Enum.any?(headers, fn {key, _} -> String.downcase(key) == "content-type" end) do
              headers
            else
              Map.put(headers, "content-type", "application/json")
            end

          {encoded, headers}
      end
    else
      {nil, headers}
    end
  end

  defp http_method(method) do
    case String.downcase(method) do
      "get" -> :get
      "post" -> :post
      "put" -> :put
      "delete" -> :delete
      "patch" -> :patch
      "head" -> :head
      "options" -> :options
      "trace" -> :trace
      _ -> nil
    end
  end

  defp parse_body(payload) when is_binary(payload) do
    cond do
      payload == "" ->
        ""

      String.starts_with?(payload, "{") or String.starts_with?(payload, "[") ->
        case Jason.decode(payload) do
          {:ok, value} -> value
          {:error, _} -> payload
        end

      true ->
        payload
    end
  end

  defp parse_body(payload), do: payload

  defp run_http_response(step, ctx) do
    config = map_or_empty(plan_get(step, "config"))

    raw_status =
      case Map.fetch(config, "status") do
        {:ok, value} -> evaluate(value, ctx)
        :error -> 200
      end

    status = response_status(raw_status)
    headers = plan_get(config, "headers") |> evaluate(ctx) |> string_record()

    body =
      case plan_get(config, "bodyTemplate") |> evaluate(ctx) do
        nil -> ""
        value -> value
      end

    output = %{"status" => status, "headers" => headers, "body" => body}

    %{
      ctx
      | steps: Map.put(ctx.steps, step_id(step), %{"output" => output}),
        response: %{"status" => status, "headers" => headers, "body" => body},
        stopped: true
    }
  end

  defp response_status(value) when is_integer(value) and value >= 100 and value <= 599, do: value

  defp response_status(value) when is_float(value) do
    if value == Float.floor(value), do: response_status(trunc(value)), else: 500
  end

  defp response_status(value) when is_binary(value) do
    case Integer.parse(String.trim(value)) do
      {status, ""} -> response_status(status)
      _ -> 500
    end
  end

  defp response_status(_), do: 500
end
