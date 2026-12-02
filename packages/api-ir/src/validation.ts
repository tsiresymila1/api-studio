import { getNodeDefinition, type ConfigFieldType } from "./registry.ts";
import type {
  ValidationIssue,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
} from "./index.ts";

const DATABASE_OPERATIONS = ["find", "findOne", "insert"] as const;

/** Structural + port-valid edges are the only edges used for graph traversal. */
function checkPort(
  edge: WorkflowEdge,
  node: WorkflowNode,
  handle: string | null | undefined,
  direction: "in" | "out",
  issues: ValidationIssue[],
): boolean {
  const definition = getNodeDefinition(node.type);
  const isOutput = direction === "out";
  const field = isOutput ? "sourceHandle" : "targetHandle";
  const label = isOutput ? "output" : "input";
  const ports = definition
    ? isOutput
      ? definition.outputs
      : definition.inputs
    : [];

  if (handle === undefined || handle === null) {
    if (ports.length === 0) {
      issues.push({
        code: "INVALID_PORT",
        message: `Edge ${edge.id} cannot infer an ${label} port on node ${node.id}: none are declared.`,
        edgeId: edge.id,
        nodeId: node.id,
        field,
      });
      return false;
    }
    // Unspecified handles are inferred as the first available port.
    return true;
  }

  if (!ports.includes(handle)) {
    issues.push({
      code: "INVALID_PORT",
      message: `Edge ${edge.id} references ${label} port "${handle}" which node ${node.id} does not declare.`,
      edgeId: edge.id,
      nodeId: node.id,
      field,
    });
    return false;
  }

  return true;
}

function matchesConfigType(value: unknown, type: ConfigFieldType): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number";
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return (
        typeof value === "object" && value !== null && !Array.isArray(value)
      );
    default:
      return false;
  }
}

function validateNodeConfig(node: WorkflowNode, issues: ValidationIssue[]): void {
  const definition = getNodeDefinition(node.type);
  if (definition === undefined) return;

  const config = node.config ?? {};
  const reportedFields = new Set<string>();
  const report = (field: string, detail: string): void => {
    // A field is reported at most once, even when both generic and
    // type-specific rules apply to it.
    if (reportedFields.has(field)) return;
    reportedFields.add(field);
    issues.push({
      code: "INVALID_CONFIG",
      message: `Node ${node.id}: ${detail}`,
      nodeId: node.id,
      field,
    });
  };

  for (const configField of definition.configFields) {
    const value = config[configField.name];
    if (value === undefined || value === null) {
      if (configField.required) {
        report(configField.name, `missing required config field "${configField.name}".`);
      }
      continue;
    }
    if (!matchesConfigType(value, configField.type)) {
      report(
        configField.name,
        `config field "${configField.name}" must be a ${configField.type}.`,
      );
    }
  }

  if (node.type === "database-query") {
    const operation = config.operation;
    if (
      operation !== undefined &&
      operation !== null &&
      (typeof operation !== "string" ||
        !(DATABASE_OPERATIONS as readonly string[]).includes(operation))
    ) {
      report("operation", "operation must be one of find, findOne, insert.");
    }
    const connectionId = config.connectionId;
    const sql = config.sql;
    if (connectionId !== undefined && typeof connectionId !== "string") {
      report("connectionId", "connectionId must be a string.");
    } else if (typeof connectionId === "string" && connectionId.trim() !== "") {
      if (typeof sql !== "string" || sql.trim() === "") {
        report("sql", "sql is required when connectionId is set.");
      }
      if (config.params !== undefined && !Array.isArray(config.params)) {
        report("params", "params must be an array.");
      }
    }
  }

  if (node.type === "code") {
    if (config.source !== undefined && typeof config.source !== "string") report("source", "source must be a string.");
    if (config.timeoutMs !== undefined && (typeof config.timeoutMs !== "number" || config.timeoutMs < 1 || config.timeoutMs > 100)) {
      report("timeoutMs", "timeoutMs must be between 1 and 100.");
    }
  }

  if (node.type === "validate") {
    const rules = config.rules;
    if (rules !== undefined && rules !== null && !Array.isArray(rules)) {
      report("rules", "rules must be an array.");
    }
  }
}

