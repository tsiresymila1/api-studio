import type {
  ApiDefinition,
  EndpointDefinition,
  ValidationIssue,
  WorkflowDefinition,
} from "api-ir";
import type {
  ParameterDefinition,
  RequestDefinition,
  ResponseMap,
} from "@api-studio/openapi-generator";

/** API-IR endpoint extended with the optional documentation fields we edit. */
export interface StudioEndpoint extends EndpointDefinition {
  summary?: string;
  description?: string;
  tags?: string[];
  request?: RequestDefinition;
  responses?: ResponseMap;
}

export interface StudioApi extends Omit<ApiDefinition, "endpoints"> {
  description?: string;
  endpoints: StudioEndpoint[];
}

export type StudioWorkflow = WorkflowDefinition;

export interface User {
  id: string;
  email: string;
  name: string | null;
  created_at: string;
}

export interface Workspace {
  id: string;
  name: string;
  owner_id: string;
  created_at: string;
}

export interface Project {
  id: string;
  workspace_id: string;
  name: string;
  description: string | null;
  created_at: string;
}

export interface Environment {
  id: string;
  project_id: string;
  name: string;
  config: Record<string, unknown>;
}

export interface VersionSummary {
  id: string;
  version: string;
  environment: string;
  active: boolean;
  deprecated: boolean;
  retired: boolean;
  published_at: string;
  planId?: string;
}

export interface StudioEvent {
  id: string;
  type: string;
  apiId: string;
  status?: number;
  at: string;
}

export interface AuditEntry {
  id: string;
  workspace_id: string;
  actor_id: string;
  action: string;
  target: string;
  at: string;
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  prefix: string;
  revoked: boolean;
  created_at: string;
  /** Present only on create/rotate responses; never stored or logged. */
  key?: string;
}

export interface ExecutionResult {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  steps: Record<string, unknown>;
  events: Array<{ type: string; nodeId: string; at?: string }>;
}

export interface PlanDescriptor {
  id: string;
  apiId: string;
  version: string;
  environment: string;
  active: boolean;
}

export interface Session {
  token: string;
  user: User;
}

export type RightTab = "config" | "test" | "publish" | "openapi" | "events" | "keys" | "audit";

export type { ValidationIssue, ParameterDefinition, RequestDefinition, ResponseMap };
