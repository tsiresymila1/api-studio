import { test } from "node:test";
import assert from "node:assert/strict";

import { generateOpenApi } from "./index.ts";
import type { ApiDefinition } from "./index.ts";

/** Mirrors the control-plane demo definition (trigger -> validate -> transform -> response). */
function demoApi(): ApiDefinition {
  return {
    id: "demo",
    name: "Demo API",
    version: "1.0.0",
    basePath: "/",
    endpoints: [
      {
        id: "hello",
        name: "Hello",
        method: "POST",
        path: "/hello",
        workflow: {
          nodes: [
            { id: "trigger", type: "http-trigger", position: { x: 0, y: 0 }, config: { method: "POST", path: "/hello" } },
            { id: "response", type: "http-response", position: { x: 660, y: 0 }, config: { status: 200 } },
          ],
          edges: [{ id: "e1", source: "trigger", target: "response" }],
        },
      },
    ],
  };
}

test("generates an OpenAPI 3.1 document with metadata from the demo definition", () => {
  const doc = generateOpenApi(demoApi());

  assert.equal(doc.openapi, "3.1.0");
  assert.deepEqual(doc.info, { title: "Demo API", version: "1.0.0" });
});

test("builds /hello with a lowercased method, operationId and summary", () => {
  const doc = generateOpenApi(demoApi());

  assert.deepEqual(Object.keys(doc.paths), ["/hello"]);
  const pathItem = doc.paths["/hello"];
  assert.ok(pathItem);
  assert.deepEqual(Object.keys(pathItem), ["post"]);
  assert.equal(pathItem.post.operationId, "hello");
  assert.equal(pathItem.post.summary, "Hello");
});

test("provides a default 200 response when the endpoint has no responses", () => {
  const doc = generateOpenApi(demoApi());
  const responses = doc.paths["/hello"].post.responses;

  assert.deepEqual(Object.keys(responses), ["200"]);
  assert.equal(responses["200"].description, "OK");
});

test("maps parameters, request body and response schemas when supplied", () => {
  const api = demoApi();
  api.endpoints[0].description = "Greets a caller";
  api.endpoints[0].tags = ["greetings"];
  api.endpoints[0].request = {
    parameters: [
      { name: "name", in: "query", required: true, schema: { type: "string" } },
      { name: "X-Trace", in: "header", type: "string" },
    ],
    bodySchema: { type: "object", properties: { name: { type: "string" } } },
    required: true,
  };
  api.endpoints[0].responses = {
    "201": { description: "Created", schema: { $ref: "#/components/schemas/User" } },
  };
  api.schemas = { User: { type: "object", properties: { id: { type: "string" } } } };

  const doc = generateOpenApi(api);
  const operation = doc.paths["/hello"].post;

  assert.equal(operation.description, "Greets a caller");
  assert.deepEqual(operation.tags, ["greetings"]);
  assert.equal(operation.parameters?.length, 2);
  assert.deepEqual(operation.parameters?.[0], {
    name: "name",
    in: "query",
    required: true,
    schema: { type: "string" },
  });
  assert.deepEqual(operation.parameters?.[1].schema, { type: "string" });
  assert.deepEqual(operation.requestBody, {
    content: {
      "application/json": {
        schema: { type: "object", properties: { name: { type: "string" } } },
      },
    },
    required: true,
  });
  assert.deepEqual(operation.responses["201"], {
    description: "Created",
    content: { "application/json": { schema: { $ref: "#/components/schemas/User" } } },
  });
  assert.deepEqual(doc.components?.schemas, {
    User: { type: "object", properties: { id: { type: "string" } } },
  });
});

test("collects security schemes and optional top-level requirements", () => {
  const api = demoApi();
  api.security = {
    schemes: { ApiKeyAuth: { type: "apiKey", in: "header", name: "X-API-Key" } },
    requirements: [{ ApiKeyAuth: [] }],
  };

  const doc = generateOpenApi(api);

  assert.deepEqual(doc.components?.securitySchemes, {
    ApiKeyAuth: { type: "apiKey", in: "header", name: "X-API-Key" },
  });
  assert.deepEqual(doc.security, [{ ApiKeyAuth: [] }]);
});

test("honours title, description and servers overrides", () => {
  const doc = generateOpenApi(demoApi(), {
    title: "Overridden title",
    description: "Overridden description",
    servers: [{ url: "https://api.example.test", description: "Production" }],
  });

  assert.equal(doc.info.title, "Overridden title");
  assert.equal(doc.info.description, "Overridden description");
  assert.deepEqual(doc.servers, [
    { description: "Production", url: "https://api.example.test" },
  ]);
});

test("composes the base path with the endpoint path", () => {
  const api = demoApi();
  api.basePath = "/api/v1";

  assert.deepEqual(Object.keys(generateOpenApi(api).paths), ["/api/v1/hello"]);
});

test("serialization is deterministic for the same input and equivalent key order", () => {
  const api = demoApi();
  api.schemas = {
    Zebra: { type: "string" },
    Alpha: { type: "integer" },
  };
  api.security = { ApiKeyAuth: { type: "apiKey", name: "X-API-Key", in: "header" } };

  const first = generateOpenApi(api);
  const second = generateOpenApi(api);
  assert.equal(JSON.stringify(first), JSON.stringify(second));

  const reordered: ApiDefinition = {
    endpoints: [
      {
        workflow: api.endpoints[0].workflow,
        path: "/hello",
        name: "Hello",
        method: "POST",
        id: "hello",
      },
    ],
    basePath: "/",
    version: "1.0.0",
    name: "Demo API",
    id: "demo",
    schemas: {
      Alpha: { type: "integer" },
      Zebra: { type: "string" },
    },
    security: { ApiKeyAuth: { in: "header", type: "apiKey", name: "X-API-Key" } },
  };
  assert.equal(JSON.stringify(generateOpenApi(reordered)), JSON.stringify(first));
});
