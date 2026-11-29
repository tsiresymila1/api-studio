"use client";

import { useState } from "react";
import { CircleCheck, Cpu, ListChecks, LocateFixed } from "lucide-react";
import type { ValidationIssue } from "@/lib/types.ts";
import { Empty, Notice, Panel } from "./ui.tsx";

export function ValidationPanel({
  issues,
  status,
  disabled,
  onValidate,
  onCompile,
  onFocus,
}: {
  issues: ValidationIssue[];
  status: string;
  disabled: boolean;
  onValidate: () => Promise<void>;
  onCompile: () => Promise<void>;
  onFocus: (nodeId: string) => void;
}) {
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel
      title="Validation"
      icon={<ListChecks size={15} />}
      actions={
        <div className="panel-actions">
          <button className="button button-small" disabled={disabled || busy} onClick={() => void run(onValidate)}>
            <ListChecks size={13} /> Validate
          </button>
          <button className="button button-small" disabled={disabled || busy} onClick={() => void run(onCompile)}>
            <Cpu size={13} /> Compile
          </button>
        </div>
      }
    >
      {issues.length === 0 ? (
        <div className="valid-banner">
          <CircleCheck size={15} /> No known issues in this workflow.
        </div>
      ) : (
        <ul className="issue-list">
          {issues.map((issue, index) => (
            <li key={`${issue.code}-${issue.nodeId ?? issue.edgeId ?? index}`} className={`issue ${issue.code.startsWith("MISSING") || issue.code === "INVALID_PORT" ? "issue-error" : "issue-warn"}`}>
              <div className="issue-top">
                <span className="issue-code">{issue.code}</span>
                {issue.nodeId ? (
                  <button className="link-button" onClick={() => onFocus(issue.nodeId!)}>
                    <LocateFixed size={12} /> Focus node
                  </button>
                ) : null}
              </div>
              <span>{issue.message}</span>
              {issue.field ? <code className="issue-field">{issue.field}</code> : null}
            </li>
          ))}
        </ul>
      )}
      {issues.length === 0 && status === "" ? (
        <Empty>Save the draft, then validate it against the control plane.</Empty>
      ) : null}
      <Notice>{status}</Notice>
    </Panel>
  );
}
