import { getNodeDefinition } from "./registry.ts";
import { validateWorkflow } from "./validation.ts";
import type {
  ValidationIssue,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
  WorkflowNodeType,
} from "./index.ts";

/** One executable instruction of a RuntimePlan. */
export interface RuntimeStep {
  id: string;
  type: WorkflowNodeType;
  config: Record<string, unknown>;
  next: string | null;
}

/** Immutable, deterministic compilation result shared with every runtime. */
export interface RuntimePlan {
  id: string;
  apiId: string;
  endpointId: string;
  version: string;
  method: string;
  path: string;
  steps: RuntimeStep[];
  datasets: Record<string, unknown[]>;
}

export interface CompileIds {
  apiId?: string;
  endpointId?: string;
  version?: string;
  /** Endpoint route wins over a stale trigger-node config. */
  method?: string;
  path?: string;
}

export interface CompileResult {
  plan: RuntimePlan | null;
  issues: ValidationIssue[];
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Unspecified handles are inferred as the node's first declared port. */
function resolveHandle(
  edge: WorkflowEdge,
  node: WorkflowNode,
  direction: "in" | "out",
): string {
  const definition = getNodeDefinition(node.type);
  const ports = definition
    ? direction === "out"
      ? definition.outputs
      : definition.inputs
    : [];
  const handle = direction === "out" ? edge.sourceHandle : edge.targetHandle;
  return handle ?? ports[0] ?? "";
}

/**
 * Computes the single linear successor of every node. The `next` port wins;
 * a sole invalid/error/empty edge is still used so the reference executor can
 * decide the branch at runtime. Ties are broken canonically so compilation
 * never depends on edge declaration order.
 */
function chooseSuccessors(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
): Map<string, string | null> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const outgoing = new Map<string, WorkflowEdge[]>();
  for (const node of nodes) outgoing.set(node.id, []);
  for (const edge of edges) {
    outgoing.get(edge.source)?.push(edge);
  }

  const chosen = new Map<string, string | null>();
  for (const node of nodes) {
    const candidates = (outgoing.get(node.id) ?? [])
      .map((edge) => {
        const target = byId.get(edge.target);
        return {
          edge,
          sourceHandle: resolveHandle(edge, node, "out"),
          targetHandle: target ? resolveHandle(edge, target, "in") : "",
        };
      })
      .sort(
        (a, b) =>
          compareIds(a.edge.target, b.edge.target) ||
          compareIds(a.sourceHandle, b.sourceHandle) ||
          compareIds(a.targetHandle, b.targetHandle) ||
          compareIds(a.edge.id, b.edge.id),
      );

    const nextPort = candidates.filter(
      (candidate) => candidate.sourceHandle === "next",
    );
    const pool = nextPort.length > 0 ? nextPort : candidates;
    chosen.set(node.id, pool[0]?.edge.target ?? null);
  }
  return chosen;
}

/** Deterministic topological order for nodes left off the main trigger path. */
function orderRemaining(
  remainingIds: Set<string>,
  edges: WorkflowEdge[],
  ordered: string[],
): void {
  if (remainingIds.size === 0) return;

  const adjacency = new Map<string, Set<string>>();
  const indegree = new Map<string, number>();
  for (const id of remainingIds) {
    adjacency.set(id, new Set());
    indegree.set(id, 0);
  }
  for (const edge of edges) {
    if (!remainingIds.has(edge.source) || !remainingIds.has(edge.target)) continue;
    const targets = adjacency.get(edge.source)!;
    if (targets.has(edge.target) || edge.source === edge.target) continue;
    targets.add(edge.target);
    indegree.set(edge.target, indegree.get(edge.target)! + 1);
  }

  const ready = [...remainingIds]
    .filter((id) => indegree.get(id) === 0)
    .sort(compareIds);
  while (ready.length > 0) {
    const id = ready.shift()!;
    ordered.push(id);
    remainingIds.delete(id);
    for (const target of [...adjacency.get(id)!].sort(compareIds)) {
      const degree = indegree.get(target)! - 1;
      indegree.set(target, degree);
      if (degree === 0) {
        ready.push(target);
        ready.sort(compareIds);
      }
    }
  }

  // Defensive: validation rejects cycles, but never silently drop a node.
  for (const id of [...remainingIds].sort(compareIds)) ordered.push(id);
}

/**
 * Compiles a validated workflow into an immutable, deterministic RuntimePlan.
 * Invalid workflows never yield a partial plan.
 */
export function compileWorkflow(
  workflow: WorkflowDefinition,
  ids: CompileIds = {},
): CompileResult {
  const issues = validateWorkflow(workflow);
  if (issues.length > 0) return { plan: null, issues };

  const nodes = workflow.nodes ?? [];
  const edges = workflow.edges ?? [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const trigger = nodes.find((node) => node.type === "http-trigger")!;
  const chosen = chooseSuccessors(nodes, edges);

  const ordered: string[] = [];
  const seen = new Set<string>();
  let cursor: string | null = trigger.id;
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor);
    ordered.push(cursor);
    cursor = chosen.get(cursor) ?? null;
  }

  const remainingIds = new Set(
    nodes.filter((node) => !seen.has(node.id)).map((node) => node.id),
  );
  orderRemaining(remainingIds, edges, ordered);

  const position = new Map(ordered.map((id, index) => [id, index]));
  const routeMethod = ids.method ?? (trigger.config?.method as string | undefined) ?? "GET";
  const routePath = ids.path ?? (trigger.config?.path as string | undefined) ?? "/";
  const steps: RuntimeStep[] = ordered.map((id) => {
    const node = byId.get(id)!;
    const successor = chosen.get(id) ?? null;
    // Never emit a backwards `next`: the executor walks steps in array order.
    const next =
      successor !== null && position.get(successor)! > position.get(id)!
        ? successor
        : null;
    return {
      id: node.id,
      type: node.type,
      config:
        node.id === trigger.id
          ? { ...(node.config ?? {}), method: routeMethod, path: routePath }
          : { ...(node.config ?? {}) },
      next,
    };
  });

  const datasets: Record<string, unknown[]> = {};
  for (const node of nodes) {
    if (node.type !== "database-query") continue;
    const data = node.config?.data;
    if (typeof data !== "object" || data === null || Array.isArray(data)) continue;
    for (const [table, rows] of Object.entries(data)) {
      if (Array.isArray(rows)) datasets[table] = rows.slice();
    }
  }

  const apiId = ids.apiId ?? "";
  const endpointId = ids.endpointId ?? "";
  const version = ids.version ?? "1.0.0";
  const plan: RuntimePlan = {
    id: `plan-${apiId || "api"}-${version}`,
    apiId,
    endpointId,
    version,
    method: routeMethod,
    path: routePath,
    steps,
    datasets,
  };

  return { plan, issues: [] };
}
