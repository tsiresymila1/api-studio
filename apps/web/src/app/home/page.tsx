"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, FolderPlus, Plus, Trash2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { client, failureMessage } from "@/lib/client";
import type { Environment, Project, StudioApi, Workspace } from "@/lib/types";
import { useConfirm } from "@/components/confirm-dialog";

export default function HomePage() {
  const router = useRouter();
  const confirm = useConfirm();
  const [sessionChecked, setSessionChecked] = useState(false);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [apisByProject, setApisByProject] = useState<Record<string, StudioApi[]>>({});
  const [liveByProject, setLiveByProject] = useState<Record<string, boolean>>({});
  const [environments, setEnvironments] = useState<Environment[]>([]);
  const [workspaceName, setWorkspaceName] = useState("");
  const [projectName, setProjectName] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!client.auth.session()) router.replace("/auth/login");
    else setSessionChecked(true);
  }, [router]);

  const loadWorkspaces = useCallback(async () => {
    const result = await client.workspaces.list();
    if (!result.ok) { setError(failureMessage(result.error)); return; }
    setWorkspaces(result.data);
    setWorkspaceId((current) => current ?? result.data[0]?.id ?? null);
  }, []);

  useEffect(() => { if (sessionChecked) void loadWorkspaces(); }, [sessionChecked, loadWorkspaces]);

  const loadProjects = useCallback(async () => {
    if (!workspaceId) { setProjects([]); return; }
    const result = await client.projects.list(workspaceId);
    if (!result.ok) return;
    setProjects(result.data);
    const entries = await Promise.all(result.data.map(async (project) => {
      const apis = await client.apis.list(workspaceId, project.id);
      const list = apis.ok ? apis.data : [];
      const envResult = await client.environments.list(project.id);
      if (project.id === result.data[0]?.id && envResult.ok) setEnvironments(envResult.data);
      const envName = envResult.ok ? envResult.data[0]?.name ?? "development" : "development";
      const live = (await Promise.all(list.map(async (api) => {
        const versions = await client.versions.list(api.id);
        return versions.ok && versions.data.some(
          (version) => version.environment === envName && version.active && !version.retired,
        );
      }))).some(Boolean);
      return [project.id, list, live] as const;
    }));
    setApisByProject(Object.fromEntries(entries.map(([id, list]) => [id, list])));
    setLiveByProject(Object.fromEntries(entries.map(([id, , live]) => [id, live])));
  }, [workspaceId]);

  useEffect(() => { void loadProjects(); }, [loadProjects]);

  const createWorkspace = async (event: FormEvent) => {
    event.preventDefault();
    const result = await client.workspaces.create(workspaceName.trim());
    if (result.ok) { setWorkspaceName(""); await loadWorkspaces(); setWorkspaceId(result.data.id); }
    else setError(failureMessage(result.error));
  };

  const createProject = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    const result = await client.projects.create(workspaceId, projectName.trim());
    if (result.ok) { setProjectName(""); await loadProjects(); }
    else setError(failureMessage(result.error));
  };

  const renameProject = async (project: Project) => {
    const name = window.prompt("Project name", project.name);
    if (!name || !name.trim()) return;
    const result = await client.projects.update(project.id, { name: name.trim() });
    if (result.ok) await loadProjects();
    else setError(failureMessage(result.error));
  };

  const deleteProject = async (project: Project) => {
    if (!(await confirm({
      title: `Delete project ${project.name}?`,
      description: "APIs, keys and integrations will be removed.",
      confirmLabel: "Delete project",
      destructive: true,
    }))) return;
    const result = await client.projects.remove(project.id);
    if (result.ok) await loadProjects();
    else setError(failureMessage(result.error));
  };

  if (!sessionChecked) return <main className="app-shell" />;

  return (
    <main className="min-h-screen p-6">
      <div className="mx-auto flex max-w-4xl flex-col gap-5">
        <header>
          <h1 className="text-2xl font-semibold">Workspaces</h1>
          <p className="text-sm text-muted-foreground">
            Choose a workspace, then open a project to start designing APIs.
          </p>
        </header>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Your workspaces</CardTitle>
            <CardDescription>Select a workspace to see its projects.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="grid gap-2 md:grid-cols-3">
              {workspaces.map((workspace) => (
                <button
                  key={workspace.id}
                  onClick={() => setWorkspaceId(workspace.id)}
                  className={`rounded-md border p-3 text-left text-sm transition-colors ${
                    workspace.id === workspaceId ? "border-primary bg-primary/5" : "hover:bg-muted"
                  }`}
                >
                  {workspace.name}
                </button>
              ))}
            </div>
            {!workspaces.length ? <p className="text-sm text-muted-foreground">No workspace yet.</p> : null}
            <form onSubmit={(event) => void createWorkspace(event)} className="flex gap-2">
              <Input value={workspaceName} onChange={(e) => setWorkspaceName(e.target.value)} placeholder="New workspace name" />
              <Button type="submit"><Plus /> Add workspace</Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><FolderPlus /> Projects</CardTitle>
            <CardDescription>
              {workspaces.find((item) => item.id === workspaceId)?.name ?? "No workspace selected"}
              {environments.length ? ` · ${environments.map((item) => item.name).join(", ")}` : ""}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="grid gap-2 md:grid-cols-2">
              {projects.map((project) => (
                <div key={project.id} className="flex flex-col gap-3 rounded-md border p-3">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      className="text-base font-medium hover:underline"
                      onClick={() => router.push(`/ws/${workspaceId}/project/${project.id}/endpoints`)}
                    >
                      {project.name}
                    </button>
                    <Badge className={liveByProject[project.id] ? "badge-live" : "badge-draft"}>
                      {liveByProject[project.id] ? "live" : "draft"}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {(apisByProject[project.id] ?? []).length} API(s)
                  </p>
                  <div className="flex gap-1">
                    <Button size="xs" onClick={() => router.push(`/ws/${workspaceId}/project/${project.id}/endpoints`)}>
                      Open <ArrowRight />
                    </Button>
                    <Button size="xs" variant="outline" onClick={() => void renameProject(project)}>Rename</Button>
                    <Button size="xs" variant="ghost" onClick={() => void deleteProject(project)}><Trash2 /></Button>
                  </div>
                </div>
              ))}
            </div>
            {!projects.length ? <p className="text-sm text-muted-foreground">No project in this workspace.</p> : null}
            <form onSubmit={(event) => void createProject(event)} className="flex gap-2">
              <Input value={projectName} onChange={(e) => setProjectName(e.target.value)} placeholder="New project name" disabled={!workspaceId} />
              <Button type="submit" disabled={!workspaceId}><Plus /> Add project</Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
