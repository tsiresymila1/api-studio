"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, Braces, Copy, KeyRound } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { generateOpenApi } from "@api-studio/openapi-generator";
import { CONTROL_PLANE_URL, client, failureMessage } from "@/lib/client";
import type { ApiKeyRecord, Project, Session, StudioApi, Workspace } from "@/lib/types";

export default function DeveloperPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"login" | "register">("login");
  const [error, setError] = useState("");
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

  useEffect(() => setSession(client.auth.session()), []);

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
      client.apis.list(workspace.id),
    ]);
    if (keysResult.ok) setKeys(keysResult.data);
    if (apisResult.ok) setApis(apisResult.data);
  }, []);

  useEffect(() => { if (session) void load(); }, [session, load]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    const result = mode === "login"
      ? await client.auth.login(email, password)
      : await client.auth.register(email, password);
    if (result.ok) setSession(client.auth.session());
    else setError(failureMessage(result.error));
  };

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
    setError("");
    const result = await client.auth.clientToken(clientId.trim(), clientSecret.trim());
    if (result.ok) setToken(result.data.access_token);
    else setError(failureMessage(result.error));
  };

  if (!session) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md items-center justify-center p-6">
        <Card className="w-full">
          <CardHeader>
            <CardTitle>Developer portal</CardTitle>
            <CardDescription>Sign in to manage your apps and API keys.</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" required />
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" required />
              {error ? <p className="text-sm text-destructive">{error}</p> : null}
              <Button type="submit">{mode === "login" ? "Sign in" : "Create account"}</Button>
              <Button type="button" variant="ghost" onClick={() => setMode(mode === "login" ? "register" : "login")}>
                {mode === "login" ? "No account? Register" : "Have an account? Sign in"}
              </Button>
              <Button type="button" variant="link" className="justify-start" onClick={() => { window.location.href = "/"; }}>
                <ArrowLeft /> Back to studio
              </Button>
            </form>
          </CardContent>
        </Card>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-4xl p-6">
      <header className="mb-5 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Developer portal</h1>
          <p className="text-sm text-muted-foreground">
            {workspaces[0]?.name ?? "Workspace"} / {projects.find((item) => item.id === projectId)?.name ?? "Project"}
          </p>
        </div>
        <Button variant="outline" onClick={() => { window.location.href = "/"; }}><ArrowLeft /> Studio</Button>
      </header>

      {error ? <p className="mb-3 text-sm text-destructive">{error}</p> : null}

      <Tabs defaultValue="apps">
        <TabsList>
          <TabsTrigger value="apps"><KeyRound /> Apps & keys</TabsTrigger>
          <TabsTrigger value="docs"><Braces /> API documentation</TabsTrigger>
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
                  <Button size="sm" variant="outline" className="mt-2" onClick={() => void navigator.clipboard.writeText(newKey)}>
                    <Copy /> Copy
                  </Button>
                </div>
              ) : null}
              <ul className="flex flex-col gap-2">
                {keys.map((key) => (
                  <li key={key.id} className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                    <span>{key.name}</span>
                    <span className="flex items-center gap-2">
                      <code className="text-xs text-muted-foreground">{key.prefix}…</code>
                      <Badge variant={key.revoked ? "destructive" : "secondary"}>
                        {key.revoked ? "Revoked" : "Active"}
                      </Badge>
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
                  <Button size="sm" variant="outline" className="mt-2" onClick={() => void navigator.clipboard.writeText(token)}>
                    <Copy /> Copy token
                  </Button>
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
                  }}>
                    Download OpenAPI
                  </Button>
                </div>
              ))}
              {!apis.length ? <p className="text-sm text-muted-foreground">No APIs published yet.</p> : null}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <p className="mt-4 text-xs text-muted-foreground">
        Endpoint scope example: <code>POST /hello</code> with required scope <code>read:users</code>.
      </p>
      <div className="mt-2 flex flex-col gap-1">
        <Label>Use the token</Label>
        <code className="break-all rounded bg-muted p-2 text-xs">
          curl -H &quot;Authorization: Bearer $TOKEN&quot; -X POST http://localhost:8787/apis/demo/execute -d &apos;{`{"environment":"dev","body":{"name":"Ada"}}`}&apos;
        </code>
      </div>
    </main>
  );
}
