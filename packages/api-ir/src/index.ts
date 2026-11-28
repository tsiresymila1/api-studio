export {
  NODE_REGISTRY,
  getNodeDefinition,
  isPortValid,
} from "./registry.ts";
export type {
  ConfigField,
  ConfigFieldType,
  NodeDefinition,
  PortDirection,
} from "./registry.ts";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface ApiDefinition {
  id: string;
  name: string;
  version: string;
  basePath: string;
  endpoints: EndpointDefinition[];
}

export interface EndpointDefinition {
  id: string;
  name: string;
  method: HttpMethod;
  path: string;
  workflow: WorkflowDefinition;
}

export interface WorkflowDefinition {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export type WorkflowNodeType =
  | "http-trigger"
  | "validate"
  | "transform"
  | "database-query"
  | "http-request"
  | "http-response";

export interface WorkflowNode {
  id: string;
  type: WorkflowNodeType;
  position: { x: number; y: number };
  config: Record<string, unknown>;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

export interface ValidationIssue {
  code: string;
  message: string;
  nodeId?: string;
  edgeId?: string;
}

/** Basic graph validation. Extend with node config, port and cycle rules. */
export function validateWorkflow(
  workflow: WorkflowDefinition,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const nodeIds = new Set<string>();

  if (workflow.nodes.length === 0) {
    issues.push({ code: "EMPTY_WORKFLOW", message: "Workflow has no nodes." });
  }

  for (const node of workflow.nodes) {
    if (nodeIds.has(node.id)) {
      issues.push({
        code: "DUPLICATE_NODE_ID",
        message: `Duplicate node id: ${node.id}`,
        nodeId: node.id,
      });
    }
    nodeIds.add(node.id);
  }

  for (const edge of workflow.edges) {
    if (!nodeIds.has(edge.source)) {
      issues.push({
        code: "MISSING_EDGE_SOURCE",
        message: `Edge ${edge.id} references missing source ${edge.source}.`,
        edgeId: edge.id,
      });
    }
    if (!nodeIds.has(edge.target)) {
      issues.push({
        code: "MISSING_EDGE_TARGET",
        message: `Edge ${edge.id} references missing target ${edge.target}.`,
        edgeId: edge.id,
      });
    }
  }

  return issues;
}
