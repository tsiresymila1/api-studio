"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Building2,
  FolderPlus,
  Plus,
  Settings2,
  Trash2,
  UserRound,
  Workflow,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { client, failureMessage } from "@/lib/client";
import type { Environment, Project, Session, StudioApi, Workspace } from "@/lib/types";
import { useConfirm } from "../../components/confirm-dialog";

type HomeSection = "workspaces" | "projects" | "settings" | "account";

const NAV: Array<{ id: HomeSection; label: string; icon: typeof Building2 }> = [
  { id: "workspaces", label: "Workspaces", icon: Building2 },
  { id: "projects", label: "Projects", icon: FolderPlus },
  { id: "settings", label: "Settings", icon: Settings2 },
  { id: "account", label: "Account", icon: UserRound },
];

export default function HomePage() {
  const router = useRouter();
  const confirm = useConfirm();
  const [session, setSession] = useState<Session | null>(null);
  const [section, setSection] = useState<HomeSection>("workspaces");
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [environments, setEnvironments] = useState<Environment[]>([]);
  const [apisByProject, setApisByProject] = useState<Record<string, StudioApi[]>>({});
  const [liveByProject, setLiveByProject] = useState<Record<string, boolean>>({});
  const [workspaceName, setWorkspaceName] = useState("");
  const [projectName, setProjectName] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const current = client.auth.session();
    if (!current) { router.replace("/auth/login"); return; }
    setSession(current);
  }, [router]);

  const loadWorkspaces = useCallback(async () => {
    const result = await client.workspaces.list();
    if (!result.ok) { setError(failureMessage(result.error)); return; }
    setWorkspaces(result.data);
    setWorkspaceId((current) => current ?? result.data[0]?.id ?? null);
  }, []);

  useEffect(() => { if (session) void loadWorkspaces(); }, [session, loadWorkspaces]);

  const loadProjects = useCallback(async () => {
    if (!workspaceId) { setProjects([]); setEnvironments([]); return; }
    const result = await client.projects.list(workspaceId);
    if (!result.ok) return;
    setProjects(result.data);
    const envResult = await client.environments.list(result.data[0]?.id ?? "");
    if (envResult.ok) setEnvironments(envResult.data);
    const entries = await Promise.all(result.data.map(async (project) => {
      const apis = await client.apis.list(workspaceId, project.id);
      const list = apis.ok ? apis.data : [];
      const env = await client.environments.list(project.id);
      const envName = env.ok ? env.data[0]?.name ?? "development" : "development";
      const live = (await Promise.all(list.map(async (api) => {
        const versions = await client.versions.list(api.id);
        return versions.ok && versions.data.some(
          (version) => version.environment === envName && version.active && !version.retired,
        );
      }))).some(Boolean);
      return { id: project.id, list, live };
    }));
    setApisByProject(Object.fromEntries(entries.map((entry) => [entry.id, entry.list])));
    setLiveByProject(Object.fromEntries(entries.map((entry) => [entry.id, entry.live])));
  }, [workspaceId]);

  useEffect(() => { void loadProjects(); }, [loadProjects]);

  const openProject = (project: Project) => {
    if (workspaceId) window.location.href = `/ws/${workspaceId}/project/${project.id}`;
  };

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

  const signOut = async () => {
    await client.auth.logout();
    router.replace("/auth/login");
  };

  if (!session) return <main className="app-shell" />;

  return (
    <main className="admin-shell admin-shell-full">
      <aside className="admin-sidebar">
        <div className="admin-brand">
          <span className="admin-brand-mark"><Workflow size={18} /></span>
          <span>API Studio</span>
        </div>
        <nav className="admin-nav" aria-label="Workspace navigation">
          {NAV.map((item) => (
            <button
              key={item.id}
              className={`admin-nav-item ${section === item.id ? "active" : ""}`}
              onClick={() => setSection(item.id)}
            >
              <item.icon /> {item.label}
            </button>
          ))}
        </nav>
        <div className="admin-sidebar-footer">
          <span className="status-dot" />
          <span className="min-w-0 flex-1 truncate">{session.user.email}</span>
          <Button size="xs" variant="ghost" onClick={() => void signOut()} title="Sign out">Sign out</Button>
        </div>
      </aside>

      <div className="admin-center">
        <header className="admin-topbar">
          <div className="admin-breadcrumb">
            <strong>{NAV.find((item) => item.id === section)?.label ?? "Workspace"}</strong>
          </div>
          <div className="admin-top-actions">
            <Button size="sm" variant="outline" onClick={() => { window.location.href = "/developer"; }}>
              Developer portal
            </Button>
          </div>
        </header>

        <div className="admin-content admin-scroll-area">
          {error ? <p className="text-sm text-destructive">{error}</p> : null}

          {section === "workspaces" ? (
            <Card className="m-4">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Your workspaces</CardTitle>
                <CardDescription>Select a workspace to see its projects.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <div className="grid gap-2 md:grid-cols-3">
                  {workspaces.map((workspace) => (
                    <button
                      key={workspace.id}
                      onClick={() => { setWorkspaceId(workspace.id); setSection("projects"); }}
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
          ) : null}

          {section === "projects" ? (
            <Card className="m-4">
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
                        <button className="text-base font-medium hover:underline" onClick={() => openProject(project)}>
                          {project.name}
                        </button>
                        <Badge className={liveByProject[project.id] ? "badge-live" : "badge-draft"}>
                          {liveByProject[project.id] ? "live" : "draft"}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">{(apisByProject[project.id] ?? []).length} API(s)</p>
                      <div className="flex gap-1">
                        <Button size="xs" onClick={() => openProject(project)}>Open <ArrowRight /></Button>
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
          ) : null}

          {section === "settings" ? (
            <Card className="m-4">
              <CardHeader>
                <CardTitle className="text-base">Settings</CardTitle>
                <CardDescription>Appearance and developer tools.</CardDescription>
              </CardHeader>
              <CardContent className="flex gap-2">
                <Button onClick={() => { window.location.href = "/settings"; }}>Open settings</Button>
                <Button variant="outline" onClick={() => { window.location.href = "/developer"; }}>Developer portal</Button>
              </CardContent>
            </Card>
          ) : null}

          {section === "account" ? (
            <div className="m-4 flex flex-col gap-3">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Account</CardTitle>
                  <CardDescription>Your identity in this control plane.</CardDescription>
                </CardHeader>
                <CardContent>
                  <p className="font-medium">{session.user.name ?? "Studio user"}</p>
                  <p className="text-sm text-muted-foreground">{session.user.email}</p>
                </CardContent>
              </Card>
              <Button variant="destructive" className="self-start" onClick={() => void signOut()}>Sign out</Button>
            </div>
          ) : null}
        </div>
      </div>
    </main>
  );
}
