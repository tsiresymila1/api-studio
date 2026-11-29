"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Building2, FolderPlus, Plus, Trash2 } from "lucide-react";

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
import type { Environment, Project, Workspace } from "@/lib/types";
import { useConfirm } from "./confirm-dialog";

export function WorkspaceSection({
  workspaces,
  workspaceId,
  projects,
  projectId,
  environments,
  onWorkspaceCreated,
  onWorkspace,
  onProjectCreated,
  onProject,
  onProjectsChanged,
}: {
  workspaces: Workspace[];
  workspaceId: string | null;
  projects: Project[];
  projectId: string | null;
  environments: Environment[];
  onWorkspaceCreated: (workspace: Workspace) => void;
  onWorkspace: (id: string) => void;
  onProjectCreated: (project: Project) => void;
  onProject: (id: string) => void;
  onProjectsChanged: () => void;
}) {
  const confirm = useConfirm();
  const [workspaceName, setWorkspaceName] = useState("");
  const [projectName, setProjectName] = useState("");
  const [error, setError] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const loadProjects = useCallback(async () => {
    if (!workspaceId) return;
    const result = await client.projects.list(workspaceId);
    if (result.ok) onProjectsChanged();
    else setError(failureMessage(result.error));
  }, [workspaceId, onProjectsChanged]);

  useEffect(() => { void loadProjects(); }, [loadProjects]);

  const createWorkspace = async (event: FormEvent) => {
    event.preventDefault();
    const result = await client.workspaces.create(workspaceName.trim());
    if (result.ok) {
      onWorkspaceCreated(result.data);
      setWorkspaceName("");
    } else setError(failureMessage(result.error));
  };

  const createProject = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    const result = await client.projects.create(workspaceId, projectName.trim());
    if (result.ok) {
      onProjectCreated(result.data);
      setProjectName("");
    } else setError(failureMessage(result.error));
  };

  const saveRename = async (project: Project) => {
    const result = await client.projects.update(project.id, { name: renameValue.trim() });
    if (result.ok) {
      setRenaming(null);
      onProjectsChanged();
    } else setError(failureMessage(result.error));
  };

  const removeProject = async (project: Project) => {
    if (!(await confirm({
      title: `Delete project ${project.name}?`,
      description: "APIs, keys and integrations in this project will be removed. This cannot be undone.",
      confirmLabel: "Delete project",
      destructive: true,
    }))) return;
    const result = await client.projects.remove(project.id);
    if (result.ok) {
      if (project.id === projectId) onProject("");
      onProjectsChanged();
    } else setError(failureMessage(result.error));
  };

  return (
    <div className="admin-scroll-area h-full">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
        {error ? <p className="text-sm text-destructive">{error}</p> : null}

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><Building2 /> Workspaces</CardTitle>
            <CardDescription>Workspaces isolate teams and their projects.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
              {workspaces.map((workspace) => (
                <Button
                  key={workspace.id}
                  size="sm"
                  variant={workspace.id === workspaceId ? "default" : "outline"}
                  onClick={() => onWorkspace(workspace.id)}
                >
                  {workspace.name}
                </Button>
              ))}
            </div>
            {!workspaces.length ? <p className="text-sm text-muted-foreground">No workspace yet.</p> : null}
            <form onSubmit={createWorkspace} className="flex gap-2">
              <Input value={workspaceName} onChange={(e) => setWorkspaceName(e.target.value)} placeholder="New workspace" />
              <Button type="submit"><Plus /> Add workspace</Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><FolderPlus /> Projects</CardTitle>
            <CardDescription>
              {workspaceId ? "Projects in the selected workspace." : "Select a workspace first."}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Table>
              <TableHeader>
                <TableRow><TableHead>Name</TableHead><TableHead>Environments</TableHead><TableHead className="text-right">Actions</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {projects.map((project) => (
                  <TableRow key={project.id} className={project.id === projectId ? "bg-muted/50" : ""}>
                    <TableCell>
                      {renaming === project.id ? (
                        <Input
                          value={renameValue}
                          autoFocus
                          onChange={(e) => setRenameValue(e.target.value)}
                          onBlur={() => void saveRename(project)}
                          onKeyDown={(e) => { if (e.key === "Enter") void saveRename(project); }}
                        />
                      ) : (
                        <button className="font-medium hover:underline" onClick={() => onProject(project.id)}>
                          {project.name}
                        </button>
                      )}
                    </TableCell>
                    <TableCell>
                      {project.id === projectId
                        ? environments.map((item) => <Badge key={item.id} variant="outline" className="mr-1">{item.name}</Badge>)
                        : "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => { setRenaming(project.id); setRenameValue(project.name); }}
                      >
                        Rename
                      </Button>
                      <Button size="xs" variant="ghost" onClick={() => void removeProject(project)}>
                        <Trash2 />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {!projects.length ? <TableRow><TableCell colSpan={3} className="text-muted-foreground">No projects yet.</TableCell></TableRow> : null}
              </TableBody>
            </Table>
            <form onSubmit={createProject} className="flex gap-2">
              <Input value={projectName} onChange={(e) => setProjectName(e.target.value)} placeholder="New project" disabled={!workspaceId} />
              <Button type="submit" disabled={!workspaceId}><Plus /> Add project</Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
