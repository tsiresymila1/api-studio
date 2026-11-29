"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Clock3, Trash2, Webhook } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { client, failureMessage } from "@/lib/client";
import { useConfirm } from "./confirm-dialog";

export function AutomationSection({ apiId, workspaceId }: { apiId: string | null; workspaceId: string | null }) {
  const confirm = useConfirm();
  const [schedules, setSchedules] = useState<Array<Record<string, unknown>>>([]);
  const [webhooks, setWebhooks] = useState<Array<Record<string, unknown>>>([]);
  const [expression, setExpression] = useState("*/5 * * * *");
  const [hookName, setHookName] = useState("");
  const [hookUrl, setHookUrl] = useState("");
  const [hookEvents, setHookEvents] = useState("published, executed");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (apiId) {
      const result = await client.automation.schedules(apiId);
      if (result.ok) setSchedules(result.data);
      else setError(failureMessage(result.error));
    }
    if (workspaceId) {
      const result = await client.automation.webhooks(workspaceId);
      if (result.ok) setWebhooks(result.data);
      else setError(failureMessage(result.error));
    }
  }, [apiId, workspaceId]);

  useEffect(() => { void load(); }, [load]);

  const createSchedule = async (event: FormEvent) => {
    event.preventDefault();
    if (!apiId) return;
    const result = await client.automation.createSchedule(apiId, { expression });
    if (result.ok) { setExpression("*/5 * * * *"); void load(); }
    else setError(failureMessage(result.error));
  };

  const createWebhook = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    const result = await client.automation.createWebhook(workspaceId, {
      name: hookName,
      url: hookUrl,
      events: hookEvents.split(",").map((item) => item.trim()).filter(Boolean),
    });
    if (result.ok) { setHookName(""); setHookUrl(""); void load(); }
    else setError(failureMessage(result.error));
  };

  return (
    <div className="admin-scroll-area h-full">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
        {error ? <p className="text-sm text-destructive">{error}</p> : null}

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><Clock3 /> Schedules</CardTitle>
            <CardDescription>Run this API automatically with a 5-field cron expression.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Table>
              <TableHeader><TableRow><TableHead>Expression</TableHead><TableHead>Enabled</TableHead><TableHead>Last run</TableHead><TableHead /></TableRow></TableHeader>
              <TableBody>
                {schedules.map((schedule) => (
                  <TableRow key={String(schedule.id)}>
                    <TableCell><code>{String(schedule.expression)}</code></TableCell>
                    <TableCell>
                      <Badge variant={schedule.enabled ? "secondary" : "outline"}>
                        {schedule.enabled ? "enabled" : "paused"}
                      </Badge>
                    </TableCell>
                    <TableCell>{schedule.lastRunAt ? new Date(String(schedule.lastRunAt)).toLocaleString() : "—"}</TableCell>
                    <TableCell className="text-right">
                      <Button size="xs" variant="ghost" onClick={() => void client.automation.toggleSchedule(String(schedule.id), !schedule.enabled).then(() => load())}>
                        {schedule.enabled ? "Pause" : "Resume"}
                      </Button>
                      <Button size="xs" variant="ghost" onClick={() => void confirm({
                        title: "Delete this schedule?",
                        confirmLabel: "Delete",
                        destructive: true,
                      }).then((ok) => ok ? client.automation.deleteSchedule(String(schedule.id)).then(() => load()) : undefined)}>
                        <Trash2 />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {!schedules.length ? <TableRow><TableCell colSpan={4} className="text-muted-foreground">No schedules yet.</TableCell></TableRow> : null}
              </TableBody>
            </Table>
            <form onSubmit={(event) => void createSchedule(event)} className="flex gap-2">
              <Input value={expression} onChange={(e) => setExpression(e.target.value)} placeholder="*/5 * * * *" disabled={!apiId} />
              <Button type="submit" disabled={!apiId}>Add schedule</Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><Webhook /> Webhooks</CardTitle>
            <CardDescription>Signed HTTP callbacks for lifecycle events.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Table>
              <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>URL</TableHead><TableHead>Events</TableHead><TableHead /></TableRow></TableHeader>
              <TableBody>
                {webhooks.map((hook) => (
                  <TableRow key={String(hook.id)}>
                    <TableCell className="font-medium">{String(hook.name)}</TableCell>
                    <TableCell className="max-w-64 truncate text-muted-foreground">{String(hook.url)}</TableCell>
                    <TableCell>{(hook.events as string[]).join(", ")}</TableCell>
                    <TableCell className="text-right">
                      <Button size="xs" variant="ghost" onClick={() => void confirm({
                        title: `Delete webhook ${String(hook.name)}?`,
                        confirmLabel: "Delete",
                        destructive: true,
                      }).then((ok) => ok ? client.automation.deleteWebhook(String(hook.id)).then(() => load()) : undefined)}>
                        <Trash2 />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {!webhooks.length ? <TableRow><TableCell colSpan={4} className="text-muted-foreground">No webhooks yet.</TableCell></TableRow> : null}
              </TableBody>
            </Table>
            <form onSubmit={(event) => void createWebhook(event)} className="grid gap-2 md:grid-cols-[1fr_1fr_auto]">
              <Input value={hookName} onChange={(e) => setHookName(e.target.value)} placeholder="Webhook name" required />
              <Input value={hookUrl} onChange={(e) => setHookUrl(e.target.value)} placeholder="https://example.com/hook" required />
              <Input value={hookEvents} onChange={(e) => setHookEvents(e.target.value)} placeholder="published, executed" />
              <Button type="submit" disabled={!workspaceId} className="md:col-span-3">Add webhook</Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
