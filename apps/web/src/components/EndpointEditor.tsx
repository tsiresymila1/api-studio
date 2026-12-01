"use client";

import { useState } from "react";
import { Braces, Route } from "lucide-react";
import type { HttpMethod } from "api-ir";
import type { ParameterDefinition, RequestDefinition, ResponseMap, StudioEndpoint } from "@/lib/types.ts";
import { Empty, Field, JsonEditor, Notice, Panel } from "./ui.tsx";

const METHODS: HttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];

export function EndpointEditor({
  endpoint,
  onChange,
  onDirty,
}: {
  endpoint: StudioEndpoint | null;
  onChange: (patch: Partial<StudioEndpoint>) => void;
  onDirty: () => void;
}) {
  const [error, setError] = useState("");

  if (!endpoint) {
    return (
      <Panel title="Endpoint" icon={<Route size={15} />}>
        <Empty>Select or create an endpoint to edit its contract.</Empty>
      </Panel>
    );
  }

  const request: RequestDefinition = endpoint.request ?? {};

  const commitRequest = (patch: Partial<RequestDefinition>) => {
    onChange({ request: { ...request, ...patch } });
    onDirty();
  };

  return (
    <Panel
      title="Endpoint contract"
      icon={<Route size={15} />}
      actions={<span className="endpoint-id">{endpoint.id}</span>}
    >
      <div className="form-grid">
        <Field label="Name">
          <input
            className="input"
            value={endpoint.name}
            onChange={(event) => { onChange({ name: event.target.value }); onDirty(); }}
          />
        </Field>
        <Field label="Method">
          <select
            className="select"
            value={endpoint.method}
            onChange={(event) => { onChange({ method: event.target.value as HttpMethod }); onDirty(); }}
          >
            {METHODS.map((method) => <option key={method} value={method}>{method}</option>)}
          </select>
        </Field>
        <Field label="Path">
          <input
            className="input"
            value={endpoint.path}
            onChange={(event) => { onChange({ path: event.target.value }); onDirty(); }}
            placeholder="/hello"
          />
        </Field>
        <Field label="Tags" hint="Comma separated.">
          <input
            className="input"
            value={(endpoint.tags ?? []).join(", ")}
            onChange={(event) => {
              const tags = event.target.value.split(",").map((tag) => tag.trim()).filter(Boolean);
              onChange({ tags });
              onDirty();
            }}
            placeholder="users, public"
          />
        </Field>
        <Field label="Cache TTL (seconds)" hint="0 disables caching.">
          <input
            className="input"
            type="number"
            min={0}
            value={endpoint.cacheTtlSeconds ?? 0}
            onChange={(event) => { onChange({ cacheTtlSeconds: Number(event.target.value) || 0 }); onDirty(); }}
          />
        </Field>
        <Field label="Quota per minute" hint="0 disables the per-key quota.">
          <input
            className="input"
            type="number"
            min={0}
            value={endpoint.quotaPerMinute ?? 0}
            onChange={(event) => { onChange({ quotaPerMinute: Number(event.target.value) || 0 }); onDirty(); }}
          />
        </Field>
        <Field label="Summary">
          <input
            className="input"
            value={endpoint.summary ?? ""}
            onChange={(event) => { onChange({ summary: event.target.value }); onDirty(); }}
          />
        </Field>
        <Field label="Description">
          <input
            className="input"
            value={endpoint.description ?? ""}
            onChange={(event) => { onChange({ description: event.target.value }); onDirty(); }}
          />
        </Field>
      </div>

      <div className="schema-grid">
        <JsonEditor
          label="Request parameters"
          value={request.parameters ?? []}
          rows={6}
          compact
          placeholder='[{"name":"q","in":"query","schema":{"type":"string"}}]'
          onCommit={(value) => {
            if (!Array.isArray(value)) {
              setError("Request parameters must be an array.");
              return;
            }
            setError("");
            commitRequest({ parameters: value as ParameterDefinition[] });
          }}
        />
        <JsonEditor
          label="Required consumer scopes"
          value={endpoint.scopes ?? []}
          rows={3}
          compact
          placeholder='["read:users"]'
          onCommit={(value) => {
            if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
              setError("Scopes must be an array of strings.");
              return;
            }
            setError("");
            onChange({ scopes: value as string[] });
            onDirty();
          }}
        />
        <JsonEditor
          label="Request body schema (JSON Schema)"
          value={request.bodySchema ?? { type: "object", properties: {} }}
          rows={7}
          compact
          placeholder='{"type":"object","properties":{"name":{"type":"string"}}}'
          onCommit={(value) => {
            if (value === null || typeof value !== "object" || Array.isArray(value)) {
              setError("Body schema must be a JSON object.");
              return;
            }
            setError("");
            commitRequest({ bodySchema: value as Record<string, unknown> });
          }}
        />
        <JsonEditor
          label="Response schemas (by status code)"
          value={endpoint.responses ?? { "200": { description: "OK" } }}
          rows={7}
          compact
          placeholder='{"200":{"description":"OK","schema":{"type":"object"}}}'
          onCommit={(value) => {
            if (value === null || typeof value !== "object" || Array.isArray(value)) {
              setError("Responses must be an object keyed by status code.");
              return;
            }
            setError("");
            onChange({ responses: value as ResponseMap });
            onDirty();
          }}
        />
      </div>

      <div className="schema-help">
        <Braces size={13} />
        <span>Request and response schemas feed the generated OpenAPI document. The workflow trigger mirrors the method and path above.</span>
      </div>
      <Notice tone="error">{error}</Notice>
    </Panel>
  );
}
