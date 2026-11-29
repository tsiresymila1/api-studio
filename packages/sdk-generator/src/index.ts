/**
 * Reproducible client-SDK generation from an OpenAPI 3.1 document.
 *
 * The package is intentionally dependency-free and self-contained: it does not
 * import any other workspace package at runtime. Given the same OpenAPI
 * document and options it always emits the same bytes for every target.
 */

// ---------------------------------------------------------------------------
// Public API types
// ---------------------------------------------------------------------------

export type SdkTarget = "typescript" | "python" | "php" | "dart";

export const SDK_TARGETS: readonly SdkTarget[] = ["typescript", "python", "php", "dart"];

export interface GenerateSdkOptions {
  /** Module/library namespace hint. Defaults to a slug of `info.title`. */
  packageName?: string;
  /** Generated client class name. Defaults to a PascalCase form of `info.title`. */
  className?: string;
}

/** The generated files, keyed by relative filename. */
export type GeneratedFiles = Record<string, string>;

// ---------------------------------------------------------------------------
// Internal model
// ---------------------------------------------------------------------------

interface Parameter {
  name: string;
  in: string;
  required: boolean;
  description?: string;
}

interface Operation {
  methodName: string;
  operationId: string;
  httpMethod: string;
  path: string;
  summary?: string;
  description?: string;
  pathParams: Parameter[];
  queryParams: Parameter[];
  headerParams: Parameter[];
  hasBody: boolean;
  contentType: string;
}

interface SdkModel {
  title: string;
  version: string;
  description: string;
  baseUrl: string;
  packageName: string;
  className: string;
  operations: Operation[];
}

const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

const FILE_NAMES: Record<SdkTarget, string> = {
  typescript: "client.ts",
  python: "client.py",
  php: "Client.php",
  dart: "client.dart",
};

const PYTHON_RESERVED = new Set([
  "and", "as", "assert", "async", "await", "break", "class", "continue", "def",
  "del", "elif", "else", "except", "finally", "for", "from", "global", "if",
  "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise",
  "return", "try", "while", "with", "yield",
]);

const COMMON_RESERVED = new Set([
  "as", "async", "await", "break", "case", "catch", "class", "const", "continue",
  "default", "delete", "do", "else", "enum", "export", "extends", "false",
  "final", "for", "function", "if", "implements", "import", "in", "instanceof",
  "interface", "let", "new", "null", "private", "protected", "public", "return",
  "static", "super", "switch", "this", "throw", "true", "try", "typeof", "var",
  "void", "while", "with", "yield",
]);

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function toArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Split camelCase, PascalCase, snake_case, kebab-case and spaces into words. */
function splitIdentifier(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((part) => part.length > 0);
}

function toCamel(parts: string[], target: SdkTarget): string {
  const words = parts.map((part) => part.toLowerCase());
  let name = words[0] ?? "operation";
  for (let index = 1; index < words.length; index += 1) {
    const word = words[index];
    name += word.charAt(0).toUpperCase() + word.slice(1);
  }
  if (/^[0-9]/.test(name)) name = "op" + name;
  const reserved = target === "python" ? PYTHON_RESERVED : COMMON_RESERVED;
  return reserved.has(name) ? name + "_" : name;
}

function toSnake(parts: string[], target: SdkTarget): string {
  let name = parts.map((part) => part.toLowerCase()).join("_") || "operation";
  if (/^[0-9]/.test(name)) name = "op_" + name;
  return target === "python" && PYTHON_RESERVED.has(name) ? name + "_" : name;
}

function deriveMethodName(operationId: string, target: SdkTarget): string {
  const parts = splitIdentifier(operationId);
  return target === "python" ? toSnake(parts, target) : toCamel(parts, target);
}

