
# API Studio — Full Goal

## 1. Project Vision

API Studio is an open-source visual API development platform inspired by Fusio.

The goal is to provide a complete environment for designing, building, testing, publishing, documenting, and monitoring APIs without requiring developers to manually implement every endpoint.

API Studio combines:

- A visual API designer.
- A visual workflow editor.
- An API management control plane.
- A high-performance API runtime.
- API documentation generation.
- API consumer management.
- API execution monitoring.
- A plugin-based node system.

The platform must support developers throughout the complete API lifecycle.

The main product goal is:

**Create an API visually, test it, publish it, expose it to consumers, and monitor its execution from a single platform.**

---

## 2. Product Objectives

API Studio must allow users to:

1. Create and manage API projects.
2. Define REST API endpoints.
3. Configure request and response schemas.
4. Build endpoint logic using visual workflows.
5. Connect workflows to databases and external services.
6. Test endpoints before publishing.
7. Publish immutable API versions.
8. Deploy APIs to different environments.
9. Generate OpenAPI documentation.
10. Generate client SDKs.
11. Manage API consumers and API keys.
12. Monitor API requests and workflow executions.
13. Roll back to previous API versions.
14. Extend the platform with custom workflow nodes.

The platform must prioritize developer experience, extensibility, performance, reliability, and security.

---

## 3. Product Scope

### 3.1 Workspace Management

Users must be able to:

- Register and authenticate.
- Create workspaces.
- Create projects.
- Invite team members.
- Assign roles and permissions.
- Configure project settings.
- Manage API environments.
- View project activity.

### 3.2 API Management

Users must be able to:

- Create APIs.
- Define API metadata.
- Organize endpoints by resource.
- Configure HTTP methods and paths.
- Define request parameters.
- Define request body schemas.
- Define response schemas.
- Configure authentication.
- Configure authorization.
- Add tags and descriptions.
- Manage API versions.
- Deprecate and retire APIs.

### 3.3 Visual Workflow Editor

The workflow editor is one of the core features of API Studio.

Users must be able to:

- Add nodes to a canvas.
- Connect nodes.
- Configure node properties.
- Define node inputs and outputs.
- Create conditional branches.
- Transform data between nodes.
- Handle errors.
- Save workflows.
- Validate workflow graphs.
- Undo and redo changes.
- Copy and duplicate nodes.
- Test individual nodes when supported.

The editor must provide clear validation feedback.

Invalid connections must not be silently accepted.

### 3.4 API Runtime

The runtime must:

- Receive HTTP requests.
- Resolve API routes.
- Resolve active API versions.
- Authenticate API consumers.
- Apply authorization policies.
- Validate incoming requests.
- Execute workflow graphs.
- Execute database operations.
- Execute external HTTP requests.
- Transform workflow results.
- Validate responses.
- Return HTTP responses.
- Emit logs, metrics, and traces.

The runtime must support concurrent requests and reliable execution.

### 3.5 API Documentation

The platform must generate OpenAPI documentation from the canonical API definition.

Documentation must include:

- API metadata.
- Endpoint paths.
- HTTP methods.
- Request parameters.
- Request body schemas.
- Response schemas.
- Authentication requirements.
- Error responses.
- API version information.

Users must be able to access interactive API documentation.

### 3.6 Developer Portal

API consumers must be able to:

- Discover available APIs.
- Read API documentation.
- Register or authenticate.
- Create API applications.
- Generate API credentials.
- Revoke credentials.
- Rotate credentials.
- View permitted usage information.

API consumers must never access internal workflow configuration or workspace secrets.

---

## 4. User Roles

### Owner

The owner can:

- Manage the workspace.
- Manage members.
- Manage projects.
- Configure environments.
- Manage API credentials.
- Publish APIs.
- Configure permissions.
- Access audit logs.

### Admin

The admin can:

- Manage APIs.
- Manage environments.
- Manage API consumers.
- Publish and deploy APIs.
- Configure runtime settings.

### Developer

The developer can:

- Create APIs.
- Edit endpoints.
- Build workflows.
- Test APIs.
- Publish APIs if permitted.

### API Consumer

The API consumer can:

- Read public or authorized documentation.
- Create API applications.
- Generate API keys.
- View permitted API usage.
- Revoke their credentials.

### Viewer

The viewer can read API definitions and documentation without modifying them.

All permissions must be enforced by the backend.

---

## 5. Canonical API Definition

API Studio must use a canonical API Intermediate Representation called API-IR.

