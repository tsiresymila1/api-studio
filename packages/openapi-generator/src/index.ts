/**
 * OpenAPI 3.1 generation from the canonical API-IR definition.
 *
 * This package is intentionally dependency-free and self-contained: it does
 * not import `api-ir` at runtime. The interfaces below are a superset of the
 * current API-IR types — every field beyond the base `ApiDefinition` shape is
 * optional, so existing definitions keep working unchanged.
 */

// ---------------------------------------------------------------------------
// Input model (backward-compatible extension of API-IR)
// ---------------------------------------------------------------------------

export type HttpMethod =
  | "GET"
  | "POST"
  | "PUT"
  | "PATCH"
  | "DELETE"
  | "HEAD"
  | "OPTIONS"
  | "TRACE"
  | string;

/** An OpenAPI/JSON-Schema object. Arbitrary keywords are preserved. */
export interface SchemaObject {
  $ref?: string;
  type?: string | string[];
  properties?: Record<string, SchemaObject>;
  items?: SchemaObject;
  required?: boolean | string[];
  [key: string]: unknown;
}

export interface ParameterDefinition {
  name: string;
  in: "query" | "path" | "header" | "cookie" | string;
  description?: string;
  required?: boolean;
  schema?: SchemaObject;
  /** Convenience shorthand: converted to `schema: { type }`. */
  type?: string;
  [key: string]: unknown;
}

export interface RequestDefinition {
  parameters?: ParameterDefinition[];
  bodySchema?: SchemaObject;
  /** Alias for `bodySchema`. */
  body?: SchemaObject;
  required?: boolean;
  description?: string;
  contentType?: string;
  [key: string]: unknown;
}

export interface ResponseDefinition {
  description?: string;
  /** Convenience shorthand: converted to an `application/json` content entry. */
  schema?: SchemaObject;
  content?: Record<string, unknown>;
  headers?: Record<string, unknown>;
  /** Kept for array-form response definitions; removed from the output. */
  status?: number | string;
  statusCode?: number | string;
  code?: number | string;
  [key: string]: unknown;
}

export type ResponseMap = Record<string, ResponseDefinition>;

export interface SecuritySchemeObject {
  type: string;
  [key: string]: unknown;
}

export interface SecurityConfig {
  /** OpenAPI security scheme map. */
  schemes?: Record<string, SecuritySchemeObject>;
  /** Optional top-level security requirements. */
  requirements?: Array<Record<string, string[]>>;
  [key: string]: unknown;
}

export interface EndpointDefinition {
  id: string;
  name: string;
  method: HttpMethod;
  path: string;
  /** Present in API-IR but irrelevant to documentation generation. */
  workflow?: unknown;
  summary?: string;
  description?: string;
  tags?: string[];
  deprecated?: boolean;
  operationId?: string;
  request?: RequestDefinition;
  responses?: ResponseMap | ResponseDefinition[];
  security?: Array<Record<string, string[]>>;
  [key: string]: unknown;
}

export interface ApiDefinition {
  id: string;
  name: string;
  version: string;
  basePath: string;
  endpoints: EndpointDefinition[];
  description?: string;
  summary?: string;
  schemas?:
    | Record<string, SchemaObject>
    | Array<Record<string, unknown> & { name?: string; id?: string; schema?: SchemaObject }>;
  components?: {
    schemas?: ApiDefinition["schemas"];
    securitySchemes?: Record<string, SecuritySchemeObject>;
  };
  security?: SecurityConfig | Record<string, SecuritySchemeObject> | Array<Record<string, string[]>>;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Output model
// ---------------------------------------------------------------------------

export interface OpenApiServer {
  url: string;
  description?: string;
  [key: string]: unknown;
}

export interface OpenApiInfo {
  title: string;
  version: string;
  description?: string;
  summary?: string;
}

export interface OpenApiParameter {
  name: string;
  in: string;
  [key: string]: unknown;
}

export interface OpenApiRequestBody {
  description?: string;
  content: Record<string, { schema: unknown; [key: string]: unknown }>;
  required?: boolean;
}

export interface OpenApiResponse {
  description: string;
  [key: string]: unknown;
}

export interface OpenApiOperation {
  operationId: string;
  summary?: string;
  description?: string;
  tags?: string[];
  deprecated?: boolean;
  parameters?: OpenApiParameter[];
  requestBody?: OpenApiRequestBody;
  responses: Record<string, OpenApiResponse>;
  security?: Array<Record<string, string[]>>;
}

export interface OpenApiComponents {
  schemas?: Record<string, SchemaObject>;
  securitySchemes?: Record<string, SecuritySchemeObject>;
}

export interface OpenApiDocument {
  openapi: "3.1.0";
  info: OpenApiInfo;
  servers?: OpenApiServer[];
  paths: Record<string, Record<string, OpenApiOperation>>;
  components?: OpenApiComponents;
  security?: Array<Record<string, string[]>>;
}

export interface GenerateOpenApiOptions {
  title?: string;
  description?: string;
  servers?: Array<OpenApiServer | string>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Deep copy of caller-supplied values with object keys sorted. This makes the
 * generated document byte-for-byte identical for equivalent inputs and keeps
 * caller objects untouched.
 */
function canonicalize<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item)) as T;
  }
  if (isObject(value)) {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) result[key] = canonicalize(value[key]);
    }
    return result as T;
  }
  return value;
}

