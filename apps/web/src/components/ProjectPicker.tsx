"use client";

import { useState, type FormEvent } from "react";
import { Building2, ChevronDown, FolderPlus, Plus, Settings2 } from "lucide-react";
import { client, failureMessage } from "@/lib/client.ts";
import type { Environment, Project, Workspace } from "@/lib/types.ts";
import { JsonEditor, Notice } from "./ui.tsx";

export function ProjectPicker({
  workspaces,
  workspaceId,
  projects,
  projectId,
  environments,
  environment,
  onWorkspace,
  onProject,
  onEnvironment,
  onWorkspaceCreated,
  onProjectCreated,
  onEnvironmentUpdated,
}: {
  workspaces: Workspace[];
  workspaceId: string | null;
  projects: Project[];
  projectId: string | null;
  environments: Environment[];
  environment: string;
  onWorkspace: (id: string) => void;
  onProject: (id: string) => void;
  onEnvironment: (name: string) => void;
  onWorkspaceCreated: (workspace: Workspace) => void;
  onProjectCreated: (project: Project) => void;
  onEnvironmentUpdated: (environment: Environment) => void;
}) {
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [creatingProject, setCreatingProject] = useState(false);
  const [showConfig, setShowConfig] = useState(false);
  const [workspaceName, setWorkspaceName] = useState("");
  const [projectName, setProjectName] = useState("");
  const [error, setError] = useState("");

  const selectedEnvironment = environments.find(
    (entry) => entry.name.toLowerCase() === environment.toLowerCase(),
  );

  const createWorkspace = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    const result = await client.workspaces.create(workspaceName);
    if (result.ok) {
      setWorkspaceName("");
      setCreatingWorkspace(false);
      onWorkspaceCreated(result.data);
    } else setError(failureMessage(result.error));
  };

  const createProject = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    setError("");
    const result = await client.projects.create(workspaceId, projectName);
    if (result.ok) {
      setProjectName("");
      setCreatingProject(false);
      onProjectCreated(result.data);
    } else setError(failureMessage(result.error));
  };

  const saveConfig = async (config: unknown) => {
    if (!selectedEnvironment) return;
    setError("");
    if (config === null || typeof config !== "object" || Array.isArray(config)) {
      setError("Environment config must be a JSON object.");
      return;
    }
    const result = await client.environments.update(
      selectedEnvironment.id,
      config as Record<string, unknown>,
    );
    if (result.ok) onEnvironmentUpdated(result.data);
    else setError(failureMessage(result.error));
  };

  return (
    <div className="picker">
      <div className="sidebar-heading">PROJECT</div>
      <div className="picker-row">
        <div className="select-wrap">
          <Building2 size={14} />
          <select
            className="select"
            aria-label="Workspace"
            value={workspaceId ?? ""}
            onChange={(event) => onWorkspace(event.target.value)}
          >
            <option value="">{workspaces.length ? "Select workspace" : "No workspace"}</option>
            {workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>{workspace.name}</option>
            ))}
          </select>
          <ChevronDown size={13} />
        </div>
        <button
          className="icon-button"
          title="New workspace"
          aria-label="New workspace"
          onClick={() => setCreatingWorkspace((value) => !value)}
        >
          <Plus size={15} />
        </button>
      </div>
      {creatingWorkspace ? (
        <form className="inline-form" onSubmit={createWorkspace}>
          <input
            className="input"
            value={workspaceName}
            onChange={(event) => setWorkspaceName(event.target.value)}
            placeholder="Workspace name"
            required
            autoFocus
          />
          <button className="button button-small button-primary" type="submit">Create</button>
        </form>
      ) : null}

      <div className="picker-row">
        <div className="select-wrap">
          <FolderPlus size={14} />
          <select
            className="select"
            aria-label="Project"
            value={projectId ?? ""}
            disabled={!workspaceId}
            onChange={(event) => onProject(event.target.value)}
          >
            <option value="">{projects.length ? "Select project" : "No project"}</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>{project.name}</option>
            ))}
          </select>
          <ChevronDown size={13} />
        </div>
        <button
          className="icon-button"
          title="New project"
          aria-label="New project"
          disabled={!workspaceId}
          onClick={() => setCreatingProject((value) => !value)}
        >
          <Plus size={15} />
        </button>
      </div>
      {creatingProject ? (
        <form className="inline-form" onSubmit={createProject}>
          <input
            className="input"
            value={projectName}
            onChange={(event) => setProjectName(event.target.value)}
            placeholder="Project name"
            required
            autoFocus
          />
          <button className="button button-small button-primary" type="submit">Create</button>
        </form>
      ) : null}

      <div className="picker-row environment-row">
        <div className="select-wrap">
          <Settings2 size={14} />
          <select
            className="select"
            aria-label="Environment"
            value={environment}
            disabled={!projectId || environments.length === 0}
            onChange={(event) => onEnvironment(event.target.value)}
          >
            {(environments.length ? environments : [{ id: "", name: environment }]).map((entry) => (
              <option key={entry.id || entry.name} value={entry.name}>{entry.name}</option>
            ))}
          </select>
          <ChevronDown size={13} />
        </div>
        <button
          className="icon-button"
          title="Environment configuration"
          aria-label="Environment configuration"
          disabled={!selectedEnvironment}
          onClick={() => setShowConfig((value) => !value)}
        >
          <Settings2 size={15} />
        </button>
      </div>

      {showConfig && selectedEnvironment ? (
        <div className="inline-config">
          <JsonEditor
            label={`${selectedEnvironment.name} config`}
            value={selectedEnvironment.config}
            onCommit={saveConfig}
            rows={5}
            compact
            placeholder='{"DATABASE_URL": "…"}'
          />
          <span className="field-hint">Secrets are never read back from the server.</span>
        </div>
      ) : null}

      {error ? <Notice tone="error">{error}</Notice> : null}
    </div>
  );
}