API-IR is the single source of truth for API definitions.

The visual editor, validator, OpenAPI generator, SDK generator, and runtime adapters must consume the same API-IR.

API-IR must be independent of Rust and Elixir.

### API-IR Responsibilities

API-IR must describe:

- API metadata.
- API version.
- Environment configuration references.
- Endpoint definitions.
- Request schemas.
- Response schemas.
- Authentication policies.
- Workflow graphs.
- Node configurations.
- Workflow connections.
- Error handling.
- API settings.

### API-IR Requirements

- Versioned schema.
- Strict validation.
- Stable identifiers.
- Backward compatibility strategy.
- JSON serialization.
- Immutable published snapshots.
- Migration support between IR versions.

The runtime must never depend on editor-specific UI state.

Canvas positions and visual layout metadata must not affect runtime execution.

---

## 6. Workflow Engine

The workflow engine executes a graph of nodes.

Each node represents a specific operation.

Examples:

- Request input.
- Response output.
- Database query.
- Database insert.
- HTTP request.
- Conditional branch.
- Data transformation.
- Validation.
- Authentication.
- Logging.
- Cache operation.

### Node Contract

Each node must define:

- Unique node type.
- Node version.
- Display name.
- Description.
- Configuration schema.
- Input definitions.
- Output definitions.
- Validation rules.
- Runtime execution contract.

### Workflow Execution

The engine must:

1. Load the workflow graph.
2. Validate the graph.
3. Resolve the entry node.
4. Prepare the execution context.
5. Execute nodes according to graph connections.
6. Evaluate conditions.
7. Pass data between nodes.
8. Handle execution errors.
9. Apply timeout and cancellation policies.
10. Return the final response.

### Workflow Restrictions

The engine must detect:

- Invalid node configurations.
- Missing required inputs.
- Invalid connections.
- Unreachable nodes.
- Unsupported node types.
- Invalid workflow entry points.

Arbitrary unrestricted code execution must not be enabled by default.

---

## 7. Initial Workflow Nodes

### Request Nodes

- HTTP Request Trigger.
- Request Parameter.
- Request Body.
- Request Header.
- Authentication Context.

### Logic Nodes

- If / Else.
- Switch.
- Merge.
- Data Mapping.
- Validation.
- Error Handler.

### Database Nodes

- Query.
- Insert.
- Update.
- Delete.
- Transaction.

### Integration Nodes

- HTTP Request.
- External API Connector.
- Webhook.

### Utility Nodes

- Logger.
- Cache Get.
- Cache Set.
- Rate Limit.
- Response.

The node system must be extensible.

New nodes must be added through a stable node contract without modifying the workflow editor core.

---

## 8. API Lifecycle

Every API must follow a controlled lifecycle.

Draft → Validate → Test → Publish → Monitor → Deprecate → Retire.

### Draft

The API is editable.

Changes must be saved automatically or through explicit save operations.

### Validate

The system checks:

- API-IR structure.
- Endpoint uniqueness.
- Request and response schemas.
- Workflow graph validity.
- Node compatibility.
- Security configuration.
- Runtime compatibility.

### Test

The user can execute test requests against the draft API.

Test execution must provide:

- Request information.
- Response status.
- Response headers.
- Response body.
- Execution trace.
- Node-level errors.

### Publish

Publishing creates an immutable API version.

Published API definitions must not be modified directly.

### Monitor

The platform collects:

- Request count.
- Error count.
- Latency.
- HTTP status distribution.
- Workflow execution traces.

### Deprecate

A version can be marked as deprecated.

The system must communicate the deprecation status to API consumers.

### Retire

A retired version must no longer receive traffic unless explicitly configured otherwise.

---

## 9. Environment Management

API Studio must support:

- Development.
- Staging.
- Production.

Each environment may have different:

- Database connections.
- External API URLs.
- Credentials.
- Rate limits.
- Runtime settings.

Secrets must be encrypted at rest.

Secrets must never be exposed to the frontend after being stored.

Environment configuration must be separated from API-IR whenever possible.

Promoting an API version between environments must be explicit and auditable.

---

## 10. Core Business Processes

### Process 1 — Create a Project

1. User creates a workspace.
2. User creates a project.
3. System initializes project metadata.
4. System creates default environments.
5. User opens the project dashboard.
6. Project becomes available for API creation.

Expected result: a project is ready for API development.

### Process 2 — Create an API