const STATUS_DESCRIPTIONS: Record<string, string> = {
  "200": "OK",
  "201": "Created",
  "202": "Accepted",
  "204": "No Content",
  "400": "Bad Request",
  "401": "Unauthorized",
  "403": "Forbidden",
  "404": "Not Found",
  "409": "Conflict",
  "422": "Unprocessable Entity",
  "429": "Too Many Requests",
  "500": "Internal Server Error",
  default: "Default response",
};

function descriptionFor(status: string): string {
  return STATUS_DESCRIPTIONS[status] ?? "Response";
}

/** Join the API base path and the endpoint path without duplicating slashes. */
function joinPaths(basePath: string | undefined, path: string | undefined): string {
  const rawPath = typeof path === "string" ? path.trim() : "";
  const pathWithSlash = rawPath === "" ? "/" : rawPath.startsWith("/") ? rawPath : `/${rawPath}`;

  const rawBase = typeof basePath === "string" ? basePath.trim() : "";
  if (rawBase === "" || rawBase === "/") return pathWithSlash;

  const normalizedBase = rawBase.replace(/\/+$/, "");
  return normalizedBase.startsWith("/")
    ? `${normalizedBase}${pathWithSlash}`
    : `/${normalizedBase}${pathWithSlash}`;
}

function buildInfo(api: ApiDefinition, options: GenerateOpenApiOptions): OpenApiInfo {
  const info: OpenApiInfo = {
    title: options.title ?? api.name ?? api.id ?? "API",
    version: api.version ?? "1.0.0",
  };
  const description = options.description ?? api.description;
  if (description !== undefined) info.description = description;
  if (api.summary !== undefined) info.summary = api.summary;
  return info;
}

function buildServers(servers: Array<OpenApiServer | string>): OpenApiServer[] {
  return servers.map((server) => {
    if (typeof server === "string") return { url: server };
    return canonicalize(server) as OpenApiServer;
  });
}

function buildParameters(request: RequestDefinition | undefined): OpenApiParameter[] | undefined {
  const parameters = request?.parameters;
  if (!Array.isArray(parameters) || parameters.length === 0) return undefined;

  return parameters.map((parameter) => {
    const result = canonicalize(parameter) as Record<string, unknown>;
    result.name = parameter.name;
    result.in = parameter.in;
    delete result.type;
    const schema = parameter.schema ?? (parameter.type !== undefined ? { type: parameter.type } : undefined);
    if (schema !== undefined) result.schema = canonicalize(schema);
    return result as OpenApiParameter;
  });
}

function buildRequestBody(request: RequestDefinition | undefined): OpenApiRequestBody | undefined {
  const body = request?.bodySchema ?? request?.body;
  if (body === undefined) return undefined;

  let schema: unknown = body;
  let required = typeof request?.required === "boolean" ? request.required : undefined;
  let description = request?.description;

  // Accept `{ schema, required, description }` as a request-body wrapper too.
  if (isObject(body) && isObject(body.schema)) {
    schema = body.schema;
    if (typeof body.required === "boolean") required = body.required;
    if (typeof body.description === "string") description = body.description;
  }

  const contentType = request?.contentType ?? "application/json";
  const result: OpenApiRequestBody = {
    content: { [contentType]: { schema: canonicalize(schema) } },
  };
  if (description !== undefined) result.description = description;
  if (required !== undefined) result.required = required;
  return result;
}

function buildResponse(status: string, definition: ResponseDefinition | undefined): OpenApiResponse {
  const source = isObject(definition) ? definition : {};
  const result = canonicalize(source) as Record<string, unknown>;

  delete result.status;
  delete result.statusCode;
  delete result.code;

  if (isObject(source.schema)) {
    result.content = { "application/json": { schema: canonicalize(source.schema) } };
    delete result.schema;
  }

  if (typeof result.description !== "string" || result.description === "") {
    result.description = descriptionFor(status);
  }
  return result as OpenApiResponse;
}

function buildResponses(endpoint: EndpointDefinition): Record<string, OpenApiResponse> {
  const responses: Record<string, OpenApiResponse> = {};
  const raw = endpoint.responses;

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isObject(item)) continue;
      const status = String(item.status ?? item.statusCode ?? item.code ?? "default");
      responses[status] = buildResponse(status, item as ResponseDefinition);
    }
  } else if (isObject(raw)) {
    for (const status of Object.keys(raw).sort()) {
      responses[status] = buildResponse(status, raw[status] as ResponseDefinition);
    }
  }

  if (Object.keys(responses).length === 0) {
    responses["200"] = { description: descriptionFor("200") };
  }
  return responses;
}

