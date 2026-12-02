"use client";

import { useState } from "react";
import { getNodeDefinition } from "api-ir";
import type { ConfigField } from "api-ir";
import { Braces, Settings2, Trash2 } from "lucide-react";
import type { ConnectionRecord } from "@/lib/client";
import type { ValidationIssue } from "@/lib/types.ts";
import type { StudioNode } from "@/lib/ir.ts";
import { Button } from "@/components/ui/button";
import { Empty, Field, JsonEditor, Panel } from "./ui.tsx";

function ConfigInput({
  field,
  value,
  onChange,
  connections,
}: {
  field: ConfigField;
  value: unknown;
  onChange: (value: unknown) => void;
  connections: ConnectionRecord[];
}) {
  if (field.name === "connectionId") {
    const databases = connections.filter((item) => item.type === "database");
    return (
      <select className="select" value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)}>
        <option value="">In-memory dataset</option>
        {databases.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    );
  }
  switch (field.type) {
    case "boolean":
      return (
        <label className="checkbox-field">
          <input
            type="checkbox"
            checked={value === true}
            onChange={(event) => onChange(event.target.checked)}
          />
          <span>{value === true ? "Enabled" : "Disabled"}</span>
        </label>
      );
    case "number":
      return (
        <input
          className="input"
          type="number"
          value={typeof value === "number" ? value : ""}
          onChange={(event) => {
            const parsed = Number(event.target.value);
            onChange(Number.isFinite(parsed) ? parsed : 0);
          }}
        />
      );
    case "object":
    case "array":
      return (
        <JsonEditor
          label={field.name}
          value={value ?? field.default}
          rows={5}
          compact
          onCommit={(next) => {
            const valid =
              field.type === "array" ? Array.isArray(next) : next !== null && typeof next === "object" && !Array.isArray(next);
            if (valid) onChange(next);
          }}
        />
      );
    default:
      return (
        <textarea
          className="input textarea-input"
          rows={field.name === "bodyTemplate" ? 4 : 2}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value)}
          placeholder={String(field.default ?? "")}
        />
      );
  }
}

export function NodeConfigPanel({
  node,
  issues,
  onChange,
  onDelete,
  connections = [],
}: {
  node: StudioNode | null;
  issues: ValidationIssue[];
  onChange: (field: string, value: unknown) => void;
  onDelete: () => void;
  connections?: ConnectionRecord[];
}) {
  const [jsonMode, setJsonMode] = useState(false);

  if (!node) {
    return (
      <Panel title="Node configuration" icon={<Settings2 size={15} />}>
        <Empty>Select a node on the canvas to configure it.</Empty>
      </Panel>
    );
  }

  const definition = getNodeDefinition(node.data.nodeType);
  const nodeIssues = issues.filter((issue) => issue.nodeId === node.id);
  const config = node.data.config ?? {};

  return (
    <Panel
      title="Node configuration"
      icon={<Settings2 size={15} />}
      actions={
        <div className="flex items-center gap-1">
          <Button size="xs" variant={jsonMode ? "default" : "outline"} onClick={() => setJsonMode((value) => !value)}>
            <Braces /> JSON
          </Button>
          <button className="button button-small button-danger" onClick={onDelete} title="Delete node">
            <Trash2 size={13} /> Delete
          </button>
        </div>
      }
    >
      <div className="config-head">
        <strong>{definition?.label ?? node.data.nodeType}</strong>
        <code>{node.id}</code>
      </div>
      <p className="config-description">{definition?.description}</p>

      <div className="ports-summary">
        <span>Inputs: <code>{(definition?.inputs ?? []).join(", ") || "none"}</code></span>
        <span>Outputs: <code>{(definition?.outputs ?? []).join(", ") || "none"}</code></span>
      </div>

      {node.data.nodeType === "database-query" && connections.length > 0 ? (
        <p className="text-[11px] text-muted-foreground">
          Selected connection:{" "}
          <strong>
            {connections.find((item) => item.id === config.connectionId)?.name ?? "In-memory dataset"}
          </strong>
          {" · "}
          {String(connections.find((item) => item.id === config.connectionId)?.config?.driver ?? "sqlite")}
        </p>
      ) : null}

      {node.data.nodeType === "code" ? (
        <p className="text-[11px] text-muted-foreground">
          Available: <code>body</code>, <code>params</code>, <code>headers</code>, <code>steps</code>, <code>datasets</code>. Write <code>return &#123; ... &#125;</code>.
        </p>
      ) : null}

      {jsonMode ? (
        <JsonEditor
          label="Node configuration (JSON)"
          value={config}
          rows={9}
          compact
          onCommit={(next) => {
            if (next && typeof next === "object" && !Array.isArray(next)) {
              for (const [key, value] of Object.entries(next)) onChange(key, value);
            }
          }}
        />
      ) : (
      <div className="config-fields">
        {(definition?.configFields ?? []).map((field) => (
          <Field key={field.name} label={`${field.name}${field.required ? " *" : ""}`} hint={field.description ?? field.type}>
            <ConfigInput
              field={field}
              value={config[field.name] ?? field.default}
              onChange={(value) => onChange(field.name, value)}
              connections={connections}
            />
          </Field>
        ))}
      </div>
      )}

      {nodeIssues.length > 0 ? (
        <ul className="issue-list compact">
          {nodeIssues.map((issue, index) => (
            <li key={`${issue.code}-${index}`} className="issue issue-error">
              <span className="issue-code">{issue.code}</span>
              <span>{issue.message}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Panel>
  );
}
