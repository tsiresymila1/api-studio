"use client";

import { useCallback, useEffect, useState } from "react";
import { History, RefreshCw } from "lucide-react";
import { client, failureMessage } from "@/lib/client.ts";
import type { AuditEntry } from "@/lib/types.ts";
import { Empty, Notice, Panel } from "./ui.tsx";

export function AuditPanel({ workspaceId }: { workspaceId: string | null }) {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    if (!workspaceId) {
      setEntries([]);
      return;
    }
    const result = await client.audit(workspaceId);
    if (result.ok) setEntries(result.data);
    else setError(failureMessage(result.error));
  }, [workspaceId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <Panel
      title="Audit log"
      icon={<History size={15} />}
      actions={
        <button className="button button-small" onClick={() => void refresh()} title="Refresh audit log">
          <RefreshCw size={13} /> Refresh
        </button>
      }
    >
      <Notice tone="error">{error}</Notice>
      {entries.length === 0 ? (
        <Empty>No audit entries for this workspace yet.</Empty>
      ) : (
        <ul className="audit-list">
          {[...entries].reverse().map((entry) => (
            <li key={entry.id}>
              <div className="event-top">
                <span className="event-type">{entry.action}</span>
                <time>{new Date(entry.at).toLocaleString()}</time>
              </div>
              <div className="event-meta">
                <code>{entry.target}</code>
                <span className="muted">actor {entry.actor_id.slice(0, 8)}…</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
