"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Building2, FolderPlus, Plus, Search, Sparkles, Trash2, Workflow } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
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
import type { Environment, Project, Session, StudioApi, Workspace } from "@/lib/types";
import { useConfirm } from "@/components/confirm-dialog";

type HomeSection = "workspaces" | "projects" | "settings" | "account";
type EditorKind = "create-workspace" | "create-project" | "edit-workspace" | "edit-project" | null;

const NAV: Array<{ id: HomeSection; label: string; icon: typeof Building2 }> = [
  { id: "workspaces", label: "Workspaces", icon: Building2 },
  { id: "projects", label: "Projects", icon: FolderPlus },
  { id: "settings", label: "Settings", icon: Workflow },
  { id: "account", label: "Account", icon: Building2 },
];

export default function HomePage() {
  const router = useRouter();
  const confirm = useConfirm();
  const [session, setSession] = useState<Session | null>(null);
  const [section, setSection] = useState<HomeSection>("projects");
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [apisByProject, setApisByProject] = useState<Record<string, StudioApi[]>>({});
  const [liveByProject, setLiveByProject] = useState<Record<string, boolean>>({});
  const [editor, setEditor] = useState<EditorKind>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const current = client.auth.session();
    if (!current) router.replace("/auth/login");
    else setSession(current);
  }, [router]);

  const loadWorkspaces = useCallback(async () => {
    const result = await client.workspaces.list();
    if (!result.ok) { setError(failureMessage(result.error)); return; }
    setWorkspaces(result.data);
    setWorkspaceId((current) => current ?? result.data[0]?.id ?? null);
  }, []);

  useEffect(() => { if (session) void loadWorkspaces(); }, [session, loadWorkspaces]);

  const loadProjects = useCallback(async () => {
    if (!workspaceId) { setProjects([]); return; }
    const result = await client.projects.list(workspaceId);
    if (!result.ok) return;
    setProjects(result.data);
    const entries = await Promise.all(result.data.map(async (project) => {
      const apis = await client.apis.list(workspaceId, project.id);
      const list = apis.ok ? apis.data : [];
      const env = await client.environments.list(project.id);
      const envName = env.ok ? env.data[0]?.name ?? "development" : "development";
      const live = (await Promise.all(list.map(async (api) => {
        const versions = await client.versions.list(api.id);
        return versions.ok && versions.data.some((v) => v.environment === envName && v.active && !v.retired);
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
    setError(""); setName(currentName); setEditingId(id); setEditor(kind);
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

  const installCrm = async () => {
    const target = projects[0]?.id;
    if (!target) return;
    const result = await client.templates.crm(target);
    if (result.ok) window.location.href = `/ws/${workspaceId}/project/${target}/data`;
    else setError(failureMessage(result.error));
  };

  const removeProject = async (project: Project) => {
    if (!(await confirm({ title: `Delete ${project.name}?`, confirmLabel: "Delete", destructive: true }))) return;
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
          <div className="admin-nav-label">Workspace</div>
          {NAV.slice(0, 2).map((item) => (
            <button key={item.id} className={`admin-nav-item ${section === item.id ? "active" : ""}`} onClick={() => setSection(item.id)}>
              <item.icon /> {item.label}
            </button>
          ))}
          <div className="admin-nav-label">Preferences</div>
          {NAV.slice(2).map((item) => (
            <button key={item.id} className={`admin-nav-item ${section === item.id ? "active" : ""}`} onClick={() => setSection(item.id)}>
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
          <div className="admin-breadcrumb">
            <strong>{NAV.find((item) => item.id === section)?.label}</strong>
            {section === "projects" && workspaces.find((item) => item.id === workspaceId) ? (
              <><span className="sep">/</span><span>{workspaces.find((item) => item.id === workspaceId)?.name}</span></>
            ) : null}
          </div>
          <div className="admin-top-actions">
            {section === "projects" ? (
              <>
                <Button size="sm" variant="outline" onClick={() => void installCrm()} disabled={!projects.length}><Sparkles /> New CRM app</Button>
                <Button size="sm" onClick={() => openEditor("create-project")} disabled={!workspaceId}><Plus /> New project</Button>
              </>
            ) : null}
            {section === "workspaces" ? (
              <Button size="sm" onClick={() => openEditor("create-workspace")}><Plus /> New workspace</Button>
            ) : null}
          </div>
        </header>

        <div className="admin-content admin-scroll-area">
          {error ? <p className="mb-4 text-sm text-destructive">{error}</p> : null}

          <div className="mx-auto max-w-5xl">
            <div className="mb-5">
              <h1>{section === "projects" ? "Projects" : section === "workspaces" ? "Workspaces" : NAV.find((item) => item.id === section)?.label}</h1>
              <p className="text-sm text-muted-foreground">
                {section === "projects" ? "Open a project to design, test and publish APIs." : section === "workspaces" ? "Workspaces keep teams and projects separated." : "Manage your preferences."}
              </p>
            </div>

            {section === "projects" ? (
              <div className="flex flex-col gap-4">
                <div className="relative max-w-sm">
                  <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search projects…" className="pl-9" aria-label="Search projects" />
                </div>
                <div className="overflow-hidden rounded-md border bg-card">
                  <Table>
                    <TableHeader>
                      <TableRow><TableHead>Project</TableHead><TableHead>APIs</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Actions</TableHead></TableRow>
                    </TableHeader>
                    <TableBody>
                      {projects.filter((project) => project.name.toLowerCase().includes(query.trim().toLowerCase())).map((project) => (
                        <TableRow key={project.id} className="cursor-pointer" onClick={() => openProject(project)}>
                          <TableCell className="font-medium">{project.name}</TableCell>
                          <TableCell className="text-muted-foreground">{(apisByProject[project.id] ?? []).length}</TableCell>
                          <TableCell><Badge className={liveByProject[project.id] ? "badge-live" : "badge-draft"}>{liveByProject[project.id] ? "live" : "draft"}</Badge></TableCell>
                          <TableCell className="text-right">
                            <Button size="xs" variant="ghost" onClick={(event) => { event.stopPropagation(); openEditor("edit-project", project.name, project.id); }}>Edit</Button>
                            <Button size="xs" variant="ghost" aria-label={`Delete ${project.name}`} onClick={(event) => { event.stopPropagation(); void removeProject(project); }}><Trash2 /></Button>
                          </TableCell>
                        </TableRow>
                      ))}
                      {!projects.length ? <TableRow><TableCell colSpan={4} className="text-muted-foreground">No project in this workspace.</TableCell></TableRow> : null}
                    </TableBody>
                  </Table>
                </div>
              </div>
            ) : null}

            {section === "workspaces" ? (
              <div className="overflow-hidden rounded-md border bg-card">
                <Table>
                  <TableHeader><TableRow><TableHead>Name</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {workspaces.map((workspace) => (
                      <TableRow key={workspace.id} className="cursor-pointer" onClick={() => { setWorkspaceId(workspace.id); setSection("projects"); }}>
                        <TableCell className="font-medium">{workspace.name}{workspace.id === workspaceId ? <Badge variant="outline" className="ml-2">current</Badge> : null}</TableCell>
                        <TableCell className="text-right">
                          <Button size="xs" variant="ghost" onClick={(event) => { event.stopPropagation(); openEditor("edit-workspace", workspace.name, workspace.id); }}>Edit</Button>
                        </TableCell>
                      </TableRow>
                    ))}
                    {!workspaces.length ? <TableRow><TableCell colSpan={2} className="text-muted-foreground">No workspace yet.</TableCell></TableRow> : null}
                  </TableBody>
                </Table>
              </div>
            ) : null}

            {section === "settings" ? (
              <div className="flex gap-2">
                <Button onClick={() => { window.location.href = "/settings"; }}>Open settings</Button>
                <Button variant="outline" onClick={() => { window.location.href = "/settings?tab=developer"; }}>Developer portal</Button>
              </div>
            ) : null}

            {section === "account" ? (
              <div className="overflow-hidden rounded-md border bg-card p-5">
                <p className="font-medium">{session.user.name ?? "Studio user"}</p>
                <p className="text-sm text-muted-foreground">{session.user.email}</p>
                <Button variant="outline" className="mt-4" onClick={() => { window.location.href = "/settings?tab=account"; }}>Manage account <ArrowRight /></Button>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <Dialog open={editor !== null} onOpenChange={(open) => { if (!open) setEditor(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editor?.startsWith("create") ? "Create" : "Edit"} {editor?.endsWith("workspace") ? "workspace" : "project"}</DialogTitle>
            <DialogDescription>Enter a name. You can change it later.</DialogDescription>
          </DialogHeader>
          <form onSubmit={(event) => void submitEditor(event)} className="flex flex-col gap-3">
            <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="Name" autoFocus />
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditor(null)}>Cancel</Button>
              <Button type="submit">Save</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </main>
  );
}
