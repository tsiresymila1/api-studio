"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, Braces, Check, Clipboard, Maximize2, Plus, RotateCcw, Trash2, WandSparkles } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

export function Panel({
  title,
  icon,
  actions,
  children,
  className = "",
}: {
  title: string;
  icon?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel ${className}`}>
      <header className="panel-head">
        <div className="panel-title">
          {icon}
          <span>{title}</span>
        </div>
        {actions ? <div className="panel-actions">{actions}</div> : null}
      </header>
      <div className="panel-body">{children}</div>
    </section>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export function Notice({
  children,
  tone = "info",
}: {
  children: ReactNode;
  tone?: "info" | "error" | "success";
}) {
  if (children === null || children === undefined || children === "") return null;
  return (
    <div className={`notice notice-${tone}`}>
      {tone === "error" ? <AlertTriangle /> : null}
      {tone === "success" ? <Check /> : null}
      <span>{children}</span>
    </div>
  );
}

/**
 * JSON editor with explicit Apply, live validation, formatting and reset.
 * Invalid text is preserved and never pushed into the API definition.
 */
export function JsonEditor({
  label,
  value,
  onCommit,
  rows = 8,
  placeholder = "",
  readOnly = false,
  compact = false,
  expandable = true,
  onApplied,
}: {
  label: string;
  value: unknown;
  onCommit: (value: unknown) => void;
  rows?: number;
  placeholder?: string;
  readOnly?: boolean;
  compact?: boolean;
  expandable?: boolean;
  onApplied?: () => void;
}) {
  const serialized = useMemo(() => JSON.stringify(value, null, 2) ?? "null", [value]);
  const [text, setText] = useState(serialized);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [mode, setMode] = useState<"kv" | "json">("json");
  const [expanded, setExpanded] = useState(false);

  type KvEntry = { key: string; value: string };
  type KvData = {
    kind: "object" | "array";
    entries: KvEntry[];
    source: Record<string, unknown> | unknown[];
  };

  const kv = useMemo<KvData | null>(() => {
    try {
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) {
        return {
          kind: "array",
          source: parsed,
          entries: parsed.map((item, index) => {
            const object = item && typeof item === "object" && !Array.isArray(item)
              ? (item as Record<string, unknown>)
              : null;
            const key =
              typeof object?.name === "string" ? object.name
              : typeof object?.key === "string" ? object.key
              : `item_${index}`;
            const value =
              object && ("value" in object || "in" in object)
                ? String(object.value ?? object.in)
                : typeof item === "string" ? item : JSON.stringify(item);
            return { key, value };
          }),
        };
      }
      if (parsed && typeof parsed === "object") {
        const source = parsed as Record<string, unknown>;
        return {
          kind: "object",
          source,
          entries: Object.entries(source).map(([key, value]) => ({
            key,
            value: typeof value === "string" ? value : JSON.stringify(value),
          })),
        };
      }
      return null;
    } catch {
      return null;
    }
  }, [text]);

  const parseValue = (raw: string): unknown => {
    try { return JSON.parse(raw); } catch { return raw; }
  };

  const updateEntry = (index: number, patch: { key?: string; value?: string }) => {
    if (!kv) return;
    const entry = kv.entries[index]!;
    const key = patch.key ?? entry.key;
    const value = parseValue(patch.value ?? entry.value);
    if (kv.kind === "array") {
      const next = (kv.source as unknown[]).map((item, position) => {
        if (position !== index) return item;
        const object =
          item && typeof item === "object" && !Array.isArray(item)
            ? { ...(item as Record<string, unknown>) }
            : {};
        if ("name" in object) object.name = key;
        else if ("key" in object) object.key = key;
        else object.key = key;
        if ("value" in object) object.value = value;
        else if ("in" in object) object.in = value;
        else object.value = value;
        return object;
      });
      setText(JSON.stringify(next, null, 2));
      return;
    }
    const entries = Object.entries(kv.source as Record<string, unknown>);
    const next: Record<string, unknown> = {};
    entries.forEach(([oldKey, oldValue], position) => {
      if (position !== index) next[oldKey] = oldValue;
      else next[key] = value;
    });
    setText(JSON.stringify(next, null, 2));
  };

  const addEntry = () => {
    if (!kv) return;
    if (kv.kind === "array") {
      const source = kv.source as unknown[];
      const first = source[0];
      const hasName = first && typeof first === "object" && "name" in first;
      setText(JSON.stringify([
        ...source,
        hasName ? { name: "new_key", in: "query", schema: { type: "string" } } : { key: "new_key", value: "" },
      ], null, 2));
      return;
    }
    setText(JSON.stringify({ ...(kv.source as Record<string, unknown>), new_key: "" }, null, 2));
  };

  const removeEntry = (index: number) => {
    if (!kv) return;
    if (kv.kind === "array") {
      setText(JSON.stringify((kv.source as unknown[]).filter((_, position) => position !== index), null, 2));
      return;
    }
    const next = { ...(kv.source as Record<string, unknown>) };
    delete next[kv.entries[index]!.key];
    setText(JSON.stringify(next, null, 2));
  };

  useEffect(() => {
    setText(serialized);
    setError("");
  }, [serialized]);

  const valid = useMemo(() => {
    try {
      JSON.parse(text);
      return true;
    } catch {
      return false;
    }
  }, [text]);

  const dirty = text !== serialized;

  const apply = () => {
    try {
      const parsed: unknown = text.trim() === "" ? null : JSON.parse(text);
      setError("");
      onCommit(parsed);
      onApplied?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Invalid JSON");
    }
  };

  const format = () => {
    try {
      setText(JSON.stringify(JSON.parse(text), null, 2));
      setError("");
    } catch {
      setError("Fix the JSON before formatting.");
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Clipboard is not available in this browser.");
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
          <span className={`text-[10px] ${error ? "text-destructive" : dirty ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`}>
            {error ? "Invalid" : dirty ? "Modified" : "Synced"}
          </span>
        </div>
        <div className={`flex min-w-0 items-center justify-end gap-1 ${compact ? "flex-nowrap overflow-x-auto" : "flex-wrap"}`}>
          {expandable ? (
            <Button type="button" size="icon-xs" variant="outline" title="Open in large editor" aria-label="Open in large editor" onClick={() => setExpanded(true)}>
              <Maximize2 />
            </Button>
          ) : null}
          {readOnly ? null : compact ? (
            <>
              <Button type="button" size="icon-xs" variant={mode === "kv" ? "default" : "ghost"} title="Key/value" aria-label="Key/value" onClick={() => setMode("kv")} disabled={!kv}>
                <Braces />
              </Button>
              <Button type="button" size="icon-xs" variant={mode === "json" ? "default" : "ghost"} title="JSON" aria-label="JSON" onClick={() => setMode("json")}>
                <Braces />
              </Button>
              <Button type="button" size="icon-xs" variant="ghost" title="Format" aria-label="Format" onClick={format}>
                <WandSparkles />
              </Button>
              <Button type="button" size="icon-xs" variant="ghost" title="Copy" aria-label="Copy" onClick={() => void copy()}>
                <Clipboard />
              </Button>
              <Button type="button" size="icon-xs" variant="ghost" title="Reset" aria-label="Reset" disabled={!dirty} onClick={() => { setText(serialized); setError(""); }}>
                <RotateCcw />
              </Button>
              <Button type="button" size="icon-xs" variant={dirty && valid ? "default" : "outline"} title="Apply" aria-label="Apply" disabled={!dirty || !valid} onClick={apply}>
                <Check />
              </Button>
            </>
          ) : (
            <>
              <Button type="button" size="xs" variant={mode === "kv" ? "default" : "ghost"} onClick={() => setMode("kv")} disabled={!kv}>Key/value</Button>
              <Button type="button" size="xs" variant={mode === "json" ? "default" : "ghost"} onClick={() => setMode("json")}>JSON</Button>
              <Button type="button" size="xs" variant="ghost" onClick={format}><WandSparkles /> Format</Button>
              <Button type="button" size="xs" variant="ghost" onClick={() => void copy()}><Clipboard /> {copied ? "Copied" : "Copy"}</Button>
              <Button type="button" size="xs" variant="ghost" disabled={!dirty} onClick={() => { setText(serialized); setError(""); }}><RotateCcw /> Reset</Button>
              <Button type="button" size="xs" variant={dirty && valid ? "default" : "outline"} disabled={!dirty || !valid} onClick={apply}><Check /> Apply</Button>
            </>
          )}
        </div>
      </div>
      {mode === "kv" && kv && !readOnly ? (
        <div className="flex flex-col gap-1.5 rounded-md border bg-muted/20 p-2">
          {kv.entries.map((entry, index) => (
            <div key={`${entry.key}-${index}`} className="flex items-center gap-1.5">
              <Input
                aria-label={`Key ${index + 1}`}
                value={entry.key}
                onChange={(event) => updateEntry(index, { key: event.target.value })}
                className="h-8 w-24 shrink-0 font-mono text-[11px]"
              />
              <Input
                aria-label={`Value ${index + 1}`}
                value={entry.value}
                onChange={(event) => updateEntry(index, { value: event.target.value })}
                className="h-8 min-w-0 flex-1 font-mono text-[11px]"
              />
              <Button type="button" size="icon-xs" variant="ghost" className="shrink-0" aria-label={`Remove ${entry.key}`} onClick={() => removeEntry(index)}>
                <Trash2 />
              </Button>
            </div>
          ))}
          <Button type="button" size="xs" variant="outline" className="mt-1 self-start" onClick={addEntry}>
            <Plus /> Add entry
          </Button>
          <p className="text-[10px] text-muted-foreground">Values are parsed as JSON when possible, otherwise stored as text.</p>
        </div>
      ) : (
        <Textarea
          aria-label={label}
          aria-invalid={Boolean(error)}
          data-slot="input"
          spellCheck={false}
          rows={rows}
          value={text}
          placeholder={placeholder}
          readOnly={readOnly}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !readOnly) {
              event.preventDefault();
              event.stopPropagation();
              apply();
            }
          }}
          className="font-mono text-[11px] leading-relaxed"
          style={{ height: `${rows * 20 + 16}px` }}
        />
      )}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription className="text-xs">{error}</AlertDescription>
        </Alert>
      ) : null}
      <p className="text-[10px] text-muted-foreground">
        {text.split("\n").length} lines · Apply to save · Ctrl+Enter applies
      </p>
      {expandable ? (
        <Dialog open={expanded} onOpenChange={setExpanded}>
          <DialogContent className="max-w-5xl" style={{ width: "min(1000px, 94vw)", maxWidth: "94vw" }}>
            <DialogHeader><DialogTitle>{label}</DialogTitle></DialogHeader>
            <JsonEditor
              label={label}
              value={value}
              onCommit={onCommit}
              rows={18}
              placeholder={placeholder}
              readOnly={readOnly}
              expandable={false}
              onApplied={() => setExpanded(false)}
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty-state">{children}</div>;
}
