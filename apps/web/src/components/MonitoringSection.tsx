"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  CircleAlert,
  Clock3,
  Copy,
  Gauge,
  LoaderCircle,
  Search,
  Workflow,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import { client, failureMessage, type ExecutionDetail, type ExecutionRecord, type WorkspaceMetrics } from "@/lib/client";
import type { StudioEvent } from "@/lib/types";
import { JsonEditor } from "./ui";

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const asText = (value: unknown): string =>
  value === undefined || value === null ? "—" : String(value);

export function MonitoringSection({ workspaceId, events }: { workspaceId: string | null; events: StudioEvent[] }) {
  const [metrics, setMetrics] = useState<WorkspaceMetrics | null>(null);
  const [executions, setExecutions] = useState<ExecutionRecord[]>([]);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState<ExecutionDetail | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [query, setQuery] = useState("");
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    const [metricsResult, executionsResult] = await Promise.all([
      client.monitoring.metrics(workspaceId),
      client.monitoring.executions(workspaceId),
    ]);
    if (metricsResult.ok) setMetrics(metricsResult.data);
    else setError(failureMessage(metricsResult.error));
    if (executionsResult.ok) setExecutions(executionsResult.data);
    else setError(failureMessage(executionsResult.error));
    setLastUpdated(new Date());
  }, [workspaceId]);

  useEffect(() => {
    if (events.length > 0) void load();
  }, [events.length, load]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [load]);

  const openDetail = async (executionId: string) => {
    if (!workspaceId) return;
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailError("");
    setDetail(null);
    const result = await client.monitoring.detail(workspaceId, executionId);
    setDetailLoading(false);
    if (result.ok) setDetail(result.data);
    else setDetailError(failureMessage(result.error));
  };

  const filteredExecutions = query.trim()
    ? executions.filter((execution) =>
        JSON.stringify(execution).toLowerCase().includes(query.trim().toLowerCase()),
      )
    : executions;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-1">
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card p-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Search /> Search any value in executions
          <Badge className="badge-live"><span className="pulse-dot" /> Live</Badge>
          <span className="text-[10px]">{lastUpdated ? `Updated ${lastUpdated.toLocaleTimeString()}` : ""}</span>
        </div>
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Trace ID, status, API, payload, headers…"
          className="w-full md:w-96"
          aria-label="Search executions"
        />
      </div>

      <div className="grid gap-3 md:grid-cols-4">
        <Card className="metric-card metric-request">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-2"><Gauge /> Requests</CardDescription>
            <CardTitle className="text-2xl">{metrics?.total ?? 0}</CardTitle>
          </CardHeader>
        </Card>
        <Card className="metric-card metric-error">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-2"><CircleAlert /> Errors</CardDescription>
            <CardTitle className="text-2xl">{metrics?.errors ?? 0}</CardTitle>
          </CardHeader>
        </Card>
        <Card className="metric-card metric-rate">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-2"><Activity /> Error rate</CardDescription>
            <CardTitle className="text-2xl">{Math.round((metrics?.errorRate ?? 0) * 100)}%</CardTitle>
          </CardHeader>
        </Card>
        <Card className="metric-card metric-latency">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-2"><Clock3 /> Avg latency</CardDescription>
            <CardTitle className="text-2xl">{Math.round(metrics?.avgLatencyMs ?? 0)} ms</CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Card className="flex min-h-0 flex-1 flex-col">
        <CardHeader className="flex flex-row items-center justify-between pb-3">
          <div>
            <CardTitle className="text-base">Execution history</CardTitle>
            <CardDescription>Select a request to inspect its full trace, payload and response.</CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">{filteredExecutions.length} / {executions.length}</span>
            <Button size="sm" variant="outline" onClick={() => void load()}>Refresh</Button>
          </div>
        </CardHeader>
        <CardContent className="min-h-0 flex-1 p-0">
          <Table>
            <TableHeader className="sticky top-0 z-10 bg-card">
              <TableRow>
                <TableHead>Time</TableHead><TableHead>API</TableHead><TableHead>Endpoint</TableHead>
                <TableHead>Status</TableHead><TableHead>Duration</TableHead><TableHead>Trace</TableHead>
                <TableHead className="text-right">Details</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredExecutions.map((execution) => (
                <TableRow key={execution.id}>
                  <TableCell className="whitespace-nowrap">{new Date(execution.at).toLocaleString()}</TableCell>
                  <TableCell><Badge variant="outline">{execution.apiId}</Badge></TableCell>
                  <TableCell><code>{execution.method} {execution.path}</code></TableCell>
                  <TableCell>
                    <Badge className={execution.status >= 500 ? "badge-error" : execution.status >= 400 ? "badge-warning" : "badge-success"}>
                      {execution.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{execution.durationMs} ms</TableCell>
                  <TableCell><code className="text-xs">{(execution.traceId ?? execution.id).slice(0, 12)}</code></TableCell>
                  <TableCell className="text-right">
                    <Button size="xs" variant="outline" onClick={() => void openDetail(execution.id)}>
                      <Search /> Inspect
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              {!executions.length ? (
                <TableRow><TableCell colSpan={7} className="text-muted-foreground">No executions recorded yet. Run a test to see traces here.</TableCell></TableRow>
              ) : null}
              {executions.length && !filteredExecutions.length ? (
                <TableRow><TableCell colSpan={7} className="text-muted-foreground">No execution matches this search.</TableCell></TableRow>
              ) : null}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent
          className="dialog-trace flex flex-col"
          style={{ width: "min(1100px, 94vw)", maxHeight: "86vh", maxWidth: "94vw" }}
        >
          <DialogHeader>
            <DialogTitle>Execution trace</DialogTitle>
            <DialogDescription>
              {detail
                ? `${detail.request?.method ?? detail.method} ${detail.request?.path ?? detail.path} · ${detail.response?.status ?? detail.status} · ${Math.round(detail.durationMs)} ms · ${detail.traceId}`
                : "Loading the full request snapshot…"}
            </DialogDescription>
          </DialogHeader>
          {detailLoading ? <div className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="animate-spin" /> Loading trace…</div> : null}
          {detailError ? <p className="text-sm text-destructive">{detailError}</p> : null}
          {detail ? (
            <Tabs defaultValue="overview" className="flex min-h-0 flex-1 flex-col">
              <TabsList>
                <TabsTrigger value="overview">Overview</TabsTrigger>
                <TabsTrigger value="request">Request</TabsTrigger>
                <TabsTrigger value="response">Response</TabsTrigger>
                <TabsTrigger value="steps">Steps</TabsTrigger>
                <TabsTrigger value="errors">Errors</TabsTrigger>
              </TabsList>

              <TabsContent value="overview" className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
                  <Badge className={((detail.response?.status ?? detail.status) ?? 0) >= 400 ? "badge-error" : "badge-success"}>
                    {(detail.response?.status ?? detail.status)} · {((detail.response?.status ?? detail.status) ?? 0) >= 400 ? "Failed" : "Success"}
                  </Badge>
                  <span className="font-medium">{detail.request?.method ?? detail.method} {detail.request?.path ?? detail.path}</span>
                  <span className="text-xs text-muted-foreground">{new Date(detail.at).toLocaleString()}</span>
                  <div className="ml-auto flex items-center gap-1 font-mono text-xs text-muted-foreground">
                    <span className="hidden md:inline">{detail.traceId}</span>
                    <Button size="icon-xs" variant="ghost" title="Copy trace ID" onClick={() => void navigator.clipboard.writeText(detail.traceId)}>
                      <Copy />
                    </Button>
                  </div>
                </div>

                <div className="grid gap-3 md:grid-cols-3">
                  <SummaryGroup title="Request" icon={<ArrowUpRight />} rows={[
                    ["Source IP", detail.request?.sourceIp ?? "—"],
                    ["User agent", detail.request?.userAgent ?? "—"],
                    ["Method", detail.request?.method ?? detail.method],
                    ["Path", detail.request?.path ?? detail.path],
                    ["Environment", detail.environment || "—"],
                  ]} />
                  <SummaryGroup title="Response" icon={<ArrowDownLeft />} rows={[
                    ["Status", detail.response?.status ?? detail.status],
                    ["Duration", `${Math.round(detail.durationMs)} ms`],
                    ["Error code", detail.errorCode ?? "—"],
                    ["Events", (detail.events ?? []).length],
                  ]} />
                  <SummaryGroup title="Execution" icon={<Workflow />} rows={[
                    ["API", detail.apiId],
                    ["Endpoint", detail.endpointId ?? "—"],
                    ["Recorded at", new Date(detail.at).toLocaleString()],
                    ["Trace ID", detail.traceId],
                  ]} />
                </div>

                <div className="rounded-md border p-3">
                  <p className="mb-2 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Workflow steps</p>
                  <div className="flex flex-wrap gap-2">
                    {Object.keys(detail.steps ?? {}).map((step) => (
                      <Badge key={step} variant="outline" className="font-mono">{step}</Badge>
                    ))}
                    {!Object.keys(detail.steps ?? {}).length ? (
                      <span className="text-xs text-muted-foreground">No steps recorded.</span>
                    ) : null}
                  </div>
                </div>
              </TabsContent>

              <TabsContent value="request" className="flex flex-col gap-3">
                <div className="flex flex-wrap gap-2">
                  <Badge>{asText(detail.request?.method ?? detail.method)}</Badge>
                  <Badge variant="outline">{asText(detail.request?.path ?? detail.path)}</Badge>
                  <Badge variant="secondary">{asText(detail.request?.sourceIp)}</Badge>
                </div>
                <Separator />
                <JsonEditor label="Headers" value={record(detail.request?.headers)} onCommit={() => {}} rows={5} readOnly />
                <JsonEditor label="Query" value={record(detail.request?.query)} onCommit={() => {}} rows={3} readOnly />
                <JsonEditor label="Body" value={detail.request?.body ?? null} onCommit={() => {}} rows={8} readOnly />
              </TabsContent>

              <TabsContent value="response" className="flex flex-col gap-3">
                <div className="flex gap-2">
                  <Badge className={(detail.response?.status ?? detail.status) >= 400 ? "badge-error" : "badge-success"}>
                    {detail.response?.status ?? detail.status}
                  </Badge>
                </div>
                <JsonEditor label="Response headers" value={record(detail.response?.headers)} onCommit={() => {}} rows={4} readOnly />
                <JsonEditor label="Response body" value={detail.response?.body ?? null} onCommit={() => {}} rows={10} readOnly />
              </TabsContent>

              <TabsContent value="steps">
                <JsonEditor label="Node steps" value={detail.steps ?? {}} onCommit={() => {}} rows={14} readOnly />
              </TabsContent>

              <TabsContent value="errors" className="flex flex-col gap-3">
                {detail.error || detail.errorCode ? (
                  <JsonEditor label="Error" value={record(detail.error ?? { code: detail.errorCode })} onCommit={() => {}} rows={8} readOnly />
                ) : (
                  <p className="text-sm text-muted-foreground">No error was recorded for this execution.</p>
                )}
                <JsonEditor label="Events" value={detail.events ?? []} onCommit={() => {}} rows={6} readOnly />
              </TabsContent>
            </Tabs>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SummaryGroup({ title, icon, rows }: { title: string; icon: ReactNode; rows: Array<[string, unknown]> }) {
  return (
    <div className="rounded-md border bg-muted/30 p-3">
      <p className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {icon} {title}
      </p>
      <dl className="flex flex-col gap-1.5">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-3 text-xs">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="max-w-[60%] truncate font-medium" title={asText(value)}>{asText(value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