1. User selects Create API.
2. User enters API name and description.
3. System creates API metadata.
4. System creates an initial API-IR draft.
5. User adds resources and endpoints.
6. System saves the draft.
7. API appears in the project API tree.

Expected result: the API can be reopened and edited without losing data.

### Process 3 — Design an Endpoint

1. User selects an API.
2. User creates an endpoint.
3. User selects HTTP method.
4. User defines the endpoint path.
5. User defines request parameters.
6. User defines request body schema.
7. User defines response schemas.
8. User configures authentication.
9. User builds the workflow.
10. System validates the endpoint.
11. User saves the draft.

Expected result: the endpoint has a valid contract and workflow.

### Process 4 — Build a Workflow

1. User opens the visual editor.
2. User adds a node.
3. User configures the node.
4. User connects it to other nodes.
5. System validates node connections.
6. System checks required inputs.
7. User saves the workflow.
8. System updates API-IR.

Expected result: a valid workflow graph is stored.

### Process 5 — Test an Endpoint

1. User opens the endpoint test panel.
2. System loads the endpoint request schema.
3. User enters request parameters and body.
4. System validates the test request.
5. Runtime executes the draft workflow.
6. Each node emits execution information.
7. System collects the response.
8. Test panel displays status, headers, and body.
9. System displays the execution trace.

Expected result: the developer can identify workflow failures and correct them.

### Process 6 — Publish an API

1. User selects Publish.
2. System validates API-IR.
3. System validates all endpoints.
4. System validates workflow graphs.
5. System checks runtime compatibility.
6. System checks security policies.
7. System generates a validation report.
8. User resolves blocking errors.
9. User confirms target environment.
10. System creates an immutable version snapshot.
11. Runtime loads the version.
12. System executes health checks.
13. System activates the version.
14. Documentation is updated.
15. Audit log records the publication.

Expected result: a valid API version becomes active.

A failed publication must never replace the currently active version.

### Process 7 — Execute an API Request

1. Gateway receives the HTTP request.
2. System assigns a request ID.
3. System resolves the API route.
4. System resolves the active version.
5. System checks rate limits.
6. System authenticates the consumer.
7. System checks authorization.
8. System validates the request.
9. Runtime executes the workflow.
10. Workflow nodes perform their operations.
11. Runtime validates the response.
12. Gateway returns the HTTP response.
13. System records logs and metrics.
14. System stores the execution trace.

Expected result: a request is executed with consistent behavior and traceability.

### Process 8 — Rollback an API

1. Admin opens API version history.
2. Admin selects a previous published version.
3. System displays the target environment.
4. System displays the rollback impact.
5. Admin confirms rollback.
6. Runtime activates the previous version.
7. System runs health checks.
8. Audit log records the rollback.

Expected result: a known-good version is restored.

### Process 9 — API Consumer Onboarding

1. Consumer opens the developer portal.
2. Consumer selects an API.
3. Consumer reads the documentation.
4. Consumer registers or logs in.
5. Consumer creates an API application.
6. Consumer generates an API key.
7. System displays the key once.
8. Consumer uses the key to call the API.
9. System records usage.
10. Consumer can revoke or rotate the key.

Expected result: an authorized consumer can access the API securely.

### Process 10 — Promote an API Between Environments

1. Developer publishes an API to development.
2. Developer selects a version for staging.
3. System validates environment configuration.
4. System deploys the version to staging.
5. System runs smoke tests.
6. Authorized user selects production promotion.
7. System validates production configuration.
8. System deploys the immutable version.
9. System runs production health checks.
10. System records the promotion.

Expected result: API versions are promoted safely and consistently.

---

## 11. Rust Runtime

Rust is responsible for the high-performance runtime.

Responsibilities:

- HTTP gateway.
- Route resolution.
- API-IR loading.
- Workflow execution.
- Node execution.
- Request validation.
- Response validation.
- Timeout management.
- Cancellation.
- Structured logging.
- Metrics and tracing.

The Rust runtime must be modular.

The workflow engine must be separated from HTTP-specific concerns.

The runtime must support concurrent requests without sharing mutable request state incorrectly.

---

## 12. Elixir Runtime

Elixir provides an alternative runtime based on the Erlang/OTP ecosystem.

Responsibilities:

- Concurrent API execution.
- Workflow execution.
- Process supervision.
- Fault recovery.
- Connector execution.
- Runtime health monitoring.
- Telemetry.

The runtime should use OTP supervision for managing long-lived processes and fault recovery.

