"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Building2,
  FileCode2,
  FolderPlus,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  UserRound,
  Workflow,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { client, failureMessage } from "@/lib/client";
import type { Environment, Project, Session, StudioApi, Workspace } from "@/lib/types";
import { useConfirm } from "@/components/confirm-dialog";

type HomeSection = "workspaces" | "projects" | "settings" | "account";
type EditorKind = "create-workspace" | "create-project" | "edit-workspace" | "edit-project" | null;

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
  const [editor, setEditor] = useState<EditorKind>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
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

  const openEditor = (kind: EditorKind, currentName = "", id: string | null = null) => {
    setError("");
    setName(currentName);
    setEditingId(id);
    setEditor(kind);
  };

  const submitEditor = async (event: FormEvent) => {
    event.preventDefault();
    const value = name.trim();
    if (!value) return;
    if (editor === "create-workspace") {
      const result = await client.workspaces.create(value);
      if (result.ok) { setEditor(null); await loadWorkspaces(); setWorkspaceId(result.data.id); }
      else setError(failureMessage(result.error));
    } else if (editor === "create-project" && workspaceId) {
      const result = await client.projects.create(workspaceId, value);
      if (result.ok) { setEditor(null); await loadProjects(); }
      else setError(failureMessage(result.error));
    } else if (editor === "edit-workspace" && editingId) {
      const result = await client.workspaces.update(editingId, value);
      if (result.ok) { setEditor(null); await loadWorkspaces(); }
      else setError(failureMessage(result.error));
    } else if (editor === "edit-project" && editingId) {
      const result = await client.projects.update(editingId, { name: value });
      if (result.ok) { setEditor(null); await loadProjects(); }
      else setError(failureMessage(result.error));
    }
  };

  const deleteWorkspace = async (workspace: Workspace) => {
    if (!(await confirm({
      title: `Delete workspace ${workspace.name}?`,
      description: "This action cannot be undone.",
      confirmLabel: "Delete workspace",
      destructive: true,
    }))) return;
    // Workspaces deletion is not exposed by the API yet.
    setError("Workspace deletion is not available yet.");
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

  const installCrm = async () => {
    const target = projects[0]?.id;
    if (!target) return;
    const result = await client.templates.crm(target);
    if (result.ok) {
      setError("");
      await loadProjects();
      window.location.href = `/ws/${workspaceId}/project/${target}/data`;
    } else setError(failureMessage(result.error));
  };

  const signOut = async () => {
    await client.auth.logout();
    router.replace("/auth/login");
  };

  if (!session) return <main className="app-shell" />;

  const editorTitle =
    editor === "create-workspace" ? "Create workspace" :
    editor === "create-project" ? "Create project" : "Edit";

  return (
    <main className="admin-shell admin-shell-full">
      <aside className="admin-sidebar">
        <div className="admin-brand">
          <span className="admin-brand-mark"><Workflow size={18} /></span>
          <span>API Studio</span>
        </div>
        <nav className="admin-nav" aria-label="Workspace navigation">
          <div className="admin-nav-label">Workspace</div>
          {NAV.slice(0, 2).map((item) => (
            <div key={item.id} className="flex items-center">
              <button
                className={`admin-nav-item flex-1 ${section === item.id ? "active" : ""}`}
                onClick={() => setSection(item.id)}
              >
                <item.icon /> {item.label}
              </button>
              {item.id === "workspaces" ? (
                <Button size="icon-xs" variant="ghost" title="Create workspace" aria-label="Create workspace" onClick={() => openEditor("create-workspace")}><Plus /></Button>
              ) : null}
              {item.id === "projects" ? (
                <Button size="icon-xs" variant="ghost" title="Create project" aria-label="Create project" disabled={!workspaceId} onClick={() => openEditor("create-project")}><Plus /></Button>
              ) : null}
            </div>
          ))}
          <div className="admin-nav-label">Preferences</div>
          {NAV.slice(2).map((item) => (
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
          <Button size="xs" variant="ghost" onClick={() => void signOut()}>Sign out</Button>
        </div>
      </aside>

      <div className="admin-center">
        <header className="admin-topbar">
          <div className="admin-breadcrumb"><strong>{NAV.find((item) => item.id === section)?.label ?? "Workspace"}</strong></div>
        </header>
        <div className="admin-content admin-scroll-area">
          {error ? <p className="m-4 text-sm text-destructive">{error}</p> : null}

          <div className="m-4 flex flex-col gap-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h1 className="text-xl font-semibold tracking-tight">
                  {section === "workspaces" ? "Choose a workspace" : section === "projects" ? "Your projects" : NAV.find((item) => item.id === section)?.label}
                </h1>
                <p className="text-sm text-muted-foreground">
                  {section === "workspaces"
                    ? "Workspaces keep teams, projects and APIs separated."
                    : section === "projects"
                      ? "Open a project to design, test and publish APIs."
                      : "Manage your account and preferences."}
                </p>
              </div>
              {section === "projects" ? (
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => void installCrm()} disabled={!projects.length}>
                    <Sparkles /> New CRM app
                  </Button>
                  <Button size="sm" onClick={() => openEditor("create-project")} disabled={!workspaceId}>
                    <Plus /> New project
                  </Button>
                </div>
              ) : null}
            </div>

            {section === "projects" ? (
              <div className="stat-grid">
                <Card><CardContent className="flex items-center gap-3 p-4">
                  <div className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary"><Building2 size={18} /></div>
                  <div><p className="text-xl font-semibold tabular-nums">{workspaces.length}</p><p className="text-xs text-muted-foreground">Workspaces</p></div>
                </CardContent></Card>
                <Card><CardContent className="flex items-center gap-3 p-4">
                  <div className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary"><FolderPlus size={18} /></div>
                  <div><p className="text-xl font-semibold tabular-nums">{projects.length}</p><p className="text-xs text-muted-foreground">Projects</p></div>
                </CardContent></Card>
                <Card><CardContent className="flex items-center gap-3 p-4">
                  <div className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary"><FileCode2 size={18} /></div>
                  <div><p className="text-xl font-semibold tabular-nums">{Object.values(apisByProject).reduce((sum, list) => sum + list.length, 0)}</p><p className="text-xs text-muted-foreground">APIs</p></div>
                </CardContent></Card>
                <Card><CardContent className="flex items-center gap-3 p-4">
                  <div className="flex size-9 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600"><Sparkles size={18} /></div>
                  <div><p className="text-xl font-semibold tabular-nums">{Object.values(liveByProject).filter(Boolean).length}</p><p className="text-xs text-muted-foreground">Live projects</p></div>
                </CardContent></Card>
              </div>
            ) : null}
          </div>

          {section === "workspaces" ? (
            <div className="mx-4 mb-4 grid gap-3 md:grid-cols-3">
              {workspaces.map((workspace) => (
                <Card
                  key={workspace.id}
                  className={`cursor-pointer transition-shadow hover:shadow-md ${workspace.id === workspaceId ? "border-primary ring-1 ring-primary" : ""}`}
                  onClick={() => { setWorkspaceId(workspace.id); setSection("projects"); }}
                >
                  <CardHeader className="pb-1">
                    <CardTitle className="flex items-center gap-2 text-base">
                      <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary"><Building2 size={16} /></span>
                      {workspace.name}
                    </CardTitle>
                    <CardDescription>{workspace.id === workspaceId ? "Current workspace" : "Select to manage projects"}</CardDescription>
                  </CardHeader>
                  <CardContent className="flex justify-end gap-1 pt-0">
                    <Button size="xs" variant="outline" onClick={(event) => { event.stopPropagation(); openEditor("edit-workspace", workspace.name, workspace.id); }}>Edit</Button>
                  </CardContent>
                </Card>
              ))}
            </div>
          ) : null}

          {section === "projects" ? (
            <div className="mx-4 mb-4 flex flex-col gap-3">
              <div className="relative max-w-sm">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search projects…"
                  className="pl-9"
                  aria-label="Search projects"
                />
              </div>
              <div className="grid gap-3 md:grid-cols-2">
              {projects
                .filter((project) => project.name.toLowerCase().includes(query.trim().toLowerCase()))
                .map((project) => (
                <Card key={project.id}>
                  <CardHeader className="pb-2">
                    <CardTitle className="flex items-center justify-between text-base">
                      <button className="hover:underline" onClick={() => openProject(project)}>{project.name}</button>
                      <Badge className={liveByProject[project.id] ? "badge-live" : "badge-draft"}>
                        {liveByProject[project.id] ? "live" : "draft"}
                      </Badge>
                    </CardTitle>
                    <CardDescription>{(apisByProject[project.id] ?? []).length} API(s)</CardDescription>
                  </CardHeader>
                  <CardContent className="flex gap-1">
                    <Button size="xs" onClick={() => openProject(project)}>Open <ArrowRight /></Button>
                    <Button size="xs" variant="outline" onClick={() => openEditor("edit-project", project.name)}>Edit</Button>
                    <Button size="xs" variant="ghost" title={`Delete ${project.name}`} aria-label={`Delete ${project.name}`} onClick={() => void deleteProject(project)}><Trash2 /></Button>
                  </CardContent>
                </Card>
              ))}
              </div>
              {!projects.length ? (
                <div className="empty-state rounded-lg border">
                  <div className="empty-state-icon"><FolderPlus size={20} /></div>
                  <div className="empty-state-title">No project yet</div>
                  <div className="empty-state-description">A project holds your APIs, keys and environments. Create your first one to get started.</div>
                  <Button size="sm" onClick={() => openEditor("create-project")} disabled={!workspaceId}><Plus /> Create project</Button>
                </div>
              ) : null}
            </div>
          ) : null}

          {section === "settings" ? (
            <div className="m-4 max-w-lg">
              <Card>
                <CardHeader><CardTitle className="text-base">Settings</CardTitle></CardHeader>
                <CardContent className="flex gap-2">
                  <Button onClick={() => { window.location.href = "/settings"; }}>Open settings</Button>
                  <Button variant="outline" onClick={() => { window.location.href = "/settings?tab=developer"; }}>Developer portal</Button>
                </CardContent>
              </Card>
            </div>
          ) : null}

          {section === "account" ? (
            <div className="m-4 max-w-lg">
              <Card>
                <CardHeader><CardTitle className="text-base">Account</CardTitle></CardHeader>
                <CardContent className="flex flex-col gap-3">
                  <div>
                    <p className="font-medium">{session.user.name ?? "Studio user"}</p>
                    <p className="text-sm text-muted-foreground">{session.user.email}</p>
                  </div>
                  <Button variant="outline" onClick={() => { window.location.href = "/settings?tab=account"; }}>Manage account</Button>
                </CardContent>
              </Card>
            </div>
          ) : null}
        </div>
      </div>

      <Dialog open={editor !== null} onOpenChange={(open) => { if (!open) setEditor(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editorTitle}</DialogTitle>
            <DialogDescription>Enter a name. You can change it later.</DialogDescription>
          </DialogHeader>
          <form onSubmit={(event) => void submitEditor(event)} className="flex flex-col gap-3">
            <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="Name" autoFocus />
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditor(null)}>Cancel</Button>
              <Button type="submit" disabled={!name.trim()}>{editor === "create-workspace" || editor === "create-project" ? "Create" : "Save"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </main>
  );
}
