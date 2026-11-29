defmodule Realtime.EventStream do
  @moduledoc """
  Consumes the control plane's SSE stream (`CONTROL_PLANE_URL/events`) with
  `:httpc`, keeps a bounded history and broadcasts events to local SSE
  subscribers.

  The consumer reconnects automatically after a disconnect or an error. In the
  test environment it is disabled so no test ever touches the network.
  """

  use GenServer

  require Logger

  @buffer_limit 256
  @reconnect_ms 1_000

  @doc "Starts the stream under the application supervisor."
  def start_link(opts \\ []) do
    GenServer.start_link(__MODULE__, opts, name: __MODULE__)
  end

  @doc "Publishes a local event to the buffer and all current subscribers."
  def publish(event) when is_map(event) do
    if Process.whereis(__MODULE__) do
      GenServer.cast(__MODULE__, {:publish, event})
    else
      :ok
    end
  end

  def publish(_event), do: :ok

  @doc "Subscribes the calling process to `{:sse_event, event}` messages."
  def subscribe do
    GenServer.call(__MODULE__, {:subscribe, self()})
  end

  @doc "Removes the calling process from the subscriber set."
  def unsubscribe do
    GenServer.call(__MODULE__, {:unsubscribe, self()})
  end

  @doc "Returns the bounded event history in chronological order."
  def recent do
    GenServer.call(__MODULE__, :recent)
  end

  @impl true
  def init(opts) do
    enabled =
      Keyword.get(opts, :enabled, Application.get_env(:runtime_elixir, :sse_enabled, true))

    base =
      opts
      |> Keyword.get(
        :url,
        Application.get_env(:runtime_elixir, :control_plane_url, "http://localhost:8787")
      )
      |> to_string()
      |> String.trim_trailing("/")

    state = %{
      url: base <> "/events",
      enabled: enabled,
      buffer: [],
      limit: Keyword.get(opts, :buffer_limit, @buffer_limit),
      subscribers: %{},
      request_ref: nil,
      frame: "",
      reconnect_ms: Keyword.get(opts, :reconnect_ms, @reconnect_ms)
    }

    if enabled, do: send(self(), :connect)
    {:ok, state}
  end

  @impl true
  def handle_call({:subscribe, pid}, _from, state) do
    case Map.fetch(state.subscribers, pid) do
      {:ok, _ref} ->
        {:reply, :ok, state}

      :error ->
        ref = Process.monitor(pid)
        {:reply, :ok, %{state | subscribers: Map.put(state.subscribers, pid, ref)}}
    end
  end

  def handle_call({:unsubscribe, pid}, _from, state) do
    case Map.pop(state.subscribers, pid) do
      {nil, subscribers} ->
        {:reply, :ok, %{state | subscribers: subscribers}}

      {ref, subscribers} ->
        Process.demonitor(ref, [:flush])
        {:reply, :ok, %{state | subscribers: subscribers}}
    end
  end

  def handle_call(:recent, _from, state) do
    {:reply, Enum.reverse(state.buffer), state}
  end

  @impl true
  def handle_cast({:publish, event}, state) do
    {:noreply, broadcast(event, state)}
  end

  @impl true
  def handle_info({:DOWN, ref, :process, pid, _reason}, state) do
    case Map.fetch(state.subscribers, pid) do
      {:ok, ^ref} -> {:noreply, %{state | subscribers: Map.delete(state.subscribers, pid)}}
      _ -> {:noreply, state}
    end
  end

  def handle_info(:connect, state) do
    if state.enabled and is_nil(state.request_ref) do
      request = {state.url, [{~c"accept", "text/event-stream"}]}
      # SSE streams are long-lived: only the TCP connect is time-boxed.
      http_options = [timeout: :infinity, connect_timeout: 5_000]
      options = [sync: false, stream: :self]

      case :httpc.request(:get, request, http_options, options) do
        {:ok, ref} -> {:noreply, %{state | request_ref: ref, frame: ""}}
        {:error, reason} -> {:noreply, reconnect(state, reason)}
      end
    else
      {:noreply, state}
    end
  end

  def handle_info({:http, {ref, :stream_start, _headers}}, state) when ref == state.request_ref do
    {:noreply, %{state | frame: ""}}
  end

  def handle_info({:http, {ref, :stream, data}}, state) when ref == state.request_ref do
    {events, rest} = (state.frame <> to_string(data)) |> parse_frames()
    state = Enum.reduce(events, state, &broadcast/2)
    {:noreply, %{state | frame: rest}}
  end

  def handle_info({:http, {ref, :stream_end, _headers}}, state) when ref == state.request_ref do
    {:noreply, reconnect(%{state | request_ref: nil, frame: ""}, :stream_end)}
  end

  def handle_info({:http, {ref, {:error, reason}}}, state) when ref == state.request_ref do
    {:noreply, reconnect(%{state | request_ref: nil, frame: ""}, reason)}
  end

  def handle_info({:http, {_ref, _message}}, state), do: {:noreply, state}

  @impl true
  def terminate(_reason, state) do
    if is_reference(state.request_ref) do
      :httpc.cancel_request(state.request_ref)
    end

    :ok
  end

  defp broadcast(event, state) do
    Enum.each(state.subscribers, fn {pid, _ref} -> send(pid, {:sse_event, event}) end)
    %{state | buffer: Enum.take([event | state.buffer], state.limit)}
  end

  defp reconnect(state, reason) do
    Logger.warning("control-plane SSE stream closed (#{inspect(reason)}); reconnecting")
    Process.send_after(self(), :connect, state.reconnect_ms)
    %{state | request_ref: nil, frame: ""}
  end

  # Splits complete SSE frames (blank-line delimited) from a partial tail.
  defp parse_frames(frame) do
    frame = String.replace(frame, "\r\n", "\n")

    case String.split(frame, "\n\n", parts: 2) do
      [complete, rest] ->
        {events, remaining} = parse_frames(rest)
        {List.wrap(decode_frame(complete)) ++ events, remaining}

      [remaining] ->
        {[], remaining}
    end
  end

  defp decode_frame(frame) do
    data =
      frame
      |> String.split("\n")
      |> Enum.filter(&String.starts_with?(&1, "data:"))
      |> Enum.map(&String.trim(String.replace_prefix(&1, "data:", "")))
      |> Enum.join("\n")

    if data == "" do
      nil
    else
      case Jason.decode(data) do
        {:ok, event} when is_map(event) -> event
        _ -> %{"type" => "control-plane", "data" => data}
      end
    end
  end
end