Elixir must implement the same API-IR semantics as Rust.

---

## 13. Runtime Compatibility

Rust and Elixir must execute the same API definitions.

Both runtimes must pass a shared conformance test suite.

Each test fixture must define:

- API-IR input.
- HTTP request.
- Expected status code.
- Expected headers.
- Expected response body.
- Expected error behavior.

The runtimes must produce equivalent results for supported nodes.

The platform must not maintain separate API definition formats for each runtime.

---

## 14. API Gateway

The API gateway is responsible for:

- HTTP routing.
- API version resolution.
- Authentication.
- Authorization.
- Rate limiting.
- Request validation.
- Runtime dispatch.
- Response handling.
- Error formatting.
- Request tracing.

The gateway must provide consistent error responses.

Example:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "The request body is invalid",
    "traceId": "req_123456"
  }
}
```

Internal errors must not expose stack traces or secrets to API consumers.

---

## 15. Authentication and Security

The platform must support:

- User authentication.
- Workspace permissions.
- API consumer authentication.
- API key management.
- Credential revocation.
- Credential rotation.
- Rate limiting.
- Secret encryption.
- Audit logs.

API keys must be stored as hashes.

The original key must only be displayed once.

Security policies must be enforced server-side.

The platform must prevent:

- Unauthorized API access.
- Cross-workspace data access.
- Secret leakage.
- Workflow privilege escalation.
- Unrestricted code execution.
- Unsafe database operations.

---

## 16. Observability

Every API request must have a trace ID.

The platform must record:

- Request ID.
- API ID.
- API version.
- Endpoint ID.
- Environment.
- Consumer ID when available.
- HTTP status.
- Execution duration.
- Workflow node results.
- Error information.

Sensitive values must be redacted.

The dashboard must provide:

- Request volume.
- Error rate.
- Latency.
- Endpoint performance.
- Workflow execution history.
- Trace inspection.

---

## 17. OpenAPI and SDK Generation

OpenAPI must be generated from API-IR.

The generator must support:

- Endpoint paths.
- HTTP methods.
- Parameters.
- Request schemas.
- Response schemas.
- Authentication.
- API metadata.
- Version information.

SDK generation must consume OpenAPI or API-IR.

Initial SDK targets may include:

- TypeScript.
- Python.
- PHP.
- Dart.

Generated SDKs must be reproducible from the same API version.

---

## 18. Technical Architecture

### Frontend

- Next.js.
- React.
- TypeScript.
- Tailwind CSS.
- shadcn/ui.
- React Flow.

### Control Plane

- TypeScript backend.
- Modular architecture.
- REST API.
- Authentication and authorization.
- API management services.
- Publishing services.

### Database

PostgreSQL stores:

- Users.
- Workspaces.
- Projects.
- API metadata.
- API versions.
- API-IR snapshots.
- Environment configuration.
- API consumers.
- API credentials.
- Audit logs.

### Runtime

- Rust runtime.
- Elixir runtime.
- Shared API-IR contract.
- Shared runtime conformance tests.

### Infrastructure

- Docker.
- Docker Compose for local development.
- CI/CD.
- Structured logging.
- Metrics and tracing.

Queues may be introduced for asynchronous operations such as SDK generation, long-running tests, and deployment jobs.

Queues are not required for every API request.

---

## 19. Repository Structure

```text
api-studio/
├── apps/
│   ├── web/
│   └── control-api/
├── packages/
│   ├── api-ir/
│   ├── workflow-core/
│   ├── node-contracts/
│   ├── openapi-generator/
│   ├── sdk-generator/
│   └── runtime-conformance/
├── runtimes/
│   ├── rust/
│   └── elixir/
├── docs/
│   ├── FULL_GOAL.md
│   ├── ARCHITECTURE.md
│   ├── API_IR.md
│   ├── PROCESSES.md
│   ├── SECURITY.md
│   ├── TESTING.md
│   └── ROADMAP.md
├── tasks/
│   ├── phase-00-foundation/
│   ├── phase-01-api-ir/
│   ├── phase-02-editor/
│   ├── phase-03-control-plane/
│   ├── phase-04-runtime-rust/
│   ├── phase-05-runtime-elixir/
│   ├── phase-06-publishing/
│   ├── phase-07-portal-docs/
│   ├── phase-08-observability/
│   └── phase-09-production/
├── docker-compose.yml
├── README.md
└── package.json
```

---

## 20. Development Process

Every development task must follow this process.

### Step 1 — Understand

The agent must read:

- FULL_GOAL.md.
- ARCHITECTURE.md.
- API_IR.md when relevant.
- The task specification.
- Related existing code.

### Step 2 — Inspect

The agent must inspect the existing implementation before making changes.

The agent must not recreate existing functionality unnecessarily.

### Step 3 — Plan

The agent must identify:

- Required changes.
- Dependencies.
- Affected modules.
- Risks.
- Acceptance criteria.

### Step 4 — Implement

The agent must implement the smallest complete feature.

The implementation must follow existing architecture and conventions.

### Step 5 — Test

The agent must:

- Add or update tests.
- Run formatting.
- Run linting.
- Run type checking.
- Run relevant unit tests.
- Run integration tests when applicable.

### Step 6 — Verify

The agent must verify the acceptance criteria.

A feature must not be marked complete based only on successful compilation.

### Step 7 — Document

The agent must update relevant documentation.

### Step 8 — Report

The agent must report:

- What was implemented.
- Files changed.
- Tests executed.
- Test results.
- Known limitations.
- Suggested commit message.

Agents must not commit automatically unless explicitly requested.

---

## 21. Definition of Done

A feature is complete only when:

- The user flow works end to end.
- The implementation follows the architecture.
- API-IR is updated when necessary.
- Validation is implemented.
- Error handling is implemented.
- Permissions are enforced.
- Tests cover success and failure cases.
- Documentation is updated.
- Acceptance criteria are satisfied.
- No placeholder is presented as a working feature.
- Relevant CI checks pass.

---

## 22. Development Roadmap

### Phase 0 — Foundation

- Monorepo setup.
- Docker Compose.
- PostgreSQL.
- Authentication.
- Workspace management.
- Project management.
- CI pipeline.

### Phase 1 — API-IR

- API-IR schema.
- Schema validation.
- Workflow graph model.
- Versioning.
- IR migration strategy.
- Shared test fixtures.

### Phase 2 — Visual Editor

- API tree.
- Endpoint editor.
- Workflow canvas.
- Node configuration panel.
- Connection validation.
- Autosave.
- Undo and redo.

### Phase 3 — Control Plane

- API CRUD.
- Endpoint CRUD.
- Draft management.
- Environment management.
- Permissions.

### Phase 4 — Rust Runtime

- HTTP gateway.
- API-IR loader.
- Workflow interpreter.
- Core workflow nodes.
- Request and response validation.
- Runtime conformance tests.

### Phase 5 — Elixir Runtime

- OTP application.
- Runtime supervision.
- Workflow execution.
- Core nodes.
- Telemetry.
- Runtime conformance tests.

### Phase 6 — Testing and Publishing

- Test runner.
- Validation reports.
- Immutable API versions.
- Publishing.
- Rollback.
- Environment promotion.

### Phase 7 — Documentation and Portal

- OpenAPI generation.
- Interactive documentation.
- API consumer accounts.
- API key management.
- SDK generation.

### Phase 8 — Observability

- Request logs.
- Workflow traces.
- Metrics.
- Performance dashboard.
- Audit logs.

### Phase 9 — Production Readiness

- Security review.
- Load testing.
- Database backups.
- Deployment automation.
- Runtime health checks.
- Operational documentation.

---

## 23. MVP Definition

The first MVP must demonstrate a complete vertical slice.

A user must be able to:

1. Register.
2. Create a project.
3. Create an API.
4. Define an endpoint.
5. Configure request and response schemas.
6. Build a workflow using visual nodes.
7. Test the endpoint.
8. Publish an API version.
9. Call the published endpoint using HTTP.
10. View execution logs.
11. Generate OpenAPI documentation.

The MVP must prioritize a working end-to-end flow over a large number of incomplete features.

---

## 24. Non-Goals for the MVP

The MVP does not require:

- A full plugin marketplace.
- Arbitrary unrestricted code execution.
- Multi-region deployment.
- Advanced billing.
- Every database connector.
- Every authentication provider.
- A large collection of workflow nodes.

These features may be added after the core API lifecycle is reliable.

---

## 25. Final Product Goal

API Studio must become a complete visual API development platform.

Its architecture must allow the frontend, control plane, API-IR, workflow engine, and runtimes to evolve independently.

Rust and Elixir must remain interchangeable runtime implementations of the same API definition.

The final product must provide a reliable developer experience from API design to production execution.

**The primary success criterion is a complete, secure, testable, and observable API lifecycle managed through one platform.**
