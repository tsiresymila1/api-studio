"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Database, Globe2, MessageSquare, PlugZap, Server, Trash2, Variable } from "lucide-react";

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
import { client, failureMessage, type ConnectionRecord, type EnvironmentVariable } from "@/lib/client";
import { JsonEditor } from "./ui";

const DB_URLS: Record<string, string> = {
  sqlite: "file:data.db",
  postgres: "postgresql://user:password@localhost:5432/database",
  mysql: "mysql://user:password@localhost:3306/database",
};

const TYPES = [
  { id: "http", label: "HTTP / REST", icon: Globe2, config: { baseUrl: "https://api.example.com", headers: {} } },
  { id: "oauth2", label: "OAuth 2.0", icon: PlugZap, config: { tokenUrl: "https://auth.example.com/token", clientId: "", clientSecret: "" } },
  { id: "database", label: "Database", icon: Database, config: { driver: "sqlite", url: "file:data.db" } },
  { id: "redis", label: "Redis", icon: Server, config: { url: "redis://localhost:6379" } },
  { id: "rabbitmq", label: "RabbitMQ", icon: MessageSquare, config: { url: "amqp://localhost:5672", queue: "" } },
] as const;

export function IntegrationsPanel({ projectId, environment }: { projectId: string | null; environment: string }) {
  const [connections, setConnections] = useState<ConnectionRecord[]>([]);
  const [variables, setVariables] = useState<EnvironmentVariable[]>([]);
  const [type, setType] = useState<(typeof TYPES)[number]["id"]>("http");
  const [name, setName] = useState("");
  const [config, setConfig] = useState<Record<string, unknown>>({ baseUrl: "https://api.example.com", headers: {} });
  const [varKey, setVarKey] = useState("");
  const [varValue, setVarValue] = useState("");
  const [error, setError] = useState("");
  const [test, setTest] = useState("");

  const load = useCallback(async () => {
    setError("");
    if (projectId) {
      const [connectionsResult, variablesResult] = await Promise.all([
        client.connections.list(projectId),
        client.variables.list(projectId, environment),
      ]);
      if (connectionsResult.ok) setConnections(connectionsResult.data);
      else setError(failureMessage(connectionsResult.error));
      if (variablesResult.ok) setVariables(variablesResult.data);
      else setError(failureMessage(variablesResult.error));
    }
  }, [projectId, environment]);

  useEffect(() => { void load(); }, [load]);

  const createConnection = async (event: FormEvent) => {
    event.preventDefault();
    if (!projectId) return;
    const result = await client.connections.create(projectId, { name: name.trim() || type, type, config });
    if (result.ok) { setName(""); void load(); }
    else setError(failureMessage(result.error));
  };

  const runTest = async (id: string) => {
    const result = await client.connections.test(id);
    setTest(result.ok ? result.data.message : failureMessage(result.error));
  };

  const putVariable = async (event: FormEvent) => {
    event.preventDefault();
    if (!projectId) return;
    const result = await client.variables.put(projectId, environment, varKey.trim(), varValue);
    if (result.ok) { setVarKey(""); setVarValue(""); void load(); }
    else setError(failureMessage(result.error));
  };

  const removeVariable = async (key: string) => {
    if (!projectId) return;
    const result = await client.variables.remove(projectId, environment, key);
    if (result.ok) void load();
    else setError(failureMessage(result.error));
  };

  return (
    <div className="flex flex-col gap-4">
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {test ? <p className="rounded-md border bg-muted p-2 text-xs">{test}</p> : null}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base"><PlugZap /> Connections</CardTitle>
          <CardDescription>HTTP, OAuth2, databases, Redis and RabbitMQ. Secrets are encrypted at rest.</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow><TableHead>Name</TableHead><TableHead>Type</TableHead><TableHead>Hint</TableHead><TableHead className="text-right">Actions</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {connections.map((connection) => (
                <TableRow key={connection.id}>
                  <TableCell className="font-medium">{connection.name}</TableCell>
                  <TableCell><Badge variant="outline">{connection.type}</Badge></TableCell>
                  <TableCell className="text-muted-foreground">{connection.hint ?? "—"}</TableCell>
                  <TableCell className="flex justify-end gap-1">
                    <Button size="xs" variant="outline" onClick={() => void runTest(connection.id)}>Test</Button>
                    <Button size="xs" variant="ghost" onClick={() => void client.connections.remove(connection.id).then(() => load())}>
                      <Trash2 />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              {!connections.length ? <TableRow><TableCell colSpan={4} className="text-muted-foreground">No connections configured.</TableCell></TableRow> : null}
            </TableBody>
          </Table>

          <form onSubmit={createConnection} className="mt-3 grid gap-3">
            <div className="grid gap-2 md:grid-cols-2">
              <div className="flex flex-col gap-1">
                <Label>Type</Label>
                <Select value={type} onValueChange={(value) => {
                  const next = TYPES.find((item) => item.id === value);
                  setType(value as (typeof TYPES)[number]["id"]);
                  if (next) setConfig({ ...next.config });
                }}>
                  <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {TYPES.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="connection-name">Name</Label>
                <Input id="connection-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Primary database" />
              </div>
            </div>
            {type === "database" ? (
              <div className="flex flex-col gap-3 rounded-md border bg-muted/20 p-3">
                <div className="flex flex-col gap-1">
                  <Label>Driver</Label>
                  <Select
                    value={String(config.driver ?? "sqlite")}
                    onValueChange={(value) => setConfig({ driver: value, url: DB_URLS[String(value)] ?? "" })}
                  >
                    <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="sqlite">SQLite (local file)</SelectItem>
                        <SelectItem value="postgres">PostgreSQL</SelectItem>
                        <SelectItem value="mysql">MySQL / MariaDB</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="connection-url">
                    {config.driver === "sqlite" ? "Database file" : "Connection URL"}
                  </Label>
                  <Input
                    id="connection-url"
                    value={String(config.url ?? "")}
                    onChange={(event) => setConfig((current) => ({ ...current, url: event.target.value }))}
                    placeholder={DB_URLS[String(config.driver ?? "sqlite")]}
                  />
                  <p className="text-[11px] text-muted-foreground">
                    {config.driver === "sqlite"
                      ? "A relative path or file: URL. The file is created automatically if missing."
                      : "Include user, password, host, port and database. Credentials are encrypted at rest and never shown again."}
                  </p>
                </div>
              </div>
            ) : (
              <JsonEditor label="Configuration" value={config} onCommit={(value) => setConfig(value as Record<string, unknown>)} rows={5} compact />
            )}
            <div><Button type="submit" disabled={!projectId}>Add connection</Button></div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base"><Variable /> Environment variables</CardTitle>
          <CardDescription>Variables for the {environment} environment. Values are masked after saving.</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow><TableHead>Key</TableHead><TableHead>Value</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
            <TableBody>
              {variables.map((variable) => (
                <TableRow key={variable.key}>
                  <TableCell><code>{variable.key}</code></TableCell>
                  <TableCell className="text-muted-foreground">{variable.value}</TableCell>
                  <TableCell className="text-right">
                    <Button size="xs" variant="ghost" onClick={() => void removeVariable(variable.key)}><Trash2 /></Button>
                  </TableCell>
                </TableRow>
              ))}
              {!variables.length ? <TableRow><TableCell colSpan={3} className="text-muted-foreground">No variables for this environment.</TableCell></TableRow> : null}
            </TableBody>
          </Table>
          <form onSubmit={putVariable} className="mt-3 flex gap-2">
            <Input value={varKey} onChange={(e) => setVarKey(e.target.value)} placeholder="API_BASE_URL" required />
            <Input value={varValue} onChange={(e) => setVarValue(e.target.value)} placeholder="Value" required />
            <Button type="submit" disabled={!projectId}>Save</Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
