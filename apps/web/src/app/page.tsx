"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  addEdge,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
} from "@xyflow/react";
import gsap from "gsap";
import {
  Activity,
  Braces,
  Building2,
  Timer,
  Store,
  CirclePlay,
  CloudUpload,
  Database,
  Globe2,
  KeyRound,
  LogOut,
  Route,
  ScrollText,
  Settings2,
  ShieldCheck,
  Sun,
  Moon,
  UserRound,
  Workflow,
} from "lucide-react";
import { NODE_REGISTRY, type WorkflowNodeType } from "api-ir";

import { useTheme } from "next-themes";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ModeToggle } from "../components/mode-toggle";
import { AccessSection } from "../components/AccessSection";
import { useConfirm } from "../components/confirm-dialog";
import { EndpointsSection } from "../components/EndpointsSection";
import { MonitoringSection } from "../components/MonitoringSection";
import { ShortcutsDialog } from "../components/ShortcutsDialog";
import { ApiKeysPanel } from "../components/ApiKeysPanel";
import { AutomationSection } from "../components/AutomationSection";
import { ApiTree } from "../components/ApiTree";
import { AuditPanel } from "../components/AuditPanel";
import { EndpointEditor } from "../components/EndpointEditor";
import { PagesSection } from "../components/PagesSection";
import { DataSection } from "../components/DataSection";
import { EventsPanel } from "../components/EventsPanel";
import { NodeConfigPanel } from "../components/NodeConfigPanel";
import { OpenApiPanel } from "../components/OpenApiPanel";
import { ProjectPicker } from "../components/ProjectPicker";
import { MarketplaceSection } from "../components/MarketplaceSection";
import { PublishPanel } from "../components/PublishPanel";
import { TestRunner } from "../components/TestRunner";
import { ValidationPanel } from "../components/ValidationPanel";
import { WorkflowCanvas } from "../components/WorkflowCanvas";
import { client, failureMessage, type ConnectionRecord } from "../lib/client";
import {
  checkConnection,
  createFlowNode,
  duplicateFlowNode,
  fromFlow,
  toFlowEdges,
  toFlowNodes,
  type StudioNode,
} from "../lib/ir";
import type {
  Environment,
  Project,
  RightTab,
  Session,
  StudioApi,
  StudioEvent,
  ValidationIssue,
  Workspace,
} from "../lib/types";

const TABS: Array<{ id: RightTab; label: string; icon: typeof Settings2 }> = [
  { id: "config", label: "Config", icon: Settings2 },
  { id: "test", label: "Test", icon: CirclePlay },
  { id: "publish", label: "Publish", icon: CloudUpload },
  { id: "openapi", label: "OpenAPI", icon: Braces },
  { id: "events", label: "Events", icon: Activity },
  { id: "keys", label: "Keys", icon: KeyRound },
  { id: "audit", label: "Audit", icon: ScrollText },
];

type Section = "endpoints" | "workflows" | "data" | "access" | "monitoring" | "automation" | "marketplace" | "pages";

const SECTIONS: Array<{ id: Section; label: string; icon: typeof Route }> = [
  { id: "endpoints", label: "Endpoints", icon: Route },
  { id: "workflows", label: "Workflows", icon: Workflow },
  { id: "data", label: "Data", icon: Database },
  { id: "access", label: "Access", icon: ShieldCheck },
  { id: "monitoring", label: "Monitoring", icon: Activity },
  { id: "automation", label: "Automation", icon: Timer },
  { id: "marketplace", label: "Marketplace", icon: Store },
  { id: "pages", label: "Pages", icon: Globe2 },
];

