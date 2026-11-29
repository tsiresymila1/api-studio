"use client";

import { useMemo, useState } from "react";
import { Check, ClipboardCopy, Download, FileJson2 } from "lucide-react";
import {
  generateOpenApi,
  type ApiDefinition as GeneratorApiDefinition,
  type OpenApiDocument,
} from "@api-studio/openapi-generator";
import { CONTROL_PLANE_URL } from "@/lib/client.ts";
import type { StudioApi } from "@/lib/types.ts";
import { Empty, Notice, Panel } from "./ui.tsx";

export function OpenApiPanel({ api }: { api: StudioApi | null }) {
  const [notice, setNotice] = useState("");

  const generated = useMemo((): { document: OpenApiDocument | null; error: string } => {
    if (!api) return { document: null, error: "" };
    try {
      return {
        document: generateOpenApi(api as unknown as GeneratorApiDefinition, {
          servers: [{ url: CONTROL_PLANE_URL, description: "Local control plane" }],
        }),
        error: "",
      };
    } catch (cause) {
      return { document: null, error: cause instanceof Error ? cause.message : "Could not generate OpenAPI." };
    }
  }, [api]);

  const text = generated.document ? JSON.stringify(generated.document, null, 2) : "";

  const copy = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setNotice("OpenAPI document copied to clipboard.");
    } catch {
      setNotice("Clipboard unavailable — select the JSON manually.");
    }
  };

  const download = () => {
    if (!text) return;
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = window.document.createElement("a");
    anchor.href = url;
    anchor.download = `${api?.id ?? "api"}.openapi.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Panel
      title="OpenAPI 3.1"
      icon={<FileJson2 size={15} />}
      actions={
        <div className="panel-actions">
          <button className="button button-small" disabled={!text} onClick={() => void copy()}>
            <ClipboardCopy size={13} /> Copy
          </button>
          <button className="button button-small" disabled={!text} onClick={download}>
            <Download size={13} /> Download
          </button>
        </div>
      }
    >
      {!api || !generated.document ? (
        <Empty>{generated.error || "Select an API to generate its OpenAPI document."}</Empty>
      ) : (
        <>
          <div className="openapi-summary">
            <Check size={14} /> {Object.keys(generated.document.paths).length} paths from {api.endpoints.length} endpoints · version {api.version}
          </div>
          <pre className="json-view">{text}</pre>
        </>
      )}
      <Notice>{notice}</Notice>
    </Panel>
  );
}
