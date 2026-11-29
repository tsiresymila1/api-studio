"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Archive,
  CloudUpload,
  History,
  LoaderCircle,
  PenLine,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldOff,
} from "lucide-react";
import { client, failureMessage, type Result } from "@/lib/client.ts";
import type { Environment, StudioApi, VersionSummary } from "@/lib/types.ts";
import { Notice, Panel } from "./ui.tsx";
import { useConfirm } from "./confirm-dialog";

export function PublishPanel({
  api,
  endpointId,
  environment,
  environments,
  onPublished,
  onVersionChanged,
}: {
  api: StudioApi | null;
  endpointId: string | null;
  environment: string;
  environments: Environment[];
  onPublished: (version: string) => void;
  onVersionChanged?: () => void;
}) {
  const confirm = useConfirm();
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [targets, setTargets] = useState<Record<string, string>>({});

  const apiId = api?.id ?? null;
  const envNames = environments.map((entry) => entry.name);
  const choices = [...new Set([...envNames, "development", "staging", "production"])];

  const refresh = useCallback(async () => {
    if (!apiId) {
      setVersions([]);
      return;
    }
    const result = await client.versions.list(apiId);
    if (result.ok) setVersions(result.data);
    else setError(failureMessage(result.error));
  }, [apiId]);

  useEffect(() => {
    void refresh();
  }, [refresh, environment]);

  const run = async <T,>(label: string, action: () => Promise<Result<T>>): Promise<void> => {
    setBusy(label);
    setError("");
    setStatus("");
    try {
      const result = await action();
      if (result.ok) {
        setStatus(`${label} succeeded.`);
        await refresh();
      } else {
        setError(failureMessage(result.error));
      }
    } finally {
      setBusy("");
    }
  };

  const publish = async () => {
    if (!apiId || !api?.endpoints.length) {
      setError("Select an API with at least one endpoint.");
      return;
    }
    const target = api.endpoints.find((item) => item.id === endpointId) ?? api.endpoints[0]!;
    if (!(await confirm({
      title: `Publish ${target.path}?`,
      description: `A new immutable version will be created and serve traffic in ${environment}.`,
      confirmLabel: "Publish",
    }))) return;
    void run("Publish", async () => {
      const result = await client.apis.publish(apiId, {
        environment,
        endpointId: target.id,
      });
      if (result.ok) onPublished(result.data.version);
      return result;
    });
  };

  return (
    <Panel
      title="Publish & versions"
      icon={<CloudUpload size={15} />}
      actions={
        <div className="panel-actions">
          <button className="button button-small" onClick={() => void refresh()} title="Refresh version history">
            <RefreshCw size={13} /> Refresh
          </button>
          <button className="button button-small button-primary" disabled={!apiId || busy !== ""} onClick={() => void publish()}>
            {busy === "Publish" ? <LoaderCircle size={13} className="spin" /> : <CloudUpload size={13} />}
            Publish
          </button>
        </div>
      }
    >
      <p className="config-description">
        Publishing validates the draft, then stores an immutable version in <strong>{environment}</strong>.
      </p>
      <Notice tone="error">{error}</Notice>
      <Notice tone="success">{status}</Notice>

      <div className="result-section-title"><History size={13} /> Version history</div>
      {versions.length === 0 ? (
        <p className="muted small">No published versions found for this API.</p>
      ) : (
        <ul className="version-list">
          {versions.map((version) => {
            const key = `${version.version}:${version.environment}`;
            const target = targets[key] ?? choices.find((name) => name !== version.environment) ?? "staging";
            const disabled = busy !== "" || version.retired;
            return (
              <li key={key} className="version-row">
                <div className="version-meta">
                  <strong>v{version.version}</strong>
                  <span className="muted">{version.environment}</span>
                  {version.active ? <span className="badge badge-live">live</span> : version.retired ? <span className="badge badge-retired">retired</span> : version.deprecated ? <span className="badge badge-deprecated">deprecated</span> : <span className="badge badge-draft">inactive</span>}
                </div>
                <div className="version-id">{version.planId ?? version.id}</div>
                <div className="version-actions">
                  {version.active && !version.retired ? (
                    <button
                      className="button button-small"
                      disabled={disabled || !apiId}
                      onClick={() => void confirm({
                        title: "Switch this endpoint to draft?",
                        description: `Version v${version.version} will stop serving traffic in ${version.environment}. You can reactivate it with Rollback.`,
                        confirmLabel: "Switch to draft",
                      }).then((ok) => ok ? run("Switch to draft", async () => {
                        const result = await client.versions.deactivate(apiId!, version.version, version.environment);
                        if (result.ok) onVersionChanged?.();
                        return result;
                      }) : undefined)}
                    >
                      <PenLine size={12} /> Draft
                    </button>
                  ) : null}
                  <button
                    className="button button-small"
                    disabled={disabled || !apiId}
                    onClick={() => void confirm({
                      title: `Rollback to v${version.version}?`,
                      description: `Traffic on ${version.environment} will switch back to this version.`,
                      confirmLabel: "Rollback",
                    }).then((ok) => ok ? run("Rollback", () => client.versions.rollback(apiId!, version.version, version.environment)) : undefined)}
                  >
                    <RotateCcw size={12} /> Rollback
                  </button>
                  <select
                    className="select select-compact"
                    aria-label={`Promote ${version.version} to`}
                    value={target}
                    disabled={disabled}
                    onChange={(event) => setTargets((current) => ({ ...current, [key]: event.target.value }))}
                  >
                    {choices.filter((name) => name !== version.environment).map((name) => <option key={name} value={name}>{name}</option>)}
                  </select>
                  <button
                    className="button button-small"
                    disabled={disabled || !apiId || target === version.environment}
                    onClick={() => void run("Promotion", () => client.versions.promote(apiId!, version.version, version.environment, target))}
                  >
                    <Send size={12} /> Promote
                  </button>
                  <button
                    className="button button-small"
                    disabled={disabled || !apiId || version.deprecated}
                    onClick={() => void confirm({
                      title: "Deprecate this version?",
                      description: "Consumers are warned that this version will be retired. It keeps serving traffic until retired.",
                      confirmLabel: "Deprecate",
                    }).then((ok) => ok ? run("Deprecation", () => client.versions.deprecate(apiId!, version.version, version.environment)) : undefined)}
                  >
                    <ShieldOff size={12} /> Deprecate
                  </button>
                  <button
                    className="button button-small button-danger"
                    disabled={disabled || !apiId}
                    onClick={() => void confirm({
                      title: "Retire this version?",
                      description: "This version stops serving traffic permanently. This cannot be undone.",
                      confirmLabel: "Retire version",
                      destructive: true,
                    }).then((ok) => ok ? run("Retirement", () => client.versions.retire(apiId!, version.version, version.environment)) : undefined)}
                  >
                    <Archive size={12} /> Retire
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