function toPascalWord(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

function toClassName(value: string): string {
  const parts = splitIdentifier(value);
  if (parts.length === 0) return "ApiClient";
  let name = parts.map(toPascalWord).join("");
  if (/^[0-9]/.test(name)) name = "Api" + name;
  return name.endsWith("Client") ? name : name + "Client";
}

function toPackageName(value: string): string {
  const parts = splitIdentifier(value);
  let name = parts.map((part) => part.toLowerCase()).join("_") || "api_client";
  if (/^[0-9]/.test(name)) name = "api_" + name;
  return name;
}

function phpNamespace(packageName: string): string {
  const parts = packageName.split("_").filter((part) => part.length > 0).map(toPascalWord);
  return parts.length > 0 ? parts.join("\\") : "Api";
}

/**
 * Escape a caller-supplied string for embedding in a generated string literal.
 * Double quotes are used in every target, so the same core escaping applies;
 * PHP additionally needs `$` escaped to prevent accidental interpolation.
 */
function escapeString(value: string, target: SdkTarget): string {
  let result = "";
  for (const character of value) {
    switch (character) {
      case "\\": result += "\\\\"; break;
      case '"': result += '\\"'; break;
      case "\n": result += "\\n"; break;
      case "\r": result += "\\r"; break;
      case "\t": result += "\\t"; break;
      case "\b": result += "\\b"; break;
      case "\f": result += "\\f"; break;
      case "$": result += target === "php" ? "\\$" : "$"; break;
      default: {
        const code = character.codePointAt(0) ?? 0;
        result += code < 0x20 || code === 0x2028 || code === 0x2029
          ? "\\u" + code.toString(16).padStart(4, "0")
          : character;
      }
    }
  }
  return result;
}

function quote(value: string, target: SdkTarget): string {
  return '"' + escapeString(value, target) + '"';
}

function commentLines(text: string, prefix: string): string[] {
  return text.split(/\r?\n/).map((line) => prefix + line);
}

/** JSDoc-style block used by TypeScript and PHP. */
function docBlock(text: string, indent: string): string[] {
  const safe = text.replace(/\*\//g, "* /");
  return [
    indent + "/**",
    ...safe.split(/\r?\n/).map((line) => indent + " * " + line),
    indent + " */",
  ];
}

function operationDoc(operation: Operation): string {
  const parts = [operation.operationId + ": " + operation.httpMethod + " " + operation.path];
  if (operation.summary !== undefined) parts.push(operation.summary);
  if (operation.description !== undefined) parts.push(operation.description);
  if (operation.pathParams.length > 0) {
    parts.push("Path: " + operation.pathParams.map((parameter) => parameter.name).join(", "));
  }
  if (operation.queryParams.length > 0) {
    parts.push("Query: " + operation.queryParams.map((parameter) => parameter.name).join(", "));
  }
  if (operation.headerParams.length > 0) {
    parts.push("Headers: " + operation.headerParams.map((parameter) => parameter.name).join(", "));
  }
  return parts.join("\n");
}

function normalizePath(path: string): string {
  const trimmed = path.trim();
  return trimmed === "" ? "/" : trimmed.startsWith("/") ? trimmed : "/" + trimmed;
}

function pathToIdentifier(path: string): string {
  const parts = splitIdentifier(path);
  return parts.length > 0 ? parts.map((part) => part.toLowerCase()).join("_") : "root";
}

function extractBaseUrl(openapi: Record<string, unknown>): string {
  for (const server of toArray(openapi.servers)) {
    if (isObject(server) && typeof server.url === "string" && server.url.trim() !== "") {
      return server.url.trim();
    }
  }
  return "https://api.example.com";
}

function collectParameters(
  pathItem: Record<string, unknown>,
  operation: Record<string, unknown>,
): Parameter[] {
  const byKey = new Map<string, Parameter>();
  // Operation-level parameters take precedence over path-item-level ones.
  for (const raw of [...toArray(operation.parameters), ...toArray(pathItem.parameters)]) {
    if (!isObject(raw)) continue;
    const name = asString(raw.name);
    if (name === undefined) continue;
    const location = asString(raw.in) ?? "query";
    const key = location + ":" + name;
    if (byKey.has(key)) continue;
    byKey.set(key, {
      name,
      in: location,
      required: raw.required === true,
      description: asString(raw.description),
    });
  }
  return [...byKey.values()].sort(
    (left, right) => left.in.localeCompare(right.in) || left.name.localeCompare(right.name),
  );
}

function collectOperations(openapi: Record<string, unknown>, target: SdkTarget): Operation[] {
  const paths = isObject(openapi.paths) ? openapi.paths : {};
  const operations: Operation[] = [];

  for (const rawPath of Object.keys(paths).sort()) {
    const pathItem = paths[rawPath];
    if (!isObject(pathItem)) continue;
    const path = normalizePath(rawPath);

    for (const method of HTTP_METHODS) {
      const raw = pathItem[method];
      if (!isObject(raw)) continue;

      const httpMethod = method.toUpperCase();
      const operationId = asString(raw.operationId) ?? method + "_" + pathToIdentifier(path);
      const parameters = collectParameters(pathItem, raw);
      const requestBody = isObject(raw.requestBody) ? raw.requestBody : undefined;
      const content = isObject(requestBody?.content) ? requestBody.content : {};
      const contentType = Object.keys(content).sort()[0] ?? "application/json";

      operations.push({
        methodName: deriveMethodName(operationId, target),
        operationId,
        httpMethod,
        path,
        summary: asString(raw.summary),
        description: asString(raw.description),
        pathParams: parameters.filter((parameter) => parameter.in === "path"),
        queryParams: parameters.filter((parameter) => parameter.in === "query"),
        headerParams: parameters.filter((parameter) => parameter.in === "header"),
        hasBody: requestBody !== undefined,
        contentType,
      });
    }
  }

  return operations;
}

function buildModel(openapi: object, target: SdkTarget, options: GenerateSdkOptions): SdkModel {
  if (!isObject(openapi)) {
    throw new Error("Invalid OpenAPI document: expected an object.");
  }
  const info = isObject(openapi.info) ? openapi.info : {};
  const title = asString(info.title) ?? "API";
  return {
    title,
    version: asString(info.version) ?? "1.0.0",
    description: asString(info.description) ?? "",
    baseUrl: extractBaseUrl(openapi),
    packageName: toPackageName(asString(options.packageName) ?? title),
    className: toClassName(asString(options.className) ?? title),
    operations: collectOperations(openapi, target),
  };
}

function file(content: string[]): string {
  return content.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// TypeScript target
// ---------------------------------------------------------------------------

function generateTypeScript(model: SdkModel): string {
  const target: SdkTarget = "typescript";
  const q = (value: string) => quote(value, target);
  const lines: string[] = [
    "/** Generated by API Studio SDK Generator — do not edit. */",
    ...commentLines("Title: " + model.title, "// "),
    ...commentLines("Version: " + model.version, "// "),
    ...commentLines("Package: " + model.packageName, "// "),
    "",
    "export const API_INFO = {",
    "  title: " + q(model.title) + ",",
    "  version: " + q(model.version) + ",",
    "  description: " + q(model.description) + ",",
    "} as const;",
    "",
    "export interface RequestOptions {",
    "  pathParams?: Record<string, string | number | boolean | null | undefined>;",
    "  query?: Record<string, string | number | boolean | null | undefined>;",
    "  headers?: Record<string, string>;",
    "  body?: unknown;",
    "}",
    "",
    "export interface ApiResponse<T> {",
    "  status: number;",
    "  headers: Headers;",
    "  data: T;",
    "}",
    "",
    "export class " + model.className + " {",
    "  private readonly baseUrl: string;",
    "  private readonly defaultHeaders: Record<string, string>;",
    "",
    "  constructor(baseUrl: string = " + q(model.baseUrl) + ", defaultHeaders: Record<string, string> = {}) {",
    "    let normalized = baseUrl;",
    '    while (normalized.endsWith("/")) normalized = normalized.slice(0, -1);',
    "    this.baseUrl = normalized;",
    '    this.defaultHeaders = { Accept: "application/json", ...defaultHeaders };',
    "  }",
    "",
    "  private async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<ApiResponse<T>> {",
    "    let resolvedPath = path;",
    "    if (options.pathParams) {",
    "      for (const [key, value] of Object.entries(options.pathParams)) {",
    "        if (value !== null && value !== undefined) {",
    '          resolvedPath = resolvedPath.split("{" + key + "}").join(encodeURIComponent(String(value)));',
    "        }",
    "      }",
    "    }",
    "    const url = new URL(this.baseUrl + resolvedPath);",
    "    if (options.query) {",
    "      for (const [key, value] of Object.entries(options.query)) {",
    "        if (value !== null && value !== undefined) url.searchParams.set(key, String(value));",
    "      }",
    "    }",
    "    const headers: Record<string, string> = { ...this.defaultHeaders, ...(options.headers ?? {}) };",
    "    const init: RequestInit = { method, headers };",
    "    if (options.body !== undefined) {",
    '      headers["Content-Type"] = "application/json";',
    "      init.body = JSON.stringify(options.body);",
    "    }",
    "    const response = await fetch(url.toString(), init);",
    "    const text = await response.text();",
    "    let data: unknown;",
    '    if (text !== "") {',
    "      try {",
    "        data = JSON.parse(text);",
    "      } catch {",
    "        data = text;",
    "      }",
    "    } else {",
    "      data = undefined;",
    "    }",
    "    if (!response.ok) {",
    '      const detail = typeof data === "string" ? data : JSON.stringify(data);',
    '      throw new Error("Request failed with status " + response.status + ": " + detail);',
    "    }",
    "    return { status: response.status, headers: response.headers, data: data as T };",
    "  }",
  ];

  for (const operation of model.operations) {
    lines.push("", ...docBlock(operationDoc(operation), "  "));
    lines.push(
      "  async " + operation.methodName + "(options: RequestOptions = {}): Promise<ApiResponse<unknown>> {",
      "    let path = " + q(operation.path) + ";",
      "    if (options.pathParams) {",
      "      for (const [key, value] of Object.entries(options.pathParams)) {",
      "        if (value !== null && value !== undefined) {",
      '          path = path.split("{" + key + "}").join(encodeURIComponent(String(value)));',
      "        }",
      "      }",
      "    }",
      '    return this.request(' + q(operation.httpMethod) + ", path, options);",
      "  }",
    );
  }

  lines.push("}", "", "export default " + model.className + ";");
  return file(lines);
}

// ---------------------------------------------------------------------------
// Python target
// ---------------------------------------------------------------------------

function generatePython(model: SdkModel): string {
  const target: SdkTarget = "python";
  const q = (value: string) => quote(value, target);
  const lines: string[] = [
    '"""Generated by API Studio SDK Generator — do not edit."""',
    "",
    "from __future__ import annotations",
    "",
    ...commentLines("Title: " + model.title, "# "),
    ...commentLines("Version: " + model.version, "# "),
    ...commentLines("Package: " + model.packageName, "# "),
    "",
    "import json",
    "from typing import Any, Mapping, Optional",
    "from urllib.error import HTTPError, URLError",
    "from urllib.parse import quote, urlencode",
    "from urllib.request import Request, urlopen",
    "",
    "API_INFO = {",
    '    "title": ' + q(model.title) + ",",
    '    "version": ' + q(model.version) + ",",
    '    "description": ' + q(model.description) + ",",
    "}",
    "",
    "",
    "class " + model.className + ":",
    '    """Client for ' + model.title.replace(/\*\//g, "* /") + " v" + model.version + '."""',
    "",
    "    def __init__(self, base_url: str = " + q(model.baseUrl) + ", default_headers: Optional[Mapping[str, str]] = None) -> None:",
    '        self.base_url = base_url.rstrip("/")',
    '        self.default_headers: dict[str, str] = {"Accept": "application/json"}',
    "        if default_headers:",
    "            self.default_headers.update(default_headers)",
    "",
    "    def _request(self, method: str, path: str, *, query: Optional[Mapping[str, Any]] = None, headers: Optional[Mapping[str, str]] = None, body: Optional[Any] = None) -> dict[str, Any]:",
    "        url = self.base_url + path",
    "        if query:",
    "            pairs = [(str(key), str(value)) for key, value in query.items() if value is not None]",
    "            if pairs:",
    '                url += "?" + urlencode(pairs)',
    "        merged = dict(self.default_headers)",
    "        if headers:",
    "            merged.update(headers)",
    "        data: Optional[bytes] = None",
    "        if body is not None:",
    '            merged["Content-Type"] = "application/json"',
    '            data = json.dumps(body).encode("utf-8")',
    "        request = Request(url, data=data, headers=merged, method=method)",
    "        try:",
    "            with urlopen(request) as response:",
    '                payload = response.read().decode("utf-8")',
    "                parsed: Any = json.loads(payload) if payload else None",
    '                return {"status": response.status, "headers": dict(response.headers.items()), "data": parsed}',
    "        except HTTPError as error:",
    '            detail = error.read().decode("utf-8", "replace")',
    '            raise RuntimeError("Request failed with status " + str(error.code) + ": " + detail) from error',
    "        except URLError as error:",
    '            raise RuntimeError("Request failed: " + str(error.reason)) from error',
  ];

  for (const operation of model.operations) {
    lines.push("", ...commentLines(operationDoc(operation), "    # "));
    lines.push(
      "    def " + operation.methodName + "(self, *, path_params=None, query=None, headers=None, body=None):",
      "        path = " + q(operation.path),
      "        if path_params:",
      "            for key, value in path_params.items():",
      "                if value is not None:",
      '                    path = path.replace("{" + key + "}", quote(str(value), safe=""))',
      "        return self._request(" + q(operation.httpMethod) + ", path, query=query, headers=headers, body=body)",
    );
  }

  return file(lines);
}

// ---------------------------------------------------------------------------
// PHP target
// ---------------------------------------------------------------------------

function generatePhp(model: SdkModel): string {
  const target: SdkTarget = "php";
  const q = (value: string) => quote(value, target);
  const namespace = phpNamespace(model.packageName);
  const lines: string[] = [
    "<?php",
    "",
    "declare(strict_types=1);",
    "",
    "namespace " + namespace + ";",
    "",
    "/** Generated by API Studio SDK Generator — do not edit. */",
    ...commentLines("Title: " + model.title, "// "),
    ...commentLines("Version: " + model.version, "// "),
    ...commentLines("Package: " + model.packageName, "// "),
    "",
    "const API_INFO = [",
    '    "title" => ' + q(model.title) + ",",
    '    "version" => ' + q(model.version) + ",",
    '    "description" => ' + q(model.description) + ",",
    "];",
    "",
    "final class " + model.className,
    "{",
    "    /** @var string */",
    "    private string $baseUrl;",
    "",
    "    /** @var array<string, string> */",
    "    private array $defaultHeaders;",
    "",
    "    public function __construct(string $baseUrl = " + q(model.baseUrl) + ", array $defaultHeaders = [])",
    "    {",
    '        $this->baseUrl = rtrim($baseUrl, "/");',
    '        $this->defaultHeaders = array_merge(["Accept" => "application/json"], $defaultHeaders);',
    "    }",
    "",
    ...docBlock(
      "@param array<string, mixed> $query\n@param array<string, string> $headers\n@return array{status: int, headers: array<int, string>, data: mixed}",
      "    ",
    ),
    "    private function request(string $method, string $path, array $query = [], array $headers = [], mixed $body = null): array",
    "    {",
    "        $url = $this->baseUrl . $path;",
    "        if ($query !== []) {",
    '            $url .= "?" . http_build_query(array_filter($query, static fn ($value) => $value !== null));',
    "        }",
    "        $merged = array_merge($this->defaultHeaders, $headers);",
    "        $payload = null;",
    "        if ($body !== null) {",
    '            $merged["Content-Type"] = "application/json";',
    "            $payload = json_encode($body, JSON_THROW_ON_ERROR);",
    "        }",
    "        $lines = [];",
    "        foreach ($merged as $name => $value) {",
    '            $lines[] = $name . ": " . $value;',
    "        }",
    "        $context = stream_context_create([",
    '            "http" => [',
    '                "method" => $method,',
    '                "header" => implode("\\r\\n", $lines),',
    '                "content" => $payload,',
    '                "ignore_errors" => true,',
    "            ],",
    "        ]);",
    "        $raw = @file_get_contents($url, false, $context);",
    "        if ($raw === false) {",
    '            throw new RuntimeException("Request failed: unable to reach " . $url);',
    "        }",
    "        $status = 0;",
    "        if (isset($http_response_header) && count($http_response_header) > 0) {",
    '            $parts = explode(" ", $http_response_header[0]);',
    "            if (count($parts) > 1 && is_numeric($parts[1])) {",
    "                $status = (int) $parts[1];",
    "            }",
    "        }",
    "        $data = json_decode($raw, true);",
    "        if ($status >= 400) {",
    "            $detail = is_string($data) ? $data : $raw;",
    '            throw new RuntimeException("Request failed with status " . $status . ": " . $detail);',
    "        }",
    '        return ["status" => $status, "headers" => $http_response_header ?? [], "data" => $data];',
    "    }",
  ];

  for (const operation of model.operations) {
    lines.push("", ...docBlock(operationDoc(operation), "    "));
    lines.push(
      "    public function " + operation.methodName + "(array $options = []): array",
      "    {",
      "        $path = " + q(operation.path) + ";",
    );
    if (operation.hasBody) {
      lines.push(
        "        if (!array_key_exists(\"body\", $options)) {",
        '            throw new InvalidArgumentException("Missing required JSON body.");',
        "        }",
      );
    }
    lines.push(
      '        if (isset($options["pathParams"])) {',
      '            foreach ($options["pathParams"] as $key => $value) {',
      "                if ($value !== null) {",
      '                    $path = str_replace("{" . $key . "}", rawurlencode((string) $value), $path);',
      "                }",
      "            }",
      "        }",
      "        return $this->request(",
      "            " + q(operation.httpMethod) + ",",
      "            $path,",
      '            $options["query"] ?? [],',
      '            $options["headers"] ?? [],',
      '            $options["body"] ?? null,',
      "        );",
      "    }",
    );
  }

  lines.push("}");
  return file(lines);
}

// ---------------------------------------------------------------------------
// Dart target
// ---------------------------------------------------------------------------

function generateDart(model: SdkModel): string {
  const target: SdkTarget = "dart";
  const q = (value: string) => quote(value, target);
  const lines: string[] = [
    "// Generated by API Studio SDK Generator — do not edit.",
    ...commentLines("Title: " + model.title, "// "),
    ...commentLines("Version: " + model.version, "// "),
    ...commentLines("Package: " + model.packageName, "// "),
    "",
    "library " + model.packageName + ";",
    "",
    "import 'dart:convert';",
    "import 'dart:io';",
    "",
    "const Map<String, String> apiInfo = {",
    '  "title": ' + q(model.title) + ",",
    '  "version": ' + q(model.version) + ",",
    '  "description": ' + q(model.description) + ",",
    "};",
    "",
    "class ApiResponse<T> {",
    "  final int status;",
    "  final Map<String, List<String>> headers;",
    "  final T data;",
    "",
    "  const ApiResponse({required this.status, required this.headers, required this.data});",
    "}",
    "",
    "class " + model.className + " {",
    "  final String baseUrl;",
    "  final Map<String, String> defaultHeaders;",
    "",
    "  " + model.className + "({this.baseUrl = " + q(model.baseUrl) + ", Map<String, String>? defaultHeaders})",
    '      : defaultHeaders = <String, String>{"Accept": "application/json", ...?defaultHeaders};',
    "",
    "  Future<ApiResponse<dynamic>> _request(",
    "    String method,",
    "    String path, {",
    "    Map<String, dynamic>? query,",
    "    Map<String, String>? headers,",
    "    Object? body,",
    "  }) async {",
    "    final buffer = StringBuffer(baseUrl + path);",
    "    if (query != null && query.isNotEmpty) {",
    "      final pairs = <String>[];",
    "      query.forEach((key, value) {",
    "        if (value != null) {",
    '          pairs.add(Uri.encodeQueryComponent(key) + "=" + Uri.encodeQueryComponent(value.toString()));',
    "        }",
    "      });",
    "      if (pairs.isNotEmpty) buffer.write(\"?\" + pairs.join(\"&\"));",
    "    }",
    "    final merged = Map<String, String>.from(defaultHeaders);",
    "    if (headers != null) merged.addAll(headers);",
    "    Object? payload;",
    "    if (body != null) {",
    '      merged["Content-Type"] = "application/json";',
    "      payload = jsonEncode(body);",
    "    }",
    "    final request = await HttpClient().openUrl(method, Uri.parse(buffer.toString()));",
    "    merged.forEach((key, value) => request.headers.add(key, value));",
    "    if (payload != null) {",
    "      request.headers.contentType = ContentType.json;",
    "      request.write(payload);",
    "    }",
    "    final response = await request.close();",
    "    final text = await response.transform(utf8.decoder).join();",
    "    dynamic data;",
    "    if (text.isNotEmpty) {",
    "      try {",
    "        data = jsonDecode(text);",
    "      } catch (_) {",
    "        data = text;",
    "      }",
    "    }",
    "    final responseHeaders = <String, List<String>>{};",
    "    response.headers.forEach((name, values) {",
    "      responseHeaders[name] = List<String>.from(values);",
    "    });",
    "    if (response.statusCode >= 400) {",
    "      final detail = data is String ? data : text;",
    '      throw StateError("Request failed with status " + response.statusCode.toString() + ": " + detail);',
    "    }",
    "    return ApiResponse(status: response.statusCode, headers: responseHeaders, data: data);",
    "  }",
  ];

  for (const operation of model.operations) {
    lines.push("", ...commentLines(operationDoc(operation), "  /// "));
    lines.push(
      "  Future<ApiResponse<dynamic>> " + operation.methodName + "({",
      "    Map<String, dynamic>? pathParams,",
      "    Map<String, dynamic>? query,",
      "    Map<String, String>? headers,",
      "    Object? body,",
      "  }) async {",
      "    var resolvedPath = " + q(operation.path) + ";",
      "    pathParams?.forEach((key, value) {",
      "      if (value != null) {",
      '        resolvedPath = resolvedPath.replaceAll("{" + key + "}", Uri.encodeComponent(value.toString()));',
      "      }",
      "    });",
      "    return _request(" + q(operation.httpMethod) + ", resolvedPath, query: query, headers: headers, body: body);",
      "  }",
    );
  }

  lines.push("}");
  return file(lines);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Generators keyed by target, kept as data so the dispatch stays exhaustive. */
const GENERATORS: Record<SdkTarget, (model: SdkModel) => string> = {
  typescript: generateTypeScript,
  python: generatePython,
  php: generatePhp,
  dart: generateDart,
};

/**
 * Generate a deterministic client SDK from an OpenAPI 3.1 document.
 *
 * @param openapi  The OpenAPI document. Only the standard `info`, `servers`,
 *                 `paths` and operation fields are consumed.
 * @param target   One of `typescript`, `python`, `php` or `dart`.
 * @param options  Optional `packageName` and `className` overrides.
 * @returns A map of generated filename to file content.
 * @throws  If the target is unsupported or the document is not an object.
 */
export function generateSdk(
  openapi: object,
  target: SdkTarget,
  options: GenerateSdkOptions = {},
): GeneratedFiles {
  if (!Object.prototype.hasOwnProperty.call(GENERATORS, target)) {
    throw new Error(
      "Unsupported SDK target " + JSON.stringify(target) + ". Supported targets: " + SDK_TARGETS.join(", ") + ".",
    );
  }

  const model = buildModel(openapi, target, options);
  return { [FILE_NAMES[target]]: GENERATORS[target](model) };
}

export default generateSdk;