function buildOperation(endpoint: EndpointDefinition): OpenApiOperation {
  const operation: OpenApiOperation = {
    operationId: endpoint.operationId ?? endpoint.id,
    responses: {},
  };

  const summary = endpoint.summary ?? endpoint.name;
  if (summary !== undefined) operation.summary = summary;
  if (endpoint.description !== undefined) operation.description = endpoint.description;
  if (Array.isArray(endpoint.tags) && endpoint.tags.length > 0) {
    operation.tags = [...endpoint.tags];
  }
  if (endpoint.deprecated !== undefined) operation.deprecated = endpoint.deprecated;

  const parameters = buildParameters(endpoint.request);
  if (parameters !== undefined) operation.parameters = parameters;

  const requestBody = buildRequestBody(endpoint.request);
  if (requestBody !== undefined) operation.requestBody = requestBody;

  operation.responses = buildResponses(endpoint);
  if (Array.isArray(endpoint.security)) operation.security = canonicalize(endpoint.security);

  return operation;
}

function buildPaths(api: ApiDefinition): Record<string, Record<string, OpenApiOperation>> {
  const paths: Record<string, Record<string, OpenApiOperation>> = {};

  for (const endpoint of api.endpoints ?? []) {
    const path = joinPaths(api.basePath, endpoint.path);
    const method = String(endpoint.method ?? "get").toLowerCase();
    if (paths[path] === undefined) paths[path] = {};
    paths[path][method] = buildOperation(endpoint);
  }

  const ordered: Record<string, Record<string, OpenApiOperation>> = {};
  for (const path of Object.keys(paths).sort()) ordered[path] = paths[path];
  return ordered;
}

function buildSchemas(api: ApiDefinition): Record<string, SchemaObject> | undefined {
  const raw = api.schemas ?? api.components?.schemas;
  const schemas: Record<string, SchemaObject> = {};

  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!isObject(entry)) continue;
      const name = typeof entry.name === "string" ? entry.name : typeof entry.id === "string" ? entry.id : undefined;
      if (name === undefined) continue;
      if (isObject(entry.schema)) {
        schemas[name] = canonicalize(entry.schema) as SchemaObject;
      } else {
        const { name: _name, id: _id, ...rest } = entry;
        schemas[name] = canonicalize(rest) as SchemaObject;
      }
    }
  } else if (isObject(raw)) {
    for (const name of Object.keys(raw).sort()) {
      schemas[name] = canonicalize(raw[name]) as SchemaObject;
    }
  }

  return Object.keys(schemas).length > 0 ? schemas : undefined;
}

function buildSecuritySchemes(api: ApiDefinition): Record<string, SecuritySchemeObject> | undefined {
  const raw = api.security ?? api.components?.securitySchemes;
  const schemes: Record<string, SecuritySchemeObject> = {};

  if (isObject(raw)) {
    if (isObject(raw.schemes)) {
      for (const name of Object.keys(raw.schemes).sort()) {
        schemes[name] = canonicalize(raw.schemes[name]) as SecuritySchemeObject;
      }
    } else {
      const reserved = new Set(["schemes", "requirements", "default", "global", "security"]);
      for (const name of Object.keys(raw).sort()) {
        if (reserved.has(name)) continue;
        const candidate = raw[name];
        if (isObject(candidate) && typeof candidate.type === "string") {
          schemes[name] = canonicalize(candidate) as SecuritySchemeObject;
        }
      }
    }
  }

  return Object.keys(schemes).length > 0 ? schemes : undefined;
}

function buildSecurityRequirements(api: ApiDefinition): Array<Record<string, string[]>> | undefined {
  const raw = api.security;
  if (Array.isArray(raw)) return canonicalize(raw) as Array<Record<string, string[]>>;
  if (isObject(raw) && Array.isArray(raw.requirements)) {
    return canonicalize(raw.requirements) as Array<Record<string, string[]>>;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Generate a deterministic OpenAPI 3.1 document from an API-IR definition.
 *
 * All extended fields (`description`, `schemas`, `security`, request/response
 * metadata, tags, ...) are optional: a plain API-IR definition is valid input.
 */
export function generateOpenApi(
  api: ApiDefinition,
  options: GenerateOpenApiOptions = {},
): OpenApiDocument {
  const document: OpenApiDocument = {
    openapi: "3.1.0",
    info: buildInfo(api, options),
    paths: {},
  };

  if (options.servers !== undefined) document.servers = buildServers(options.servers);
  document.paths = buildPaths(api);

  const schemas = buildSchemas(api);
  const securitySchemes = buildSecuritySchemes(api);
  if (schemas !== undefined || securitySchemes !== undefined) {
    const components: OpenApiComponents = {};
    if (schemas !== undefined) components.schemas = schemas;
    if (securitySchemes !== undefined) components.securitySchemes = securitySchemes;
    document.components = components;
  }

  const security = buildSecurityRequirements(api);
  if (security !== undefined) document.security = security;

  return document;
}

export default generateOpenApi;
