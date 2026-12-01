"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Copy, KeyRound } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { StandaloneShell } from "@/components/StandaloneShell";
import { generateOpenApi } from "@api-studio/openapi-generator";
import { CONTROL_PLANE_URL, client, failureMessage } from "@/lib/client";
import type { ApiKeyRecord, Project, Session, StudioApi, Workspace } from "@/lib/types";

export default function DeveloperPage() {
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [apis, setApis] = useState<StudioApi[]>([]);
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [appName, setAppName] = useState("");
  const [appScopes, setAppScopes] = useState("");
  const [newKey, setNewKey] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const current = client.auth.session();
    if (!current) { router.replace("/auth/login"); return; }
    setSession(current);
  }, [router]);

  const load = useCallback(async () => {
    const ws = await client.workspaces.list();
    if (!ws.ok) return setError(failureMessage(ws.error));
    setWorkspaces(ws.data);
    const workspace = ws.data[0];
    if (!workspace) return;
    const ps = await client.projects.list(workspace.id);
    if (!ps.ok) return;
    setProjects(ps.data);
    const project = ps.data[0];
    if (!project) return;
    setProjectId(project.id);
    const [keysResult, apisResult] = await Promise.all([
      client.apiKeys.list(project.id),
      client.apis.list(workspace.id, project.id),
    ]);
    if (keysResult.ok) setKeys(keysResult.data);
    if (apisResult.ok) setApis(apisResult.data);
  }, []);

  useEffect(() => { if (session) void load(); }, [session, load]);

  const createApp = async (event: FormEvent) => {
    event.preventDefault();
    if (!projectId) return;
    const result = await client.apiKeys.create(
      projectId,
      appName.trim(),
      appScopes.split(",").map((item) => item.trim()).filter(Boolean),
    );
    if (result.ok) {
      setNewKey(result.data.key ?? "");
      setAppName("");
      const refreshed = await client.apiKeys.list(projectId);
      if (refreshed.ok) setKeys(refreshed.data);
    } else setError(failureMessage(result.error));
  };

  const requestToken = async (event: FormEvent) => {
    event.preventDefault();
    const result = await client.auth.clientToken(clientId.trim(), clientSecret.trim());
    if (result.ok) setToken(result.data.access_token);
    else setError(failureMessage(result.error));
  };

  return (
    <StandaloneShell active="developer" title="Developer portal">
      <div className="m-4 max-w-4xl">
        {error ? <p className="mb-3 text-sm text-destructive">{error}</p> : null}
        <Tabs defaultValue="apps">
          <TabsList>
            <TabsTrigger value="apps"><KeyRound /> Apps & keys</TabsTrigger>
            <TabsTrigger value="docs">API documentation</TabsTrigger>
          </TabsList>
          <TabsContent value="apps" className="mt-4 flex flex-col gap-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Your apps</CardTitle>
                <CardDescription>Create credentials for an application.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {newKey ? (
                  <div className="rounded-md border border-primary p-3">
                    <p className="text-sm font-medium">Copy this key now — it will not be shown again.</p>
                    <code className="mt-2 block break-all rounded bg-muted p-2 text-xs">{newKey}</code>
                    <Button size="sm" variant="outline" className="mt-2" onClick={() => void navigator.clipboard.writeText(newKey)}><Copy /> Copy</Button>
                  </div>
                ) : null}
                <ul className="flex flex-col gap-2">
                  {keys.map((key) => (
                    <li key={key.id} className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                      <span>{key.name}</span>
                      <span className="flex items-center gap-2">
                        <code className="text-xs text-muted-foreground">{key.prefix}…</code>
                        <Badge variant={key.revoked ? "destructive" : "secondary"}>{key.revoked ? "Revoked" : "Active"}</Badge>
                      </span>
                    </li>
                  ))}
                  {!keys.length ? <li className="text-sm text-muted-foreground">No apps yet.</li> : null}
                </ul>
                <form onSubmit={(event) => void createApp(event)} className="grid gap-2 md:grid-cols-[1fr_1fr_auto]">
                  <Input value={appName} onChange={(e) => setAppName(e.target.value)} placeholder="App name" required />
                  <Input value={appScopes} onChange={(e) => setAppScopes(e.target.value)} placeholder="read:users, write:users" />
                  <Button type="submit" disabled={!projectId}>Create app</Button>
                </form>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Access token (OAuth2 client credentials)</CardTitle>
                <CardDescription>Exchange the key prefix and secret for a 1-hour JWT.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <form onSubmit={(event) => void requestToken(event)} className="grid gap-2 md:grid-cols-[1fr_1fr_auto]">
                  <Input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="Key prefix" required />
                  <Input value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} placeholder="Key secret" required />
                  <Button type="submit">Get token</Button>
                </form>
                {token ? (
                  <div className="rounded-md border p-3">
                    <code className="block break-all text-xs">{token}</code>
                    <Button size="sm" variant="outline" className="mt-2" onClick={() => void navigator.clipboard.writeText(token)}><Copy /> Copy token</Button>
                  </div>
                ) : null}
              </CardContent>
            </Card>
          </TabsContent>
          <TabsContent value="docs" className="mt-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Available APIs</CardTitle>
                <CardDescription>OpenAPI documents generated from your endpoint contracts.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-2">
                {apis.map((api) => (
                  <div key={api.id} className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                    <span className="font-medium">{api.name} <Badge variant="outline">v{api.version}</Badge></span>
                    <Button size="xs" variant="outline" onClick={() => {
                      const doc = generateOpenApi(api as never, { servers: [CONTROL_PLANE_URL] });
                      const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
                      const url = URL.createObjectURL(blob);
                      const link = document.createElement("a");
                      link.href = url;
                      link.download = `${api.id}-openapi.json`;
                      link.click();
                      URL.revokeObjectURL(url);
                    }}>Download OpenAPI</Button>
                  </div>
                ))}
                {!apis.length ? <p className="text-sm text-muted-foreground">No APIs yet.</p> : null}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </StandaloneShell>
  );
}
