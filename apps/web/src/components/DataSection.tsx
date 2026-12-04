"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Database, FileJson, FileUp, Plus, Search, Trash2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { client, failureMessage } from "@/lib/client";
import type { ConnectionRecord, SchemaRecord } from "@/lib/client";
import { useConfirm } from "./confirm-dialog";

type Property = { type?: string; title?: string; relation?: { schemaId?: string; field?: string } };

export function DataSection({ projectId, workspaceId }: { projectId: string | null; workspaceId: string | null }) {
  const confirm = useConfirm();
  const [schemas, setSchemas] = useState<SchemaRecord[]>([]);
  const [schemaId, setSchemaId] = useState<string | null>(null);
  const [records, setRecords] = useState<unknown[]>([]);
  const [query, setQuery] = useState("");
  const [expandRelations, setExpandRelations] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [attachments, setAttachments] = useState<Array<{ id: string; filename: string; mime: string }>>([]);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [schemaModalOpen, setSchemaModalOpen] = useState(false);
  const [newSchemaName, setNewSchemaName] = useState("");
  const [newSchemaJson, setNewSchemaJson] = useState(`{
  "type": "object",
  "properties": {
    "name": { "type": "string", "title": "Name" },
    "email": { "type": "string", "title": "Email" }
  },
  "required": ["name"]
}`);
  const [connections, setConnections] = useState<ConnectionRecord[]>([]);
  const [connectionId, setConnectionId] = useState("");
  const [applyToDatabase, setApplyToDatabase] = useState(true);
  const [busy, setBusy] = useState(false);

  const schema = useMemo(() => schemas.find((item) => item.id === schemaId) ?? null, [schemas, schemaId]);
  const properties = useMemo<Record<string, Property>>(() => {
    if (!schema?.schema?.properties || typeof schema.schema.properties !== "object") return {};
    return schema.schema.properties as Record<string, Property>;
  }, [schema]);
  const columns = useMemo(() => Object.keys(properties), [properties]);
  const primaryKey = useMemo(
    () => Object.entries(properties).find(([, value]) => (value as Record<string, unknown>).primaryKey === true)?.[0] ?? "id",
    [properties],
  );

  const loadSchemas = useCallback(async () => {
    if (!projectId) return;
    const result = await client.schemas.list(projectId);
    if (result.ok) {
      setSchemas(result.data);
      setSchemaId((current) => current ?? result.data[0]?.id ?? null);
    } else setError(failureMessage(result.error));
  }, [projectId]);

  const loadRecords = useCallback(async () => {
    if (!schemaId) { setRecords([]); return; }
    const result = await client.data.list(schemaId, { q: query || undefined, expand: expandRelations ? "*" : undefined, limit: 200 });
    if (result.ok) setRecords(result.data);
    else setError(failureMessage(result.error));
  }, [schemaId, query, expandRelations]);

  const loadAttachments = useCallback(async () => {
    if (!workspaceId) return;
    const result = await client.data.attachments.list(workspaceId, editingId ?? undefined);
    if (result.ok) setAttachments(result.data);
  }, [workspaceId, editingId]);

  useEffect(() => { void loadSchemas(); }, [loadSchemas]);
  useEffect(() => {
    if (!projectId) return;
    void client.connections.list(projectId).then((result) => {
      if (!result.ok) return;
      const databases = result.data.filter((item) => item.type === "database");
      setConnections(databases);
      setConnectionId((current) => current || databases[0]?.id || "");
    });
  }, [projectId]);
  useEffect(() => { void loadRecords(); }, [loadRecords]);
  useEffect(() => { void loadAttachments(); }, [loadAttachments]);

  const recordId = (record: unknown): string => {
    if (!record || typeof record !== "object") return "";
    const value = (record as Record<string, unknown>)[primaryKey];
    return value === undefined || value === null ? "" : String(value);
  };

  const openCreate = () => {
    setEditingId(null);
    setForm(Object.fromEntries(columns.map((key) => [key, ""])));
    setEditorOpen(true);
  };

  const openEdit = (record: unknown) => {
    if (!record || typeof record !== "object") return;
    const raw = record as Record<string, unknown>;
    setEditingId(recordId(record));
    setForm(Object.fromEntries(columns.map((key) => [key, raw[key] === undefined || raw[key] === null ? "" : String(raw[key])])));
    setEditorOpen(true);
  };

  const saveRecord = async (event: FormEvent) => {
    event.preventDefault();
    if (!schemaId) return;
    const body: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(form)) {
      if (value === "") continue;
      const type = properties[key]?.type;
      if (type === "integer" || type === "number") body[key] = Number(value);
      else if (type === "boolean") body[key] = value === "true" || value === "1";
      else if (type === "object" || type === "array") {
        try { body[key] = JSON.parse(value); } catch { body[key] = value; }
      } else body[key] = value;
    }
    const result = editingId
      ? await client.data.update(schemaId, editingId, body)
      : await client.data.create(schemaId, body);
    if (result.ok) { setEditorOpen(false); await loadRecords(); }
    else setError(failureMessage(result.error));
  };

  const remove = async (record: unknown) => {
    if (!schemaId) return;
    const id = recordId(record);
    if (!(await confirm({ title: "Delete this record?", confirmLabel: "Delete", destructive: true }))) return;
    const result = await client.data.remove(schemaId, id);
    if (result.ok) await loadRecords();
    else setError(failureMessage(result.error));
  };

  const openSchemaModal = () => {
    setError("");
    setNewSchemaName("");
    setSchemaModalOpen(true);
  };

  const createSchema = async (event: FormEvent) => {
    event.preventDefault();
    if (!projectId || busy) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(newSchemaJson) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !parsed.properties) {
        throw new Error("A schema needs an object with a properties field.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Invalid JSON schema.");
      return;
    }
    setBusy(true);
    const result = await client.schemas.create(projectId, newSchemaName.trim() || "Schema", parsed);
    if (!result.ok) {
      setError(failureMessage(result.error));
      setBusy(false);
      return;
    }
    if (applyToDatabase && connectionId) {
      const applied = await client.connections.applySchema(connectionId, {
        name: result.data.name,
        schema: parsed,
      });
      if (!applied.ok) setError(failureMessage(applied.error));
    }
    await loadSchemas();
    setSchemaId(result.data.id);
    setSchemaModalOpen(false);
    setBusy(false);
  };

  const upload = async () => {
    if (!schemaId || !editingId || !uploadFile) return;
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? "").split(",")[1] ?? "");
      reader.onerror = reject;
      reader.readAsDataURL(uploadFile);
    });
    const result = await client.data.attachments.upload({
      schemaId,
      recordId: editingId,
      filename: uploadFile.name,
      mime: uploadFile.type || "application/octet-stream",
      data,
    });
    if (result.ok) { setUploadFile(null); await loadAttachments(); }
    else setError(failureMessage(result.error));
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-1">
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base"><Database /> Data</CardTitle>
          <CardDescription>
            A schema is your database model: define fields in JSON, apply it to a connection,
            and the studio generates the table, the CRUD API, and this grid.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {!schemas.length ? (
            <div className="empty-state rounded-lg border">
              <div className="empty-state-icon"><Database size={20} /></div>
              <div className="empty-state-title">No schema yet</div>
              <div className="empty-state-description">
                Create a model below. The studio will create its table and the form to add records.
              </div>
              <Button size="sm" onClick={openSchemaModal}><FileJson /> New schema</Button>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                  <input type="checkbox" checked={expandRelations} onChange={(event) => setExpandRelations(event.target.checked)} />
                  Expand relations
                </label>
              </div>
              <div className="relative max-w-sm">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search records…" className="pl-9" />
              </div>
              <div className="flex flex-wrap gap-2">
                {schemas.map((item) => (
                  <Button key={item.id} size="sm" variant={item.id === schemaId ? "default" : "outline"} onClick={() => setSchemaId(item.id)}>
                    {item.name}
                  </Button>
                ))}
              </div>
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="outline" onClick={openSchemaModal}><FileJson /> New schema</Button>
                <Button size="sm" onClick={openCreate}><Plus /> New record</Button>
              </div>
              <div className="rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>{columns.map((key) => <TableHead key={key}>{properties[key]?.title ?? key}</TableHead>)}<TableHead /></TableRow>
                  </TableHeader>
                  <TableBody>
                    {records.map((record, index) => (
                      <TableRow key={recordId(record) || index}>
                        {columns.map((key) => {
                          const raw = record && typeof record === "object" ? (record as Record<string, unknown>)[key] : undefined;
                          const relation = properties[key]?.relation;
                          return (
                            <TableCell key={key} className="max-w-60 truncate">
                              {relation ? (
                                <span className="flex items-center gap-1">
                                  <Badge variant="outline">{String(raw ?? "—")}</Badge>
                                  {expandRelations && raw !== undefined && raw !== null ? (
                                    <span className="truncate text-muted-foreground">
                                      {JSON.stringify((record as Record<string, unknown>)[`${key}_detail`] ?? null).slice(0, 60)}
                                    </span>
                                  ) : null}
                                </span>
                              ) : String(raw ?? "—")}
                            </TableCell>
                          );
                        })}
                        <TableCell className="text-right">
                          <Button size="xs" variant="ghost" onClick={() => openEdit(record)}>Edit</Button>
                          <Button size="xs" variant="ghost" aria-label="Delete record" onClick={() => void remove(record)}><Trash2 /></Button>
                        </TableCell>
                      </TableRow>
                    ))}
                    {!records.length ? (
                      <TableRow><TableCell colSpan={columns.length + 1} className="text-muted-foreground">No records yet.</TableCell></TableRow>
                    ) : null}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit record" : "New record"}</DialogTitle>
            <DialogDescription>Fields are generated from the {schema?.name ?? ""} schema.</DialogDescription>
          </DialogHeader>
          <form onSubmit={(event) => void saveRecord(event)} className="flex flex-col gap-3">
            {columns.map((key) => (
              <div key={key} className="flex flex-col gap-1">
                <Label htmlFor={`field-${key}`}>{properties[key]?.title ?? key}</Label>
                <Input
                  id={`field-${key}`}
                  value={form[key] ?? ""}
                  onChange={(event) => setForm((current) => ({ ...current, [key]: event.target.value }))}
                />
              </div>
            ))}
            {editingId ? (
              <div className="rounded-md border p-3">
                <p className="mb-2 text-sm font-medium">Attachments</p>
                <ul className="mb-2 flex flex-col gap-1 text-xs">
                  {attachments.map((item) => (
                    <li key={item.id} className="flex items-center justify-between">
                      <span>{item.filename}</span>
                      <Button size="xs" variant="ghost" aria-label="Delete attachment" onClick={() => void client.data.attachments.remove(item.id).then(() => loadAttachments())}><Trash2 /></Button>
                    </li>
                  ))}
                  {!attachments.length ? <li className="text-muted-foreground">No files attached.</li> : null}
                </ul>
                <div className="flex gap-2">
                  <Input type="file" onChange={(event) => setUploadFile(event.target.files?.[0] ?? null)} />
                  <Button type="button" size="sm" onClick={() => void upload()} disabled={!uploadFile}><FileUp /> Upload</Button>
                </div>
              </div>
            ) : null}
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditorOpen(false)}>Cancel</Button>
              <Button type="submit">Save</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={schemaModalOpen} onOpenChange={setSchemaModalOpen}>
        <DialogContent
          className="flex max-h-[88vh] flex-col overflow-hidden"
          style={{ width: "min(768px, 95vw)", maxWidth: "none" }}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><FileJson /> New database model</DialogTitle>
            <DialogDescription>
              A JSON Schema describes the fields of a table. The studio creates the table, the CRUD
              endpoints, and the form you see in this Data screen.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(event) => void createSchema(event)} className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <Label htmlFor="schema-name">Model name</Label>
                <Input
                  id="schema-name"
                  value={newSchemaName}
                  onChange={(event) => setNewSchemaName(event.target.value)}
                  placeholder="Customer"
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="schema-connection">Database connection</Label>
                <select
                  id="schema-connection"
                  className="select"
                  value={connectionId}
                  onChange={(event) => setConnectionId(event.target.value)}
                >
                  <option value="">No connection — schema only</option>
                  {connections.map((item) => (
                    <option key={item.id} value={item.id}>{item.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={applyToDatabase}
                onChange={(event) => setApplyToDatabase(event.target.checked)}
                disabled={!connectionId}
              />
              <span>Create the table on this connection</span>
            </label>
            <div className="flex min-h-0 flex-1 flex-col gap-1">
              <Label htmlFor="schema-json">JSON Schema</Label>
              <textarea
                id="schema-json"
                className="json-editor min-h-56 flex-1"
                value={newSchemaJson}
                onChange={(event) => setNewSchemaJson(event.target.value)}
                spellCheck={false}
              />
              <p className="field-hint">Each key in “properties” becomes a column. Add “required” for mandatory fields.</p>
            </div>
            {!connections.length ? (
              <p className="notice">No database connection yet — add one in Access → Integrations to create a real table.</p>
            ) : null}
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setSchemaModalOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={busy}><Database /> {busy ? "Creating…" : "Create model"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
