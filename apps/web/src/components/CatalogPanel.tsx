"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowUpRight, Database, Download, FileJson, Layers, Trash2, Upload } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { client, failureMessage, type ConnectionRecord, type PlanRecord, type ProjectExport, type SchemaRecord } from "@/lib/client";
import { useConfirm } from "./confirm-dialog";
import { JsonEditor } from "./ui";

const DEFAULT_SCHEMA = { type: "object", properties: { name: { type: "string" } }, required: ["name"] };

export function CatalogPanel({ projectId }: { projectId: string | null }) {
  const confirm = useConfirm();
  const [schemas, setSchemas] = useState<SchemaRecord[]>([]);
  const [plans, setPlans] = useState<PlanRecord[]>([]);
  const [databases, setDatabases] = useState<ConnectionRecord[]>([]);
  const [schemaName, setSchemaName] = useState("");
  const [schema, setSchema] = useState<Record<string, unknown>>(DEFAULT_SCHEMA);
  const [planName, setPlanName] = useState("");
  const [rateLimit, setRateLimit] = useState("60");
  const [exportText, setExportText] = useState("");
  const [importPayload, setImportPayload] = useState<Record<string, unknown>>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    if (!projectId) return;
    const [schemasResult, plansResult, connectionsResult] = await Promise.all([
      client.schemas.list(projectId),
      client.plans.list(projectId),
      client.connections.list(projectId),
    ]);
    if (schemasResult.ok) setSchemas(schemasResult.data);
    else setError(failureMessage(schemasResult.error));
    if (plansResult.ok) setPlans(plansResult.data);
    else setError(failureMessage(plansResult.error));
    if (connectionsResult.ok) setDatabases(connectionsResult.data.filter((item) => item.type === "database"));
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);

  const createSchema = async (event: FormEvent) => {
    event.preventDefault();
    if (!projectId) return;
    const result = await client.schemas.create(projectId, schemaName.trim() || "Schema", schema);
    if (result.ok) { setSchemaName(""); void load(); }
    else setError(failureMessage(result.error));
  };

  const createPlan = async (event: FormEvent) => {
    event.preventDefault();
    if (!projectId) return;
    const result = await client.plans.create(projectId, {
      name: planName.trim() || "Default",
      rateLimit: Number(rateLimit) || 60,
    });
    if (result.ok) { setPlanName(""); void load(); }
    else setError(failureMessage(result.error));
  };

  const doExport = async () => {
    if (!projectId) return;
    const result = await client.project.export(projectId);
    if (result.ok) {
      setExportText(JSON.stringify(result.data, null, 2));
      setNotice("Export ready — secrets are never included.");
    } else setError(failureMessage(result.error));
  };

  const doImport = async () => {
    if (!projectId) return;
    const result = await client.project.import(projectId, importPayload as unknown as ProjectExport);
    if (result.ok) {
      setNotice(`Imported ${result.data.imported.apis} APIs and ${result.data.imported.schemas} schemas.`);
      void load();
    } else setError(failureMessage(result.error));
  };

  return (
    <div className="flex flex-col gap-4">
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {notice ? <p className="rounded-md border bg-muted p-2 text-xs">{notice}</p> : null}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base"><FileJson /> Schemas</CardTitle>
          <CardDescription>Reusable JSON schemas for requests and responses.</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Version</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
            <TableBody>
              {schemas.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="font-medium">{item.name}</TableCell>
                  <TableCell><Badge variant="outline">v{item.version}</Badge></TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="xs"
                      variant="ghost"
                      title="Apply this schema as a table to the first database connection"
                      onClick={() => void confirm({
                        title: `Apply schema ${item.name}?`,
                        description: databases.length
                          ? `Creates a table on ${databases[0]!.name}. Existing tables are not modified.`
                          : "No database connection is configured in this project.",
                        confirmLabel: "Apply schema",
                      }).then((ok) => {
                        if (!ok) return;
                        if (!databases.length) { setError("Add a database connection in Integrations first."); return; }
                        return client.connections.applySchema(databases[0]!.id, {
                          name: item.name,
                          schema: item.schema,
                        }).then((result) => {
                          if (result.ok) setNotice(`Applied ${item.name} to ${databases[0]!.name}.`);
                          else setError(failureMessage(result.error));
                        });
                      })}
                    >
                      <Database />
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      title="Add missing columns to the existing table"
                      onClick={() => void confirm({
                        title: `Migrate table ${item.name}?`,
                        description: "Missing columns from the JSON schema will be added. Existing columns are not modified.",
                        confirmLabel: "Migrate",
                      }).then((ok) => {
                        if (!ok) return;
                        if (!databases.length) { setError("Add a database connection in Integrations first."); return; }
                        return client.connections.migrateSchema(databases[0]!.id, {
                          name: item.name,
                          schema: item.schema,
                        }).then((result) => {
                          if (result.ok) setNotice(`Migrated ${item.name}: ${result.data.applied.length} column(s) added.`);
                          else setError(failureMessage(result.error));
                        });
                      })}
                    >
                      <ArrowUpRight />
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => void confirm({
                      title: "Delete this schema?",
                      description: "Endpoints referencing it may stop validating.",
                      confirmLabel: "Delete schema",
                      destructive: true,
                    }).then((ok) => { if (ok) return client.schemas.remove(item.id).then(() => load()); })}><Trash2 /></Button>
                  </TableCell>
                </TableRow>
              ))}
              {!schemas.length ? <TableRow><TableCell colSpan={3} className="text-muted-foreground">No schemas defined.</TableCell></TableRow> : null}
            </TableBody>
          </Table>
          <form onSubmit={createSchema} className="mt-3 grid gap-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor="schema-name">Schema name</Label>
              <Input id="schema-name" value={schemaName} onChange={(e) => setSchemaName(e.target.value)} placeholder="User" />
            </div>
            <JsonEditor label="JSON schema" value={schema} onCommit={(value) => setSchema(value as Record<string, unknown>)} rows={6} />
            <div><Button type="submit" disabled={!projectId}>Add schema</Button></div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base"><Layers /> Plans</CardTitle>
          <CardDescription>Rate limits and subscription tiers for API consumers.</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Rate limit</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
            <TableBody>
              {plans.map((plan) => (
                <TableRow key={plan.id}>
                  <TableCell className="font-medium">{plan.name}</TableCell>
                  <TableCell>{plan.rateLimit}/min</TableCell>
                  <TableCell className="text-right">
                    <Button size="xs" variant="ghost" onClick={() => void confirm({
                      title: "Delete this plan?",
                      description: "Active subscriptions to this plan will no longer be enforced.",
                      confirmLabel: "Delete plan",
                      destructive: true,
                    }).then((ok) => { if (ok) return client.plans.remove(plan.id).then(() => load()); })}><Trash2 /></Button>
                  </TableCell>
                </TableRow>
              ))}
              {!plans.length ? <TableRow><TableCell colSpan={3} className="text-muted-foreground">No plans defined.</TableCell></TableRow> : null}
            </TableBody>
          </Table>
          <form onSubmit={createPlan} className="mt-3 grid gap-2 md:grid-cols-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor="plan-name">Plan name</Label>
              <Input id="plan-name" value={planName} onChange={(e) => setPlanName(e.target.value)} placeholder="Starter" />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="plan-rate">Requests / minute</Label>
              <Input id="plan-rate" type="number" min="1" value={rateLimit} onChange={(e) => setRateLimit(e.target.value)} />
            </div>
            <div className="flex items-end"><Button type="submit" disabled={!projectId} className="w-full">Add plan</Button></div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base"><Download /> Import / export</CardTitle>
          <CardDescription>Move a project definition between environments. Secrets are never exported.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Button variant="outline" onClick={() => void doExport()} className="w-fit"><Download data-icon="inline-start" /> Export project</Button>
          {exportText ? <textarea readOnly value={exportText} rows={6} className="w-full rounded-md border bg-muted p-2 font-mono text-[11px]" /> : null}
          <JsonEditor label="Import payload" value={importPayload} onCommit={(value) => setImportPayload(value as Record<string, unknown>)} rows={5} />
          <Button onClick={() => void doImport()} disabled={!projectId} className="w-fit"><Upload data-icon="inline-start" /> Import project</Button>
        </CardContent>
      </Card>
    </div>
  );
}
