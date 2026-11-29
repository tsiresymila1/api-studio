import { test } from "node:test";
import assert from "node:assert/strict";

import { generateSdk, SDK_TARGETS } from "./index.ts";
import type { GenerateSdkOptions, GeneratedFiles, SdkTarget } from "./index.ts";

const TARGETS: SdkTarget[] = [...SDK_TARGETS];
const OPTIONS: GenerateSdkOptions = { className: "DemoClient", packageName: "demo_sdk" };

const EXPECTED_FILE: Record<SdkTarget, string> = {
  typescript: "client.ts",
  python: "client.py",
  php: "Client.php",
  dart: "client.dart",
};

/** A small but feature-complete OpenAPI 3.1 document with tricky strings. */
const openApiDocument = {
  openapi: "3.1.0",
  info: {
    title: 'Demo "Quoted" API',
    version: "1.2.3",
    description: 'first "line"\nsecond line',
  },
  servers: [{ url: 'https://api.example.test/base"\\path' }],
  paths: {
    "/users": {
      get: {
        operationId: "listUsers",
        summary: "List users",
        responses: { "200": { description: "OK" } },
      },
      post: {
        operationId: "create_user",
        summary: "Create user",
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object" } } },
        },
        responses: { "201": { description: "Created" } },
      },
    },
    "/users/{userId}": {
      parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }],
      get: {
        operationId: "getUserById",
        parameters: [{ name: "X-Trace", in: "header", schema: { type: "string" } }],
        responses: { "200": { description: "OK" } },
      },
      delete: {
        operationId: "delete-user",
        responses: { "204": { description: "No Content" } },
      },
    },
  },
};

function filesFor(target: SdkTarget, document: object = openApiDocument): GeneratedFiles {
  return generateSdk(document, target, OPTIONS);
}

function contentFor(target: SdkTarget): string {
  const files = filesFor(target);
  return files[EXPECTED_FILE[target]];
}

test("generates one client file per supported target", () => {
  assert.deepEqual(TARGETS, ["typescript", "python", "php", "dart"]);

  for (const target of TARGETS) {
    const files = filesFor(target);
    assert.deepEqual(Object.keys(files), [EXPECTED_FILE[target]]);
    const content = files[EXPECTED_FILE[target]];
    assert.ok(content.length > 0, `${target} produced an empty file`);
    assert.ok(content.includes("DemoClient"), `${target} did not use the class name option`);
    assert.ok(content.includes("demo_sdk") || content.includes("DemoSdk"), `${target} ignored the package name option`);
  }
});

test("emits one method per operation, named from the operationId", () => {
  const camel = ["listUsers", "createUser", "getUserById", "deleteUser"];
  const snake = ["list_users", "create_user", "get_user_by_id", "delete_user"];
  const definitionPattern: Record<SdkTarget, RegExp> = {
    typescript: /async\s+(\w+)\(options: RequestOptions = \{\}\)/g,
    python: /def\s+(\w+)\(self, \*, path_params/g,
    php: /public function\s+(\w+)\(array \$options = \[\]\)/g,
    dart: /Future<ApiResponse<dynamic>>\s+(\w+)\(\{/g,
  };

  for (const target of TARGETS) {
    const content = contentFor(target);
    const names = target === "python" ? snake : camel;

    for (const name of names) {
      assert.match(
        content,
        new RegExp("\\b" + name + "\\s*\\("),
        `${target} should define ${name}`,
      );
    }

    const definitions = content.match(definitionPattern[target]) ?? [];
    assert.equal(definitions.length, 4, `${target} should expose exactly four operations`);
  }
});

test("includes base URL, JSON body, headers and error handling", () => {
  for (const target of TARGETS) {
    const content = contentFor(target);
    assert.ok(content.includes("https://api.example.test"), `${target}: base URL missing`);
    assert.ok(content.includes("application/json"), `${target}: JSON content type missing`);
    assert.match(content, /Content-Type|contentType/i, `${target}: content-type header missing`);
    assert.ok(content.includes("Accept"), `${target}: default headers missing`);
    assert.ok(content.includes("X-Trace"), `${target}: header parameter missing`);
    assert.match(content, /[Ee]rror/, `${target}: error handling missing`);
    assert.match(content, /status/i, `${target}: status handling missing`);
  }
});

test("output is deterministic and independent of object key order", () => {
  const reordered = {
    servers: [...openApiDocument.servers],
    paths: {
      "/users/{userId}": {
        delete: openApiDocument.paths["/users/{userId}"].delete,
        get: openApiDocument.paths["/users/{userId}"].get,
        parameters: [...openApiDocument.paths["/users/{userId}"].parameters],
      },
      "/users": {
        post: openApiDocument.paths["/users"].post,
        get: openApiDocument.paths["/users"].get,
      },
    },
    info: {
      description: openApiDocument.info.description,
      version: openApiDocument.info.version,
      title: openApiDocument.info.title,
    },
    openapi: "3.1.0",
  };

  for (const target of TARGETS) {
    const first = filesFor(target);
    const second = generateSdk(openApiDocument, target, OPTIONS);
    assert.deepEqual(second, first, `${target} is not reproducible`);
    assert.deepEqual(generateSdk(reordered, target, OPTIONS), first, `${target} depends on key order`);
  }
});

test("escapes caller-provided strings safely in every target", () => {
  const escapedUrl = String.raw`https://api.example.test/base\"\\path`;
  const escapedDescription = String.raw`first \"line\"\nsecond line`;

  for (const target of TARGETS) {
    const content = contentFor(target);
    assert.ok(content.includes(escapedUrl), `${target}: URL was not escaped`);
    assert.ok(!content.includes('base"\\path'), `${target}: raw URL leaked into output`);
    assert.ok(content.includes(escapedDescription), `${target}: description was not escaped`);
  }
});

test("honours class and package name overrides", () => {
  const options: GenerateSdkOptions = { className: "MyCustomClient", packageName: "my_pkg" };
  const ts = generateSdk(openApiDocument, "typescript", options)["client.ts"];
  assert.match(ts, /class MyCustomClient\b/);
  assert.ok(ts.includes("Package: my_pkg"));

  const python = generateSdk(openApiDocument, "python", options)["client.py"];
  assert.match(python, /class MyCustomClient\b/);

  const php = generateSdk(openApiDocument, "php", options)["Client.php"];
  assert.match(php, /namespace My\\Pkg;/);
  assert.match(php, /class MyCustomClient\b/);

  const dart = generateSdk(openApiDocument, "dart", options)["client.dart"];
  assert.match(dart, /library my_pkg;/);
  assert.match(dart, /class MyCustomClient\b/);
});

test("derives default names and a default base URL", () => {
  const minimal = { openapi: "3.1.0", info: { title: "Tiny API" }, paths: {} };
  const ts = generateSdk(minimal, "typescript")["client.ts"];
  assert.match(ts, /class TinyApiClient\b/);
  assert.ok(ts.includes("https://api.example.com"));
});

test("rejects unknown targets with a clear error", () => {
  assert.throws(
    () => generateSdk(openApiDocument, "go" as SdkTarget),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Unsupported SDK target/);
      assert.ok(error.message.includes('"go"'), "error should name the bad target");
      for (const target of TARGETS) {
        assert.ok(error.message.includes(target), `error should list ${target}`);
      }
      return true;
    },
  );
});

test("rejects a document that is not an object", () => {
  assert.throws(
    () => generateSdk(null as unknown as object, "typescript"),
    /Invalid OpenAPI document/,
  );
});
