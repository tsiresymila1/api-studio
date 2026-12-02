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

export type RuntimeKind = "local" | "rust" | "elixir";

export interface ApiDefinition {
  id: string;
  name: string;
  version: string;
  basePath: string;
  endpoints: EndpointDefinition[];
  /** Execution runtime; "local" uses the in-process TypeScript executor. */
  runtime?: RuntimeKind;
}

export interface EndpointDefinition {
  id: string;
  name: string;
  method: HttpMethod;
  path: string;
  workflow: WorkflowDefinition;
  /** Consumer scopes required to execute this endpoint (empty = public to key holders). */
  scopes?: string[];
  /** Cache successful responses for this many seconds (0 = disabled). */
  cacheTtlSeconds?: number;
  /** Maximum executions per API key per minute (0 = unlimited). */
  quotaPerMinute?: number;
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
  | "http-response"
  | "code";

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
  /** Name of the offending port handle or config field, when applicable. */
  field?: string;
}

export { validateWorkflow } from "./validation.ts";

export {
  compileWorkflow,
  type CompileIds,
  type CompileResult,
  type RuntimePlan,
  type RuntimeStep,
} from "./compiler.ts";

export { executePlan } from "./executor.ts";
export type {
  CodeExecutionRequest,
  CodeExecutionResult,
  CodeExecutor,
  DatabaseQueryHandler,
  DatabaseQueryRequest,
  DatabaseQueryResult,
  ExecutionOptions,
  ExecutionRequest,
  ExecutionResult,
} from "./executor.ts";
