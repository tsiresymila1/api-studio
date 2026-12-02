"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ExternalLink, FilePlus2, Globe, Pencil, Trash2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { client, failureMessage, type SchemaRecord } from "@/lib/client";
import { useConfirm } from "./confirm-dialog";

type PageRecord = { id: string; slug: string; name: string; schemaId: string | null; type: string; createdAt: string };

export function PagesSection({ projectId, workspaceId }: { projectId: string | null; workspaceId: string | null }) {
  const confirm = useConfirm();
  const [pages, setPages] = useState<PageRecord[]>([]);
  const [schemas, setSchemas] = useState<SchemaRecord[]>([]);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [schemaId, setSchemaId] = useState("");
  const [type, setType] = useState("list");
  const [writeToken, setWriteToken] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!projectId) return;
    const [pagesResult, schemasResult] = await Promise.all([
      client.pages.list(projectId),
      client.schemas.list(projectId),
    ]);
    if (pagesResult.ok) setPages(pagesResult.data);
    if (schemasResult.ok) setSchemas(schemasResult.data);
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!projectId) return;
    const result = await client.pages.create(projectId, {
      name: name.trim(),
      slug: slug.trim(),
      schemaId: schemaId || null,
      type,
      ...(writeToken ? { writeToken } : {}),
    });
    if (result.ok) { setOpen(false); setName(""); setSlug(""); setWriteToken(""); await load(); }
    else setError(failureMessage(result.error));
  };

  const remove = async (page: PageRecord) => {
    if (!(await confirm({ title: `Delete page ${page.name}?`, confirmLabel: "Delete", destructive: true }))) return;
    const result = await client.pages.remove(page.id);
    if (result.ok) await load();
    else setError(failureMessage(result.error));
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-1">
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base"><Globe /> Public pages</CardTitle>
          <CardDescription>Generate a readable page from a schema, accessible without login.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex justify-end">
            <Button size="sm" onClick={() => setOpen(true)}><FilePlus2 /> New page</Button>
          </div>
          <div className="grid gap-2 md:grid-cols-2">
            {pages.map((page) => (
              <div key={page.id} className="flex flex-col gap-2 rounded-md border p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{page.name}</span>
                  <Badge variant="outline">/{page.slug}</Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  {schemas.find((item) => item.id === page.schemaId)?.name ?? "No schema"}
                </p>
                <div className="flex gap-1">
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => { window.location.href = `/builder/${workspaceId}/${projectId}/${page.id}`; }}
                  >
                    <Pencil /> Edit
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => { window.open(`/p/${workspaceId}/${projectId}/${page.slug}`, "_blank"); }}
                  >
                    <ExternalLink /> Open
                  </Button>
                  <Button size="xs" variant="ghost" aria-label={`Delete ${page.name}`} onClick={() => void remove(page)}>
                    <Trash2 />
                  </Button>
                </div>
              </div>
            ))}
          </div>
          {!pages.length ? <p className="text-sm text-muted-foreground">No public page yet.</p> : null}
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create public page</DialogTitle>
            <DialogDescription>Choose a name, a URL slug and the schema to display.</DialogDescription>
          </DialogHeader>
          <form onSubmit={(event) => void create(event)} className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor="page-name">Name</Label>
              <Input id="page-name" value={name} onChange={(event) => setName(event.target.value)} required />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="page-slug">URL slug</Label>
              <Input id="page-slug" value={slug} onChange={(event) => setSlug(event.target.value)} placeholder="contacts" required />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="page-type">Type</Label>
              <select id="page-type" className="select" value={type} onChange={(event) => setType(event.target.value)}>
                <option value="list">List (read only)</option>
                <option value="form">Form (create records)</option>
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="page-schema">Schema</Label>
              <select id="page-schema" className="select" value={schemaId} onChange={(event) => setSchemaId(event.target.value)}>
                <option value="">No schema</option>
                {schemas.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="page-token">Write token (optional, for form submissions)</Label>
              <Input id="page-token" value={writeToken} onChange={(event) => setWriteToken(event.target.value)} placeholder="shared secret" />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="submit">Create</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
