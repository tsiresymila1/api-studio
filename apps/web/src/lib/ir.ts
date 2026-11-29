import { getNodeDefinition, isPortValid, NODE_REGISTRY } from "api-ir";
import type {
  HttpMethod,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
  WorkflowNodeType,
} from "api-ir";
import type { Connection, Edge, Node, XYPosition } from "@xyflow/react";

/** React Flow node payload. Only `nodeType` and `config` reach API-IR. */
export interface StudioNodeData extends Record<string, unknown> {
  label: string;
  nodeType: WorkflowNodeType;
  config: Record<string, unknown>;
}

export type StudioNode = Node<StudioNodeData, "studio">;
export const STUDIO_NODE_TYPE = "studio" as const;

export const NODE_TYPES = Object.keys(NODE_REGISTRY) as WorkflowNodeType[];

function cloneConfig(config: unknown): Record<string, unknown> {
  if (config === null || typeof config !== "object" || Array.isArray(config)) {
    if (config === undefined) return {};
    return { value: config };
  }
  try {
    return JSON.parse(JSON.stringify(config)) as Record<string, unknown>;
  } catch {
    return { ...(config as Record<string, unknown>) };
  }
}

function makeId(prefix = "node"): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${random}`;
}

function definitionFor(type: WorkflowNodeType) {
  return getNodeDefinition(type) ?? NODE_REGISTRY[type];
}

export function defaultPort(
  type: WorkflowNodeType,
  direction: "in" | "out",
): string | null {
  const definition = definitionFor(type);
  if (!definition) return null;
  return (direction === "in" ? definition.inputs : definition.outputs)[0] ?? null;
}

/** API-IR → React Flow. Visual state is derived only from IR positions. */
export function toFlowNodes(workflow: WorkflowDefinition | null | undefined): StudioNode[] {
  if (!workflow || !Array.isArray(workflow.nodes)) return [];
  return workflow.nodes.map((node) => ({
    id: node.id,
    type: STUDIO_NODE_TYPE,
    position: {
      x: typeof node.position?.x === "number" ? node.position.x : 0,
      y: typeof node.position?.y === "number" ? node.position.y : 0,
    },
    data: {
      label: definitionFor(node.type)?.label ?? node.type,
      nodeType: node.type,
      config: cloneConfig(node.config),
    },
    selected: false,
  }));
}

export function toFlowEdges(workflow: WorkflowDefinition | null | undefined): Edge[] {
  if (!workflow || !Array.isArray(workflow.edges)) return [];
  return workflow.edges.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle ?? undefined,
    targetHandle: edge.targetHandle ?? undefined,
    animated: true,
    type: "smoothstep",
  }));
}

/** React Flow → API-IR. Handles without a value are serialised as null. */
export function fromFlow(nodes: StudioNode[], edges: Edge[]): WorkflowDefinition {
  const workflowNodes: WorkflowNode[] = nodes.map((node) => ({
    id: node.id,
    type: node.data.nodeType,
    position: {
      x: Math.round(node.position.x),
      y: Math.round(node.position.y),
    },
    config: cloneConfig(node.data.config),
  }));
  const ids = new Set(workflowNodes.map((node) => node.id));
  const workflowEdges: WorkflowEdge[] = edges
    .filter((edge) => ids.has(edge.source) && ids.has(edge.target))
    .map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle: edge.sourceHandle ?? null,
      targetHandle: edge.targetHandle ?? null,
    }));
  return { nodes: workflowNodes, edges: workflowEdges };
}

/** Creates a canvas node pre-filled with the registry defaults for its type. */
export function createFlowNode(
  type: WorkflowNodeType,
  position: XYPosition = { x: 120, y: 120 },
  id?: string,
): StudioNode {
  const definition = definitionFor(type);
  return {
    id: id ?? makeId(type),
    type: STUDIO_NODE_TYPE,
    position: { ...position },
    data: {
      label: definition?.label ?? type,
      nodeType: type,
      config: cloneConfig(definition?.defaultConfig ?? {}),
    },
  };
}

export function duplicateFlowNode(node: StudioNode): StudioNode {
  return {
    ...createFlowNode(node.data.nodeType, {
      x: node.position.x + 48,
      y: node.position.y + 48,
    }),
    data: {
      ...node.data,
      label: node.data.label,
      config: cloneConfig(node.data.config),
    },
  };
}

export interface ConnectionCheck {
  valid: boolean;
  reason?: string;
}

/**
 * Rejects unknown nodes, self-loops, undeclared ports, occupied input ports
 * and cycles before an edge ever reaches API-IR.
 */
export function checkConnection(
  connection: Connection | Pick<Edge, "source" | "target" | "sourceHandle" | "targetHandle">,
  nodes: StudioNode[],
  edges: Edge[] = [],
): ConnectionCheck {
  const source = nodes.find((node) => node.id === connection.source);
  const target = nodes.find((node) => node.id === connection.target);
  if (!source || !target) return { valid: false, reason: "Both ends must be existing nodes." };
  if (source.id === target.id) return { valid: false, reason: "A node cannot connect to itself." };

  const sourceHandle =
    connection.sourceHandle ?? defaultPort(source.data.nodeType, "out");
  const targetHandle =
    connection.targetHandle ?? defaultPort(target.data.nodeType, "in");
  if (!sourceHandle) {
    return { valid: false, reason: `${source.data.label} has no output port.` };
  }
  if (!targetHandle) {
    return { valid: false, reason: `${target.data.label} has no input port.` };
  }
  if (!isPortValid(source.data.nodeType, sourceHandle, "out")) {
    return { valid: false, reason: `"${sourceHandle}" is not an output of ${source.data.label}.` };
  }
  if (!isPortValid(target.data.nodeType, targetHandle, "in")) {
    return { valid: false, reason: `"${targetHandle}" is not an input of ${target.data.label}.` };
  }

  for (const edge of edges) {
    if (edge.target !== target.id) continue;
    const occupied = edge.targetHandle ?? defaultPort(target.data.nodeType, "in");
    if (occupied === targetHandle) {
      return { valid: false, reason: `Input "${targetHandle}" is already connected.` };
    }
  }

  // A path from target back to source would close a cycle.
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const outgoing = adjacency.get(edge.source) ?? [];
    outgoing.push(edge.target);
    adjacency.set(edge.source, outgoing);
  }
  const visited = new Set<string>();
  const queue = [target.id];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current === source.id) return { valid: false, reason: "Connection would create a cycle." };
    if (visited.has(current)) continue;
    visited.add(current);
    queue.push(...(adjacency.get(current) ?? []));
  }
  return { valid: true };
}

export function isValidFlowConnection(
  connection: Connection | Edge,
  nodes: StudioNode[],
  edges: Edge[],
): boolean {
  return checkConnection(connection, nodes, edges).valid;
}

/** Small valid starting graph: HTTP trigger → HTTP response. */
export function createDefaultWorkflow(method: HttpMethod, path: string): WorkflowDefinition {
  const trigger = createFlowNode("http-trigger", { x: 80, y: 140 }, "trigger");
  trigger.data.config = { method, path };
  const response = createFlowNode("http-response", { x: 520, y: 140 }, "response");
  response.data.config = { status: 200, bodyTemplate: "{{body}}" };
  const edge: Edge = {
    id: "e-trigger-response",
    source: trigger.id,
    target: response.id,
    sourceHandle: defaultPort(trigger.data.nodeType, "out"),
    targetHandle: defaultPort(response.data.nodeType, "in"),
  };
  return fromFlow([trigger, response], [edge]);
}
