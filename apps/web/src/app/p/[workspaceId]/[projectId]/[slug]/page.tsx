"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Badge } from "@/components/ui/badge";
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

type PublicData = {
  page: { name: string; slug: string; type: string };
  schema: Record<string, unknown> | null;
  records: unknown[];
};

export default function PublicPage() {
  const params = useParams<{ workspaceId: string; projectId: string; slug: string }>();
  const [data, setData] = useState<PublicData | null>(null);
  const [error, setError] = useState("");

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
