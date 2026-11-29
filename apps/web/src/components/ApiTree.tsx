"use client";

import { useState, type FormEvent } from "react";
import {
  FileCode2,
  Plus,
  Route,
  Trash2,
} from "lucide-react";
import { client, failureMessage } from "@/lib/client.ts";
import { createDefaultWorkflow } from "@/lib/ir.ts";
import type { HttpMethod, ValidationIssue } from "api-ir";
import type { StudioApi, StudioEndpoint } from "@/lib/types.ts";
import { Field, Notice } from "./ui.tsx";
import { useConfirm } from "./confirm-dialog";

const METHODS: HttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];

function newId(prefix: string): string {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${suffix}`;
}

export function ApiTree({
  apis,
  api,
  apiId,
  endpointId,
  workspaceId,
  projectId,
  onSelectApi,
  onSelectEndpoint,
  onApisChanged,
  onSaveApi,
}: {
  apis: StudioApi[];
  api: StudioApi | null;
  apiId: string | null;
  endpointId: string | null;
  workspaceId: string | null;
  projectId: string | null;
  onSelectApi: (id: string) => void;
  onSelectEndpoint: (id: string) => void;
  onApisChanged: () => void;
  onSaveApi: (definition: StudioApi) => Promise<boolean>;
}) {
  const confirm = useConfirm();
  const [creatingApi, setCreatingApi] = useState(false);
  const [creatingEndpoint, setCreatingEndpoint] = useState(false);
  const [apiName, setApiName] = useState("");
  const [apiDescription, setApiDescription] = useState("");
  const [endpointName, setEndpointName] = useState("");
  const [endpointMethod, setEndpointMethod] = useState<HttpMethod>("POST");
  const [endpointPath, setEndpointPath] = useState("/hello");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const createApi = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId || !projectId) return;
    setBusy(true);
    setError("");
    const definition: StudioApi = {
      id: newId("api"),
      name: apiName.trim(),
      description: apiDescription.trim() || undefined,
      version: "1.0.0",
      basePath: "/",
      endpoints: [],
    };
    // A valid API needs at least one endpoint, so create it with a starter route.
    definition.endpoints.push(makeEndpoint("Hello", "POST", "/hello"));
    const result = await client.apis.create(definition, workspaceId, projectId);
    setBusy(false);
    if (result.ok) {
      setApiName("");
      setApiDescription("");
      setCreatingApi(false);
      onApisChanged();
      onSelectApi(result.data.id);
    } else setError(failureMessage(result.error));
  };

  const createEndpoint = async (event: FormEvent) => {
    event.preventDefault();
    if (!api) return;
    const path = endpointPath.trim().startsWith("/") ? endpointPath.trim() : `/${endpointPath.trim()}`;
    const updated: StudioApi = {
      ...api,
      endpoints: [...api.endpoints, makeEndpoint(endpointName.trim() || "Endpoint", endpointMethod, path)],
    };
    setBusy(true);
    const saved = await onSaveApi(updated);
    setBusy(false);
    if (saved) {
      setEndpointName("");
      setEndpointPath("/hello");
      setCreatingEndpoint(false);
      onSelectEndpoint(updated.endpoints[updated.endpoints.length - 1]!.id);
    }
  };

  const deleteApi = async (id: string) => {
    if (!(await confirm({
      title: "Delete this API?",
      description: "The draft, endpoints and workflow will be removed. Published versions remain in history.",
      confirmLabel: "Delete API",
      destructive: true,
    }))) return;
    setError("");
    const result = await client.apis.remove(id);
    if (!result.ok) {
      setError(failureMessage(result.error));
      return;
    }
    onApisChanged();
  };

  const deleteEndpoint = async (id: string) => {
    if (!api || !(await confirm({
      title: "Delete this endpoint?",
      description: "The route and its workflow will be removed from the draft.",
      confirmLabel: "Delete endpoint",
      destructive: true,
    }))) return;
    const saved = await onSaveApi({
      ...api,
      endpoints: api.endpoints.filter((endpoint) => endpoint.id !== id),
    });
    if (saved) onApisChanged();
  };

  return (
    <div className="api-tree">
      <div className="tree-heading">
        <span className="sidebar-heading">APIs</span>
        <button
          className="icon-button"
          title="New API"
          aria-label="New API"
          disabled={!workspaceId || !projectId}
          onClick={() => setCreatingApi((value) => !value)}
        >
          <Plus size={15} />
        </button>
      </div>

      {creatingApi ? (
        <form className="inline-form tree-form" onSubmit={createApi}>
          <Field label="API name">
            <input className="input" value={apiName} onChange={(event) => setApiName(event.target.value)} placeholder="Orders API" required autoFocus />
          </Field>
          <Field label="Description">
            <input className="input" value={apiDescription} onChange={(event) => setApiDescription(event.target.value)} placeholder="Optional" />
          </Field>
          <button className="button button-small button-primary" type="submit" disabled={busy}>
            {busy ? "Creating…" : "Create API"}
          </button>
        </form>
      ) : null}

      {apis.length === 0 && !creatingApi ? (
        <div className="tree-empty">No APIs in this project yet.</div>
      ) : null}

      {apis.map((entry) => (
        <div key={entry.id} className="tree-api">
          <div className={`tree-row tree-api-row ${entry.id === apiId ? "active" : ""}`}>
            <button className="tree-label" onClick={() => onSelectApi(entry.id)}>
              <FileCode2 size={14} />
              <span className="truncate">{entry.name}</span>
              <span className="tree-version">v{entry.version}</span>
            </button>
            <button
              className="icon-button icon-button-danger"
              title="Delete API"
              aria-label={`Delete ${entry.name}`}
              onClick={() => deleteApi(entry.id)}
            >
              <Trash2 size={13} />
            </button>
          </div>

          {entry.id === apiId ? (
            <div className="tree-children">
              {entry.endpoints.map((endpoint) => (
                <div
                  key={endpoint.id}
                  className={`tree-row tree-endpoint ${endpoint.id === endpointId ? "active" : ""}`}
                >
                  <button className="tree-label" onClick={() => onSelectEndpoint(endpoint.id)}>
                    <Route size={13} />
                    <span className={`method method-${endpoint.method.toLowerCase()}`}>{endpoint.method}</span>
                    <span className="truncate">{endpoint.path}</span>
                  </button>
                  <button
                    className="icon-button icon-button-danger"
                    title="Delete endpoint"
                    aria-label={`Delete ${endpoint.name}`}
                    onClick={() => deleteEndpoint(endpoint.id)}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}

              <button
                className="tree-add"
                onClick={() => setCreatingEndpoint((value) => !value)}
              >
                <Plus size={13} /> Add endpoint
              </button>
              {creatingEndpoint ? (
                <form className="inline-form tree-form" onSubmit={createEndpoint}>
                  <Field label="Name">
                    <input className="input" value={endpointName} onChange={(event) => setEndpointName(event.target.value)} placeholder="Get user" required autoFocus />
                  </Field>
                  <div className="form-row">
                    <Field label="Method">
                      <select className="select" value={endpointMethod} onChange={(event) => setEndpointMethod(event.target.value as HttpMethod)}>
                        {METHODS.map((method) => <option key={method} value={method}>{method}</option>)}
                      </select>
                    </Field>
                    <Field label="Path">
                      <input className="input" value={endpointPath} onChange={(event) => setEndpointPath(event.target.value)} required />
                    </Field>
                  </div>
                  <button className="button button-small button-primary" type="submit" disabled={busy}>
                    {busy ? "Saving…" : "Create endpoint"}
                  </button>
                </form>
              ) : null}
            </div>
          ) : null}
        </div>
      ))}

      <Notice tone="error">{error}</Notice>
    </div>
  );
}

function makeEndpoint(name: string, method: HttpMethod, path: string): StudioEndpoint {
  return {
    id: newId("ep"),
    name,
    method,
    path,
    workflow: createDefaultWorkflow(method, path),
    summary: name,
    request: { parameters: [], bodySchema: { type: "object", properties: {} } },
    responses: { "200": { description: "OK", schema: { type: "object" } } },
  };
}

export type { ValidationIssue };
