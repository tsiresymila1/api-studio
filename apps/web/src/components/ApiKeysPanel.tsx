"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ClipboardCopy, KeyRound, RefreshCw, ShieldOff, Trash2 } from "lucide-react";
import { client, failureMessage } from "@/lib/client.ts";
import type { ApiKeyRecord } from "@/lib/types.ts";
import { Field, Notice, Panel } from "./ui.tsx";
import { useConfirm } from "./confirm-dialog";

export function ApiKeysPanel({ projectId }: { projectId: string | null }) {
  const confirm = useConfirm();
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState("");
  const [plaintext, setPlaintext] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!projectId) {
      setKeys([]);
      return;
    }
    const result = await client.apiKeys.list(projectId);
    if (result.ok) setKeys(result.data);
    else setError(failureMessage(result.error));
  }, [projectId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!projectId) return;
    setBusy(true);
    setError("");
    const result = await client.apiKeys.create(
      projectId,
      name.trim(),
      scopes.split(",").map((item) => item.trim()).filter(Boolean),
    );
    setBusy(false);
    if (result.ok) {
      setName("");
      setScopes("");
      setPlaintext(result.data.key ?? "");
      await refresh();
    } else setError(failureMessage(result.error));
  };

  const rotate = async (id: string) => {
    setBusy(true);
    setError("");
    const result = await client.apiKeys.rotate(id);
    setBusy(false);
    if (result.ok) {
      setPlaintext(result.data.key ?? "");
      await refresh();
    } else setError(failureMessage(result.error));
  };

  const revoke = async (id: string) => {
    if (!(await confirm({
      title: "Revoke this API key?",
      description: "Applications using this key will lose access immediately. This cannot be undone.",
      confirmLabel: "Revoke key",
      destructive: true,
    }))) return;
    setBusy(true);
    setError("");
    const result = await client.apiKeys.revoke(id);
    setBusy(false);
    if (result.ok) await refresh();
    else setError(failureMessage(result.error));
  };

  return (
    <Panel
      title="API keys"
      icon={<KeyRound size={15} />}
      actions={
        <button className="button button-small" onClick={() => void refresh()} title="Refresh keys">
          <RefreshCw size={13} /> Refresh
        </button>
      }
    >
      <Notice tone="error">{error}</Notice>

      {plaintext ? (
        <div className="secret-once">
          <strong>Copy this key now — it is shown only once.</strong>
          <code>{plaintext}</code>
          <div className="secret-actions">
            <button className="button button-small" onClick={() => void navigator.clipboard?.writeText(plaintext)}>
              <ClipboardCopy size={13} /> Copy
            </button>
            <button className="button button-small" onClick={() => setPlaintext("")}>Dismiss</button>
          </div>
        </div>
      ) : null}

      <form className="inline-form" onSubmit={create}>
        <Field label="New key name">
          <input className="input" value={name} onChange={(event) => setName(event.target.value)} placeholder="Mobile app" required disabled={!projectId} />
        </Field>
        <Field label="Scopes (comma separated)">
          <input className="input" value={scopes} onChange={(event) => setScopes(event.target.value)} placeholder="read:users, write:users" disabled={!projectId} />
        </Field>
        <button className="button button-small button-primary" type="submit" disabled={!projectId || busy}>
          Create key
        </button>
      </form>

      {keys.length === 0 ? <p className="muted small">No keys for this project.</p> : null}
      <ul className="key-list">
        {keys.map((key) => (
          <li key={key.id} className={key.revoked ? "key-revoked" : ""}>
            <div className="key-meta">
              <strong>{key.name}</strong>
              <code>{key.prefix}…</code>
              <span className="badge">{key.revoked ? "revoked" : "active"}</span>
            </div>
            <div className="key-actions">
              <button className="button button-small" disabled={busy} onClick={() => void rotate(key.id)}>
                <RefreshCw size={12} /> Rotate
              </button>
              <button className="button button-small button-danger" disabled={busy || key.revoked} onClick={() => void revoke(key.id)}>
                <ShieldOff size={12} /> Revoke
              </button>
            </div>
          </li>
        ))}
      </ul>
      <p className="field-hint"><Trash2 size={11} /> Keys are stored as hashes; the server never returns an existing plaintext key.</p>
    </Panel>
  );
}