/** Validates a workflow IR graph and returns stable, UI-friendly issue codes. */
export function validateWorkflow(
  workflow: WorkflowDefinition,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const nodes = workflow.nodes ?? [];
  const edges = workflow.edges ?? [];
  const nodeIds = new Set<string>();
  const nodeById = new Map<string, WorkflowNode>();

  if (nodes.length === 0) {
    issues.push({ code: "EMPTY_WORKFLOW", message: "Workflow has no nodes." });
  }

  for (const node of nodes) {
    if (nodeIds.has(node.id)) {
      issues.push({
        code: "DUPLICATE_NODE_ID",
        message: `Duplicate node id: ${node.id}`,
        nodeId: node.id,
      });
    }
    nodeIds.add(node.id);
    nodeById.set(node.id, node);
  }

  const validEdges: WorkflowEdge[] = [];
  for (const edge of edges) {
    const hasSource = nodeIds.has(edge.source);
    const hasTarget = nodeIds.has(edge.target);
    if (!hasSource) {
      issues.push({
        code: "MISSING_EDGE_SOURCE",
        message: `Edge ${edge.id} references missing source ${edge.source}.`,
        edgeId: edge.id,
      });
    }
    if (!hasTarget) {
      issues.push({
        code: "MISSING_EDGE_TARGET",
        message: `Edge ${edge.id} references missing target ${edge.target}.`,
        edgeId: edge.id,
      });
    }
    if (!hasSource || !hasTarget) continue;

    const sourcePortOk = checkPort(
      edge,
      nodeById.get(edge.source)!,
      edge.sourceHandle,
      "out",
      issues,
    );
    const targetPortOk = checkPort(
      edge,
      nodeById.get(edge.target)!,
      edge.targetHandle,
      "in",
      issues,
    );
    if (sourcePortOk && targetPortOk) validEdges.push(edge);
  }

  const triggers = nodes.filter((node) => node.type === "http-trigger");
  const hasResponse = nodes.some((node) => node.type === "http-response");
  // An empty workflow is already reported by EMPTY_WORKFLOW; avoid piling on
  // redundant structural issues for it.
  if (nodes.length > 0) {
    if (triggers.length !== 1) {
      issues.push({
        code: "MISSING_TRIGGER",
        message:
          triggers.length === 0
            ? "Workflow has no http-trigger node."
            : `Workflow has ${triggers.length} http-trigger nodes; exactly one is required.`,
      });
    }
    if (!hasResponse) {
      issues.push({
        code: "MISSING_RESPONSE",
        message: "Workflow has no http-response node.",
      });
    }
  }

  const adjacency = new Map<string, string[]>();
  for (const node of nodes) adjacency.set(node.id, []);
  for (const edge of validEdges) {
    adjacency.get(edge.source)?.push(edge.target);
  }

  // 0 = unvisited, 1 = on the current DFS path, 2 = fully explored.
  const color = new Map<string, 0 | 1 | 2>();
  let cycleReported = false;
  const visit = (id: string): void => {
    if (cycleReported) return;
    color.set(id, 1);
    for (const next of adjacency.get(id) ?? []) {
      const nextColor = color.get(next) ?? 0;
      if (nextColor === 1) {
        issues.push({
          code: "CYCLE_DETECTED",
          message: `Cycle detected involving node ${next}.`,
          nodeId: next,
        });
        cycleReported = true;
        return;
      }
      if (nextColor === 0) visit(next);
      if (cycleReported) return;
    }
    color.set(id, 2);
  };
  for (const node of nodes) {
    if ((color.get(node.id) ?? 0) === 0) visit(node.id);
    if (cycleReported) break;
  }

  // Reachability is only meaningful when a trigger exists to start from.
  if (triggers.length > 0) {
    const reachable = new Set<string>();
    const queue = triggers.map((node) => node.id);
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (reachable.has(id)) continue;
      reachable.add(id);
      for (const next of adjacency.get(id) ?? []) {
        if (!reachable.has(next)) queue.push(next);
      }
    }
    for (const node of nodes) {
      if (!reachable.has(node.id)) {
        issues.push({
          code: "UNREACHABLE_NODE",
          message: `Node ${node.id} is not reachable from the HTTP trigger.`,
          nodeId: node.id,
        });
      }
    }
  }

  for (const node of nodes) {
    validateNodeConfig(node, issues);
  }

  return issues;
}
