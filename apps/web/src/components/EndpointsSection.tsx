"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Plus, Route, Trash2 } from "lucide-react";
import type { HttpMethod } from "api-ir";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { StudioApi } from "@/lib/types";
import { createDefaultWorkflow } from "@/lib/ir";
import { client } from "@/lib/client";
import { useConfirm } from "./confirm-dialog";

const METHODS: HttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];

export function EndpointsSection({
  api,
  endpointId,
  environment,
  versionTick,
  onSelect,
  onSave,
}: {
  api: StudioApi | null;
  endpointId: string | null;
  environment: string;
  versionTick: number;
  onSelect: (id: string) => void;
  onSave: (definition: StudioApi) => Promise<boolean>;
}) {
  const confirm = useConfirm();
  const [name, setName] = useState("");
  const [method, setMethod] = useState<HttpMethod>("POST");
  const [path, setPath] = useState("/hello");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [apiState, setApiState] = useState<"live" | "draft">("draft");

  useEffect(() => {
    if (!api) return;
    void client.versions.list(api.id).then((result) => {
      if (!result.ok) {
        setApiState("draft");
        return;
      }
      const currentEnv = environment === "dev" ? "development" : environment === "prod" ? "production" : environment;
      const live = result.data.some(
        (version) => version.environment === currentEnv && version.active && !version.retired,
      );
      setApiState(live ? "live" : "draft");
    });
  }, [api?.id, api?.version, environment, versionTick]);

  const endpointStatus = (endpointId: string) => {
    const endpoint = api?.endpoints.find((item) => item.id === endpointId);
    if (!endpoint?.workflow.nodes.length) return "draft";
    return apiState;
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!api) return;
    setBusy(true);
    setError("");
    const endpointPath = path.trim().startsWith("/") ? path.trim() : `/${path.trim()}`;
    const endpoint = {
      id: `endpoint-${crypto.randomUUID().slice(0, 8)}`,
      name: name.trim() || "New endpoint",
      method,
      path: endpointPath,
      workflow: createDefaultWorkflow(method, endpointPath),
    };
    const ok = await onSave({ ...api, endpoints: [...api.endpoints, endpoint] });
    setBusy(false);
    if (ok) {
      setName("");
      setPath("/hello");
      onSelect(endpoint.id);
    } else setError("Could not create the endpoint.");
  };

  const remove = async (id: string) => {
    if (!api || !(await confirm({
      title: "Delete this endpoint?",
      description: "The route and its workflow will be removed from the draft.",
      confirmLabel: "Delete endpoint",
      destructive: true,
    }))) return;
    await onSave({ ...api, endpoints: api.endpoints.filter((item) => item.id !== id) });
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-auto p-1">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Route /> Endpoints
          </CardTitle>
          <CardDescription>
            {api ? `${api.name} · ${api.endpoints.length} endpoint(s)` : "Select an API to manage its endpoints."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Method</TableHead>
                <TableHead>Path</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {api?.endpoints.map((endpoint) => (
                <TableRow
                  key={endpoint.id}
                  className={endpoint.id === endpointId ? "bg-accent" : ""}
                  onClick={() => onSelect(endpoint.id)}
                >
                  <TableCell className="font-medium">{endpoint.name}</TableCell>
                  <TableCell><Badge variant="outline">{endpoint.method}</Badge></TableCell>
                  <TableCell><code>{endpoint.path}</code></TableCell>
                  <TableCell>
                    <Badge className={`badge-${endpointStatus(endpoint.id)}`}>
                      {endpointStatus(endpoint.id)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      title="Delete endpoint"
                      onClick={(event) => { event.stopPropagation(); void remove(endpoint.id); }}
                    >
                      <Trash2 />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              {!api?.endpoints.length ? (
                <TableRow><TableCell colSpan={5} className="text-muted-foreground">No endpoints yet.</TableCell></TableRow>
              ) : null}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Add endpoint</CardTitle>
          <CardDescription>Define a route, then build its workflow.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={create} className="grid gap-3 md:grid-cols-4">
            <div className="flex flex-col gap-1">
              <Label htmlFor="endpoint-name">Name</Label>
              <Input id="endpoint-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Get user" />
            </div>
            <div className="flex flex-col gap-1">
              <Label>Method</Label>
              <Select value={method} onValueChange={(value) => setMethod(value as HttpMethod)}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {METHODS.map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="endpoint-path">Path</Label>
              <Input id="endpoint-path" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/hello" />
            </div>
            <div className="flex items-end">
              <Button type="submit" disabled={!api || busy} className="w-full">
                <Plus data-icon="inline-start" /> Add endpoint
              </Button>
            </div>
            {error ? <p className="text-sm text-destructive md:col-span-4">{error}</p> : null}
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