export default function StudioPage() {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const confirm = useConfirm();
  const [section, setSection] = useState<Section>("workflows");
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [nodeModalOpen, setNodeModalOpen] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [environments, setEnvironments] = useState<Environment[]>([]);
  const [environment, setEnvironment] = useState("development");
  const [apis, setApis] = useState<StudioApi[]>([]);
  const [api, setApi] = useState<StudioApi | null>(null);
  const [endpointId, setEndpointId] = useState<string | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<StudioNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [status, setStatus] = useState("Ready");
  const [rightTab, setRightTab] = useState<RightTab>("config");
  const [events, setEvents] = useState<StudioEvent[]>([]);
  const [connected, setConnected] = useState(false);
  const [eventError, setEventError] = useState("");
  const [notice, setNotice] = useState("");
  const [runSignal, setRunSignal] = useState(0);
  const [versionTick, setVersionTick] = useState(0);
  const [connections, setConnections] = useState<ConnectionRecord[]>([]);

  const contentRef = useRef<HTMLDivElement | null>(null);
  const eventsDisposer = useRef<(() => void) | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipAutosave = useRef(true);

  useEffect(() => {
    setSession(client.auth.session());
    setSessionReady(true);
  }, []);

  const refreshApis = useCallback(async (workspace: string | null) => {
    const result = await client.apis.list(workspace ?? undefined);
    if (result.ok) setApis(result.data);
    else setNotice(failureMessage(result.error));
  }, []);

  useEffect(() => {
    if (!session) return;
    let active = true;
    void client.workspaces.list().then((result) => {
      if (!active || !result.ok) return;
      setWorkspaces(result.data);
      setWorkspaceId((current) => current ?? result.data[0]?.id ?? null);
    });
    return () => { active = false; };
  }, [session]);

  useEffect(() => {
    if (!workspaceId) return;
    let active = true;
    void Promise.all([
      client.projects.list(workspaceId),
      client.apis.list(workspaceId),
    ]).then(([projectsResult, apisResult]) => {
      if (!active) return;
      if (projectsResult.ok) {
        setProjects(projectsResult.data);
        setProjectId((current) => current ?? projectsResult.data[0]?.id ?? null);
      }
      if (apisResult.ok) {
        setApis(apisResult.data);
        setApi((current) => current ?? apisResult.data[0] ?? null);
        setEndpointId((current) => current ?? apisResult.data[0]?.endpoints[0]?.id ?? null);
      }
    });
    return () => { active = false; };
  }, [workspaceId]);

  const refreshProjects = useCallback(async () => {
    if (!workspaceId) return;
    const result = await client.projects.list(workspaceId);
    if (result.ok) setProjects(result.data);
  }, [workspaceId]);

  useEffect(() => {
    const path = window.location.pathname;
    if (path === "/" || path === "/?") {
      // Show landing page when no project selected
      return;
    }
    const wsMatch = path.match(/^\/ws\/([^/]+)\/project\/([^/]+)(?:\/([^/]+))?/);
    if (wsMatch) {
      setWorkspaceId(wsMatch[1]!);
      setProjectId(wsMatch[2]!);
      if (wsMatch[3] && SECTIONS.some((item) => item.id === wsMatch[3])) {
        setSection(wsMatch[3] as Section);
      }
      return;
    }
    const match = path.match(/^\/workspace\/project\/([^/]+)(?:\/([^/]+))?/);
    if (match) {
      setProjectId(match[1]!);
      if (match[2] && SECTIONS.some((item) => item.id === match[2])) {
        setSection(match[2] as Section);
      }
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const requested = params.get("page");
    if (requested && SECTIONS.some((item) => item.id === requested)) {
      setSection(requested as Section);
    }
    const requestedProject = params.get("projectId");
    if (requestedProject) setProjectId(requestedProject);
    const requestedWorkspace = params.get("workspaceId");
    if (requestedWorkspace) setWorkspaceId(requestedWorkspace);
  }, []);

  useEffect(() => {
    const path = window.location.pathname;
    const wsMatch = path.match(/^\/ws\/([^/]+)\/project\/([^/]+)\/([^/]+)/);
    if (wsMatch && wsMatch[3] === section && wsMatch[2] === projectId) return;
    const oldMatch = path.match(/^\/workspace\/project\/([^/]+)\/([^/]+)/);
    if (oldMatch && oldMatch[2] === section && oldMatch[1] === projectId && !workspaceId) return;
    const next = workspaceId && projectId
      ? `/ws/${workspaceId}/project/${projectId}/${section}`
      : projectId
        ? `/workspace/project/${projectId}/${section}`
        : `/?page=${section}`;
    window.history.replaceState(null, "", next);
  }, [section, projectId, workspaceId]);

  useEffect(() => {
    if (!projectId) return;
    let active = true;
    void client.environments.list(projectId).then((result) => {
      if (!active || !result.ok) return;
      setEnvironments(result.data);
      if (result.data.some((item) => item.name === environment)) return;
      if (result.data[0]) setEnvironment(result.data[0].name);
    });
    return () => { active = false; };
  }, [projectId, environment]);

  useEffect(() => {
    const endpoint = api?.endpoints.find((item) => item.id === endpointId) ?? api?.endpoints[0] ?? null;
    if (!endpoint) return;
    skipAutosave.current = true;
    setNodes(toFlowNodes(endpoint.workflow));
    setEdges(toFlowEdges(endpoint.workflow));
    setSelectedNodeId(null);
    setIssues([]);
  }, [api?.id, endpointId, setNodes, setEdges]);

  const saveApi = useCallback(async (definition: StudioApi): Promise<boolean> => {
    const result = await client.apis.update(definition.id, definition);
    if (!result.ok) {
      setNotice(failureMessage(result.error));
      return false;
    }
    setApi(result.data);
    void refreshApis(workspaceId);
    return true;
  }, [refreshApis, workspaceId]);

  const saveNow = useCallback(() => {
    if (!api || !endpointId) return;
    void saveApi({
      ...api,
      endpoints: api.endpoints.map((item) =>
        item.id === endpointId ? { ...item, workflow: fromFlow(nodes, edges) } : item,
      ),
    }).then((ok) => setStatus(ok ? "Saved (shortcut)" : "Save failed"));
  }, [api, endpointId, edges, nodes, saveApi]);

  useEffect(() => {
    if (skipAutosave.current) {
      skipAutosave.current = false;
      return;
    }
    if (!api || !endpointId) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      const workflow = fromFlow(nodes, edges);
      void saveApi({
        ...api,
        endpoints: api.endpoints.map((item) =>
          item.id === endpointId ? { ...item, workflow } : item,
        ),
      }).then((ok) => setStatus(ok ? "All changes saved" : "Save failed"));
    }, 900);
    return () => { if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, [nodes, edges, api, endpointId, saveApi]);

  useEffect(() => {
    if (!session) return;
    eventsDisposer.current?.();
    eventsDisposer.current = client.events(
      (event) => setEvents((current) => [event, ...current].slice(0, 50)),
      (message) => { setEventError(message); setConnected(false); },
    );
    setConnected(true);
    return () => { eventsDisposer.current?.(); eventsDisposer.current = null; };
  }, [session]);

  useEffect(() => {
    if (!contentRef.current) return;
    const context = gsap.context(() => {
      gsap.fromTo(
        ".admin-pane",
        { opacity: 0, y: 8 },
        { opacity: 1, y: 0, duration: 0.35, stagger: 0.05, ease: "power2.out" },
      );
    }, contentRef);
    return () => context.revert();
  }, [session]);

  const handleConnect = useCallback((connection: Connection) => {
    const check = checkConnection(connection, nodes, edges);
    if (!check.valid) {
      setNotice(check.reason ?? "Connection rejected.");
      return;
    }
    setEdges((current) => addEdge({ ...connection, animated: true }, current));
    setNotice("Connection created");
  }, [edges, nodes, setEdges]);

  const handleAddNode = useCallback((type: WorkflowNodeType) => {
    const created = createFlowNode(type, {
      x: 140 + nodes.length * 34,
      y: 120 + nodes.length * 26,
    });
    setNodes((current) => [...current, created]);
    setSelectedNodeId(created.id);
    setNotice(`${NODE_REGISTRY[type].label} added`);
  }, [nodes.length, setNodes]);

  const handleConfigChange = useCallback((field: string, value: unknown) => {
    if (!selectedNodeId) return;
    setNodes((current) => current.map((node) =>
      node.id === selectedNodeId
        ? { ...node, data: { ...node.data, config: { ...node.data.config, [field]: value } } }
        : node,
    ));
  }, [selectedNodeId, setNodes]);

  const handleDeleteNode = useCallback(() => {
    if (!selectedNodeId) return;
    setNodes((current) => current.filter((node) => node.id !== selectedNodeId));
    setEdges((current) => current.filter((edge) =>
      edge.source !== selectedNodeId && edge.target !== selectedNodeId,
    ));
    setSelectedNodeId(null);
  }, [selectedNodeId, setEdges, setNodes]);

  const handleDuplicate = useCallback(() => {
    if (!selectedNodeId) return;
    const source = nodes.find((node) => node.id === selectedNodeId);
    if (!source) return;
    const copy = duplicateFlowNode(source);
    setNodes((current) => [...current, copy]);
    setSelectedNodeId(copy.id);
  }, [nodes, selectedNodeId, setNodes]);

  const handleReconnect = useCallback((oldEdge: Edge, connection: Connection) => {
    const check = checkConnection(connection, nodes, edges.filter((edge) => edge.id !== oldEdge.id));
    if (!check.valid) {
      setNotice(check.reason ?? "Connection rejected.");
      return;
    }
    setEdges((current) => current.map((edge) => edge.id === oldEdge.id
      ? { ...edge, ...connection, animated: true }
      : edge));
    setNotice("Connection moved");
  }, [edges, nodes, setEdges]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const modifier = event.metaKey || event.ctrlKey;
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable);
      const key = event.key.toLowerCase();

      if (modifier && key === "k") {
        event.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (!modifier && (event.key === "?" || (event.shiftKey && event.key === "/")) && !typing) {
        event.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      if (!modifier) {
        if (typing) return;
        if ((event.key === "Delete" || event.key === "Backspace") && section === "workflows" && selectedNodeId) {
          event.preventDefault();
          handleDeleteNode();
          setNodeModalOpen(false);
        } else if (event.key === "Enter" && section === "workflows" && selectedNodeId && !nodeModalOpen) {
          event.preventDefault();
          setNodeModalOpen(true);
        }
        return;
      }
      if (key === "s") {
        event.preventDefault();
        saveNow();
      } else if (event.key === "Enter") {
        event.preventDefault();
        setSection("workflows");
        setRightTab("test");
        setRunSignal((value) => value + 1);
      } else if (event.shiftKey && key === "p") {
        event.preventDefault();
        setRightTab("publish");
      } else if (key === "d" && section === "workflows" && selectedNodeId) {
        event.preventDefault();
        handleDuplicate();
      } else if (["1", "2", "3", "4", "5", "6", "7", "8"].includes(event.key)) {
        event.preventDefault();
        const next = SECTIONS[Number(event.key) - 1];
        if (next) {
          setSection(next.id);
          setRightTab(next.id === "access" ? "keys" : next.id === "monitoring" ? "events" : "config");
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleDeleteNode, handleDuplicate, nodeModalOpen, saveNow, section, selectedNodeId]);

  const runValidation = useCallback(async () => {
    if (!api) return;
    const result = await client.apis.validate(api.id);
    if (result.ok) {
      setIssues(result.data.issues);
      setStatus(result.data.issues.length ? `${result.data.issues.length} issues` : "Workflow valid");
    } else setNotice(failureMessage(result.error));
  }, [api]);

  const runCompile = useCallback(async () => {
    if (!api) return;
    const result = await client.apis.compile(api.id, endpointId ?? undefined);
    if (result.ok) {
      setIssues(result.data.issues);
      setStatus("Plan compiled");
    } else setNotice(failureMessage(result.error));
  }, [api, endpointId]);

  const selectedNode = useMemo(
    () => nodes.find((node) => node.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId],
  );
  const currentEndpoint = useMemo(
    () => api?.endpoints.find((item) => item.id === endpointId) ?? api?.endpoints[0] ?? null,
    [api, endpointId],
  );

    const signOut = async () => {
    if (!(await confirm({
      title: "Sign out of API Studio?",
      description: "You will need to sign in again to access this workspace.",
      confirmLabel: "Sign out",
      destructive: true,
    }))) return;
    await client.auth.logout();
    setSession(null);
    setApi(null);
    setApis([]);
  };

  useEffect(() => {
    if (sessionReady && !session) router.replace("/auth/login");
  }, [sessionReady, session, router]);

  if (!sessionReady || !session) {
    return (
      <main className="app-shell flex min-h-screen items-center justify-center">
        <p className="text-sm text-muted-foreground">Loading API Studio…</p>
      </main>
    );
  }

  return (
    <main className="admin-shell">
      <aside className="admin-sidebar">
        <div className="admin-brand">
          <span className="admin-brand-mark"><Workflow size={18} /></span>
          <span>API Studio</span>
        </div>
        <nav className="admin-nav" aria-label="Main navigation">
          <div className="admin-nav-label">Build</div>
          {SECTIONS.slice(0, 3).map((item) => (
            <button
              key={item.id}
              className={`admin-nav-item ${section === item.id ? "active" : ""}`}
              onClick={() => {
                setSection(item.id);
                setRightTab("config");
              }}
            >
              <item.icon /> {item.label}
            </button>
          ))}
          <div className="admin-nav-label">Manage</div>
          {SECTIONS.slice(3, 5).map((item) => (
            <button
              key={item.id}
              className={`admin-nav-item ${section === item.id ? "active" : ""}`}
              onClick={() => {
                setSection(item.id);
                if (item.id === "access") setRightTab("keys");
                if (item.id === "monitoring") setRightTab("events");
              }}
            >
              <item.icon /> {item.label}
            </button>
          ))}
          <div className="admin-nav-label">Extend</div>
          {SECTIONS.slice(5).map((item) => (
            <button
              key={item.id}
              className={`admin-nav-item ${section === item.id ? "active" : ""}`}
              onClick={() => setSection(item.id)}
            >
              <item.icon /> {item.label}
            </button>
          ))}
          <button className="admin-nav-item" onClick={() => { window.location.href = "/home"; }}>
            <Building2 /> Back to projects
          </button>
        </nav>
        <div className="admin-sidebar-section">
          <ProjectPicker
            workspaces={workspaces}
            workspaceId={workspaceId}
            projects={projects}
            projectId={projectId}
            environments={environments}
            environment={environment}
            onWorkspace={(id) => { setWorkspaceId(id); setProjectId(null); setApi(null); }}
            onProject={(id) => { setProjectId(id); setApi(null); }}
            onEnvironment={setEnvironment}
            onWorkspaceCreated={(item) => { setWorkspaces((current) => [...current, item]); setWorkspaceId(item.id); }}
            onProjectCreated={(item) => { setProjects((current) => [...current, item]); setProjectId(item.id); }}
            onEnvironmentUpdated={(item) =>
              setEnvironments((current) => current.map((entry) => entry.id === item.id ? item : entry))
            }
          />
        </div>
        <div className="admin-sidebar-section admin-sidebar-grow">
          <ApiTree
            apis={apis}
            api={api}
            apiId={api?.id ?? null}
            endpointId={endpointId}
            workspaceId={workspaceId}
            projectId={projectId}
            onSelectApi={(id) => {
              const found = apis.find((item) => item.id === id) ?? null;
              setApi(found);
              setEndpointId(found?.endpoints[0]?.id ?? null);
              setIssues([]);
            }}
            onSelectEndpoint={setEndpointId}
            onApisChanged={() => void refreshApis(workspaceId)}
            onSaveApi={saveApi}
          />
        </div>
        <div className="admin-sidebar-footer">
          <span className="status-dot" />
          <DropdownMenu>
            <DropdownMenuTrigger
              className="flex min-w-0 flex-1 items-center gap-2 rounded-md p-1 text-left hover:bg-muted"
              aria-label="Account menu"
            >
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                  {(session.user.name ?? session.user.email).trim().charAt(0).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-medium">{session.user.name ?? "Studio user"}</span>
                  <span className="block truncate text-[10px] text-muted-foreground">{session.user.email}</span>
                </span>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" className="w-56">
              <DropdownMenuGroup>
                <DropdownMenuLabel>
                  <span className="block truncate">{session.user.email}</span>
                </DropdownMenuLabel>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => { window.location.href = "/settings"; }}>
                <UserRound /> Account & settings
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => { window.location.href = "/home"; }}>
                <Building2 /> Workspace & projects
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => { window.location.href = "/developer"; }}>
                <Braces /> Developer portal
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}>
                {resolvedTheme === "dark" ? <Sun /> : <Moon />}
                {resolvedTheme === "dark" ? "Light theme" : "Dark theme"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => void signOut()}>
                <LogOut /> Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </aside>

      <div className="admin-center">
        <header className="admin-topbar">
          <div className="admin-breadcrumb">
            <button className="hover:underline" onClick={() => { window.location.href = "/home"; }} title="Back to projects">
              {workspaces.find((item) => item.id === workspaceId)?.name ?? "Workspace"}
            </button>
            <span className="sep">/</span>
            <button className="hover:underline" onClick={() => { window.location.href = "/home"; }} title="Back to projects">
              {projects.find((item) => item.id === projectId)?.name ?? "Project"}
            </button>
            <span className="sep">/</span>
            <strong>{api?.name ?? "No API"}</strong>
          </div>
          <div className="admin-top-actions">
            <Badge variant="secondary">{environment}</Badge>
            <Select
              value={api?.runtime ?? "local"}
              onValueChange={(value) => {
                if (!api) return;
                void saveApi({ ...api, runtime: value as "local" | "rust" | "elixir" });
              }}
            >
              <SelectTrigger className="h-8 w-28" aria-label="Execution runtime">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="local">Local</SelectItem>
                  <SelectItem value="rust">Rust</SelectItem>
                  <SelectItem value="elixir">Elixir</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
            <Button size="sm" onClick={() => setRightTab("test")}>
              <CirclePlay data-icon="inline-start" /> Test
            </Button>
            <Button size="sm" variant="outline" onClick={() => setRightTab("publish")}>
              <CloudUpload data-icon="inline-start" /> Publish
            </Button>
            <ModeToggle />
          </div>
        </header>

        <div className="admin-content" ref={contentRef}>
          <>
              {section === "workflows" ? (
                <section className="admin-pane admin-workarea">
                  <WorkflowCanvas
                    nodes={nodes}
                    edges={edges}
                    selectedNodeId={selectedNodeId}
                    focusNodeId={focusNodeId}
                    onNodesChange={onNodesChange}
                    onEdgesChange={onEdgesChange}
                    onConnect={handleConnect}
                    onReconnect={handleReconnect}
                    onConnectionRejected={setNotice}
                    onSelectNode={setSelectedNodeId}
                    onNodeOpen={() => setNodeModalOpen(true)}
                    onAddNode={handleAddNode}
                    onDuplicate={handleDuplicate}
                    onDelete={handleDeleteNode}
                  />
                </section>
              ) : null}
              {section === "endpoints" ? (
                <section className="admin-pane admin-workarea admin-scroll-area">
                  <EndpointsSection
                    api={api}
                    endpointId={endpointId}
                    environment={environment}
                    versionTick={versionTick}
                    onSelect={setEndpointId}
                    onSave={saveApi}
                  />
                </section>
              ) : null}
              {section === "data" ? (
            <section className="admin-pane admin-workarea admin-scroll-area">
              <DataSection projectId={projectId} workspaceId={workspaceId} />
            </section>
          ) : null}
          {section === "access" ? (
                <section className="admin-pane admin-workarea admin-scroll-area">
                  <AccessSection workspaceId={workspaceId} projectId={projectId} environment={environment} />
                </section>
              ) : null}
              {section === "monitoring" ? (
                <section className="admin-pane admin-workarea admin-pane-fixed">
                  <MonitoringSection workspaceId={workspaceId} events={events} />
                </section>
              ) : null}
              {section === "pages" ? (
            <section className="admin-pane admin-workarea">
              <PagesSection projectId={projectId} workspaceId={workspaceId} />
            </section>
          ) : null}
          {section === "automation" ? (
                <section className="admin-pane admin-workarea">
                  <AutomationSection apiId={api?.id ?? null} workspaceId={workspaceId} />
                </section>
              ) : null}
          </>
        </div>

        <footer className="admin-statusbar">
          <span>{notice || status}</span>
          <span className="muted">{nodes.length} nodes · {edges.length} connections</span>
          <button className="link-button" onClick={() => setShortcutsOpen(true)}>⌘K commands · ? shortcuts</button>
          <span className="muted">{events.length} events</span>
        </footer>
      </div>

      <aside className="admin-inspector">
        <div className="admin-inspector-head">
          <span className="admin-inspector-title">Inspector</span>
          <span className="muted truncate">{currentEndpoint ? `${currentEndpoint.method} ${currentEndpoint.path}` : "No endpoint"}</span>
        </div>
        <div className="admin-tabs" role="tablist" aria-label="Inspector sections">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              role="tab"
              aria-selected={rightTab === tab.id}
              className={`admin-tab ${rightTab === tab.id ? "active" : ""}`}
              onClick={() => setRightTab(tab.id)}
              title={tab.label}
            >
              <tab.icon size={14} />
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
        <div className="admin-inspector-body">
          {rightTab === "config" && (
            <>
              <EndpointEditor
                endpoint={currentEndpoint}
                onChange={(patch) => {
                  if (!api || !currentEndpoint) return;
                  void saveApi({
                    ...api,
                    endpoints: api.endpoints.map((item) =>
                      item.id === currentEndpoint.id ? { ...item, ...patch } : item,
                    ),
                  });
                }}
                onDirty={() => setStatus("Unsaved changes")}
              />
              <NodeConfigPanel
                node={selectedNode}
                issues={issues}
                onChange={handleConfigChange}
                onDelete={handleDeleteNode}
                connections={connections}
              />
              <ValidationPanel
                issues={issues}
                status={status}
                disabled={!api}
                onValidate={runValidation}
                onCompile={runCompile}
                onFocus={(id) => { setFocusNodeId(id); setSelectedNodeId(id); }}
              />
            </>
          )}
          {rightTab === "test" && (
            <TestRunner
              apiId={api?.id ?? null}
              endpoint={currentEndpoint}
              environment={environment}
              runSignal={runSignal}
              onPublish={() => setRightTab("publish")}
            />
          )}
          {rightTab === "publish" && (
            <PublishPanel
              api={api}
              endpointId={endpointId}
              environment={environment}
              environments={environments}
              onPublished={(version) => {
                setStatus(`Published ${version}`);
                setVersionTick((tick) => tick + 1);
                void refreshApis(workspaceId);
              }}
              onVersionChanged={() => {
                setVersionTick((tick) => tick + 1);
                void refreshApis(workspaceId);
              }}
            />
          )}
          {rightTab === "openapi" && <OpenApiPanel api={api} />}
          {rightTab === "events" && (
            <EventsPanel
              events={events}
              connected={connected}
              error={eventError}
              onStart={() => {
                eventsDisposer.current?.();
                eventsDisposer.current = client.events(
                  (event) => setEvents((current) => [event, ...current].slice(0, 50)),
                  setEventError,
                );
                setConnected(true);
              }}
              onStop={() => {
                eventsDisposer.current?.();
                eventsDisposer.current = null;
                setConnected(false);
              }}
            />
          )}
          {rightTab === "keys" && <ApiKeysPanel projectId={projectId} />}
          {rightTab === "audit" && <AuditPanel workspaceId={workspaceId} />}
        </div>
      </aside>

      <Dialog open={nodeModalOpen && selectedNode !== null} onOpenChange={setNodeModalOpen}>
        <DialogContent
          className="flex h-[82vh] max-h-[82vh] flex-col overflow-hidden"
          style={{ width: "min(1024px, 95vw)", maxWidth: "none" }}
        >
          <DialogHeader>
            <DialogTitle>Configure {selectedNode?.data.label ?? "node"}</DialogTitle>
            <DialogDescription>
              Set the inputs and behaviour of this node. Changes are saved with the API.
            </DialogDescription>
          </DialogHeader>
          <div className="grid min-h-0 flex-1 grid-cols-2 gap-4 overflow-y-auto pr-1">
            <NodeConfigPanel
              node={selectedNode}
              issues={issues}
              onChange={handleConfigChange}
              onDelete={() => { handleDeleteNode(); setNodeModalOpen(false); }}
              connections={connections}
            />
            <div className="flex flex-col gap-4">
              <ValidationPanel
                issues={issues}
                status={status}
                disabled={!api}
                onValidate={runValidation}
                onCompile={runCompile}
                onFocus={(id) => { setFocusNodeId(id); setSelectedNodeId(id); }}
              />
              <div className="panel">
                <div className="panel-head"><span className="panel-title">Connections</span></div>
                <div className="panel-body">
                  <p className="config-description">
                    Drag the end of a line in the canvas onto a port of another node to reconnect it.
                  </p>
                  <p className="notice">Selected node: {selectedNodeId ?? "none"}</p>
                </div>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <Dialog open={paletteOpen} onOpenChange={setPaletteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Quick actions</DialogTitle>
            <DialogDescription>Jump to a section or run an action.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1">
            {SECTIONS.map((item) => (
              <Button
                key={item.id}
                variant="ghost"
                className="justify-start"
                onClick={() => {
                  setSection(item.id);
                  setRightTab(item.id === "access" ? "keys" : item.id === "monitoring" ? "events" : "config");
                  setPaletteOpen(false);
                }}
              >
                <item.icon /> {item.label}
              </Button>
            ))}
            <Separator className="my-1" />
            <Button
              variant="ghost"
              className="justify-start"
              onClick={() => {
                setSection("workflows");
                setRightTab("test");
                setRunSignal((value) => value + 1);
                setPaletteOpen(false);
              }}
            >
              <CirclePlay /> Run test
            </Button>
            <Button
              variant="ghost"
              className="justify-start"
              onClick={() => {
                setRightTab("publish");
                setPaletteOpen(false);
              }}
            >
              <CloudUpload /> Publish API
            </Button>
            <Button
              variant="ghost"
              className="justify-start"
              onClick={() => {
                setTheme(resolvedTheme === "dark" ? "light" : "dark");
                setPaletteOpen(false);
              }}
            >
              <Activity /> Toggle light / dark theme
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </main>
  );
}
