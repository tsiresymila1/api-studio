"use client";

import { useEffect, useState } from "react";
import { CircleAlert, CirclePlay, FlaskConical, LoaderCircle, Rocket } from "lucide-react";
import { Button } from "@/components/ui/button";
import { client, failureMessage } from "@/lib/client.ts";
import type { ExecutionResult, StudioEndpoint } from "@/lib/types.ts";
import { Field, JsonEditor, Notice, Panel } from "./ui.tsx";

export function TestRunner({
  apiId,
  endpoint,
  environment,
  runSignal = 0,
  onPublish,
}: {
  apiId: string | null;
  endpoint: StudioEndpoint | null;
  environment: string;
  runSignal?: number;
  onPublish?: () => void;
}) {
  const [method, setMethod] = useState("POST");
  const [path, setPath] = useState("/hello");
  const [headers, setHeaders] = useState<Record<string, string>>({ "content-type": "application/json" });
  const [params, setParams] = useState<Record<string, string>>({});
  const [body, setBody] = useState<unknown>({ name: "Ada" });
  const [result, setResult] = useState<ExecutionResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<"draft" | "live">("draft");

  useEffect(() => {
    if (!endpoint) return;
    setMethod(endpoint.method);
    setPath(endpoint.path);
    setResult(null);
  }, [endpoint?.id, endpoint?.method, endpoint?.path]);

  const run = async () => {
    if (!apiId) {
      setError("Select an API first.");
      return;
    }
    setBusy(true);
    setError("");
    setResult(null);
    const input = { method, path, headers, params, body, environment };
    const response = target === "draft"
      ? await client.apis.testExecute(apiId, { ...input, endpointId: endpoint?.id })
      : await client.apis.execute(apiId, input);
    setBusy(false);
    if (response.ok) setResult(response.data);
    else setError(failureMessage(response.error));
  };

  useEffect(() => {
    if (runSignal > 0) void run();
    // runSignal is the trigger; the latest values are captured by this render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runSignal]);

  return (
    <Panel
      title="Test runner"
      icon={<FlaskConical size={15} />}
      actions={
        <button className="button button-small button-primary" disabled={!apiId || busy} onClick={() => void run()}>
          {busy ? <LoaderCircle size={13} className="spin" /> : <CirclePlay size={13} />}
          {busy ? "Running…" : "Send request"}
        </button>
      }
    >
      <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-1">
        <Button size="xs" variant={target === "draft" ? "default" : "ghost"} onClick={() => setTarget("draft")}>
          Draft
        </Button>
        <Button size="xs" variant={target === "live" ? "default" : "ghost"} onClick={() => setTarget("live")}>
          Live
        </Button>
        <span className="text-[10px] text-muted-foreground">
          {target === "draft"
            ? "Runs the current draft (autosaved)."
            : `Runs the published version in ${environment}.`}
        </span>
      </div>

      <div className="form-row">
        <Field label="Method">
          <select className="select" value={method} onChange={(event) => setMethod(event.target.value)}>
            {["GET", "POST", "PUT", "PATCH", "DELETE"].map((entry) => <option key={entry}>{entry}</option>)}
          </select>
        </Field>
        <Field label="Path">
          <input className="input" value={path} onChange={(event) => setPath(event.target.value)} />
        </Field>
      </div>
      <div className="test-editors">
        <JsonEditor label="Headers" value={headers} rows={3} compact onCommit={(value) => {
          if (value && typeof value === "object" && !Array.isArray(value)) setHeaders(value as Record<string, string>);
          else setError("Headers must be a JSON object.");
        }} />
        <JsonEditor label="Query parameters" value={params} rows={3} compact onCommit={(value) => {
          if (value && typeof value === "object" && !Array.isArray(value)) setParams(value as Record<string, string>);
          else setError("Parameters must be a JSON object.");
        }} />
        <JsonEditor label="Request body" value={body} rows={5} compact onCommit={setBody} />
      </div>

      {/no published version|NOT_PUBLISHED/i.test(error) ? (
        <div className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          <p className="flex items-center gap-2 text-sm font-medium">
            <CircleAlert className="size-4" /> This API has no live version in {environment}
          </p>
          <p className="text-xs">Publish the current draft first, then send the request again.</p>
          {onPublish ? (
            <Button size="sm" className="self-start" onClick={onPublish}>
              <Rocket /> Publish API
            </Button>
          ) : null}
        </div>
      ) : (
        <Notice tone="error">{error}</Notice>
      )}

      {result ? (
        <div className="test-result">
          <div className={`result-status status-${Math.floor(result.status / 100)}xx`}>
            <strong>{result.status}</strong>
            <span>{target === "draft" ? "draft" : "live"} · {environment}</span>
          </div>
          <JsonEditor label="Response headers" value={result.headers} rows={3} compact onCommit={() => {}} readOnly />
          <JsonEditor label="Response body" value={result.body} rows={7} compact onCommit={() => {}} readOnly />

          <div className="result-section-title">Node steps</div>
          {Object.keys(result.steps).length === 0 ? <p className="muted small">No steps were recorded.</p> : null}
          <ul className="step-list">
            {Object.entries(result.steps).map(([nodeId, value]) => {
              const failed = typeof value === "object" && value !== null && "error" in value;
              return (
                <li key={nodeId} className={`step ${failed ? "step-failed" : ""}`}>
                  <code>{nodeId}</code>
                  <span>{failed ? "error" : "ok"}</span>
                  <pre>{JSON.stringify(value, null, 2)}</pre>
                </li>
              );
            })}
          </ul>

          <div className="result-section-title">Execution events</div>
          <ul className="event-list compact">
            {result.events.map((event, index) => (
              <li key={`${event.nodeId}-${event.type}-${index}`}>
                <code>{event.type}</code><span>{event.nodeId}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Panel>
  );
}
