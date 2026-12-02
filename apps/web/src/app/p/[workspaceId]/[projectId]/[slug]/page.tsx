"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useParams } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CONTROL_PLANE_URL } from "@/lib/client";
import { PageWidgets } from "@/components/PageWidgets";
import type { Widget } from "@/lib/widgets";

type PublicData = {
  page: { name: string; slug: string; type: string; config?: Record<string, unknown> };
  schema: Record<string, unknown> | null;
  records: unknown[];
};

export default function PublicPage() {
  const params = useParams<{ workspaceId: string; projectId: string; slug: string }>();
  const [data, setData] = useState<PublicData | null>(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState<Record<string, string>>({});
  const [writeToken, setWriteToken] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const url = `${CONTROL_PLANE_URL}/public/${params.workspaceId}/${params.projectId}/${params.slug}`;
    void fetch(url)
      .then(async (response) => {
        if (!response.ok) throw new Error("Page not found.");
        return (await response.json()) as PublicData;
      })
      .then(setData)
      .catch((cause) => setError(cause instanceof Error ? cause.message : "Unable to load this page."));
  }, [params.workspaceId, params.projectId, params.slug]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    const body: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(form)) {
      if (value === "") continue;
      const type = properties[key]?.type;
      if (type === "integer" || type === "number") body[key] = Number(value);
      else if (type === "boolean") body[key] = value === "true" || value === "1";
      else body[key] = value;
    }
    try {
      const response = await fetch(
        `${CONTROL_PLANE_URL}/public/${params.workspaceId}/${params.projectId}/${params.slug}/records`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-page-token": writeToken },
          body: JSON.stringify(body),
        },
      );
      if (!response.ok) throw new Error((await response.json().catch(() => ({})))?.error ?? "Submission failed.");
      setForm({});
      const refreshed = await fetch(`${CONTROL_PLANE_URL}/public/${params.workspaceId}/${params.projectId}/${params.slug}`).then((r) => r.json()) as PublicData;
      setData(refreshed);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Submission failed.");
    } finally {
      setSubmitting(false);
    }
  };

  if (error) return <main className="mx-auto max-w-3xl p-8"><p className="text-destructive">{error}</p></main>;
  if (!data) return <main className="mx-auto max-w-3xl p-8"><p className="text-muted-foreground">Loading…</p></main>;

  const properties = data.schema?.properties && typeof data.schema.properties === "object"
    ? data.schema.properties as Record<string, { title?: string; type?: string; relation?: unknown }>
    : {};
  const columns = Object.keys(properties);

  return (
    <main className="mx-auto max-w-5xl p-6">
      <header className="mb-5">
        <h1 className="text-2xl font-semibold">{data.page.name}</h1>
        <CardDescription>Generated page · {columns.length} field(s) · {data.records.length} record(s)</CardDescription>
      </header>
      {Array.isArray(data.page.config?.widgets) && data.page.config.widgets.length ? (
        <Card className="mb-4">
          <CardContent className="p-4">
            {data.page.type === "form" ? (
              <div className="mb-4 flex flex-col gap-1">
                <Label htmlFor="page-token">Write token</Label>
                <Input id="page-token" type="password" value={writeToken} onChange={(event) => setWriteToken(event.target.value)} placeholder="Shared with the page administrator" />
              </div>
            ) : null}
            <PageWidgets
              widgets={data.page.config.widgets as Widget[]}
              title={data.page.name}
              columns={columns}
              properties={properties}
              records={data.records}
              onSubmit={async (body) => {
                const response = await fetch(
                  `${CONTROL_PLANE_URL}/public/${params.workspaceId}/${params.projectId}/${params.slug}/records`,
                  { method: "POST", headers: { "content-type": "application/json", "x-page-token": writeToken }, body: JSON.stringify(body) },
                );
                if (!response.ok) throw new Error((await response.json().catch(() => ({})))?.error ?? "Submission failed.");
                const refreshed = await fetch(`${CONTROL_PLANE_URL}/public/${params.workspaceId}/${params.projectId}/${params.slug}`).then((r) => r.json()) as PublicData;
                setData(refreshed);
              }}
            />
          </CardContent>
        </Card>
      ) : null}

      {data.page.type === "form" ? (
        <Card className="mb-4">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">New submission</CardTitle>
            <CardDescription>Entries are stored in the linked schema table.</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={(event) => void submit(event)} className="grid gap-3 md:grid-cols-2">
              {columns.map((key) => (
                <div key={key} className="flex flex-col gap-1">
                  <Label htmlFor={`public-${key}`}>{properties[key]?.title ?? key}</Label>
                  <Input
                    id={`public-${key}`}
                    value={form[key] ?? ""}
                    onChange={(event) => setForm((current) => ({ ...current, [key]: event.target.value }))}
                  />
                </div>
              ))}
              <div className="flex flex-col gap-1 md:col-span-2">
                <Label htmlFor="public-token">Write token</Label>
                <Input id="public-token" type="password" value={writeToken} onChange={(event) => setWriteToken(event.target.value)} placeholder="Shared with the page administrator" />
              </div>
              <div className="md:col-span-2">
                <Button type="submit" disabled={submitting}>{submitting ? "Submitting…" : "Submit"}</Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Records</CardTitle>
          <CardDescription>Read-only view generated from the linked schema.</CardDescription>
        </CardHeader>
        <CardContent>
          {columns.length ? (
            <div className="overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>{columns.map((key) => <TableHead key={key}>{properties[key]?.title ?? key}</TableHead>)}</TableRow>
                </TableHeader>
                <TableBody>
                  {data.records.map((record, index) => (
                    <TableRow key={index}>
                      {columns.map((key) => {
                        const value = record && typeof record === "object" ? (record as Record<string, unknown>)[key] : undefined;
                        return (
                          <TableCell key={key}>
                            {properties[key]?.relation ? <Badge variant="outline">{String(value ?? "—")}</Badge> : String(value ?? "—")}
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  ))}
                  {!data.records.length ? (
                    <TableRow><TableCell colSpan={columns.length} className="text-muted-foreground">No records yet.</TableCell></TableRow>
                  ) : null}
                </TableBody>
              </Table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">This page has no linked schema.</p>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
