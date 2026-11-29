import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { createApp } from "./app.ts";
import { isUsingDevelopmentKey } from "./crypto.ts";
import { createStore } from "./store.ts";

if (isUsingDevelopmentKey()) {
  console.warn(
    "API_STUDIO_ENCRYPTION_KEY is not set: using the public development-only key. " +
      "Set a strong secret before storing real credentials.",
  );
}

const app = createApp(createStore());
const port = Number(process.env.PORT || 8787);

/** Minimal Web Request/Response bridge so Hono runs on plain node:http. */
createServer(async (req, res) => {
  try {
    const url = `http://${req.headers.host ?? "localhost"}${req.url ?? "/"}`;
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (Array.isArray(value)) {
        for (const item of value) headers.append(name, item);
      } else if (value !== undefined) {
        headers.set(name, value);
      }
    }
    const method = req.method ?? "GET";
    // Tying the Web Request signal to the socket lets SSE handlers release
    // their subscribers as soon as a client disconnects.
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    const request = new Request(url, {
      method,
      headers,
      signal: abort.signal,
      ...(method === "GET" || method === "HEAD"
        ? {}
        : {
            body: Readable.toWeb(req) as unknown as ReadableStream<Uint8Array>,
            duplex: "half" as const,
          }),
    });

    const response = await app.fetch(request);
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    if (response.body) {
      try {
        await pipeline(
          Readable.fromWeb(response.body as unknown as NodeReadableStream),
          res,
        );
      } catch (error) {
        // SSE clients close streams routinely; this is not a server error.
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (abort.signal.aborted || code === "ERR_STREAM_PREMATURE_CLOSE") return;
        throw error;
      }
    } else {
      res.end();
    }
  } catch (error) {
    if (res.destroyed || (error as NodeJS.ErrnoException | undefined)?.code === "ERR_STREAM_PREMATURE_CLOSE") {
      return;
    }
    console.error(error);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
    }
    res.end(JSON.stringify({ error: "Internal server error." }));
  }
}).listen(port, () => {
  console.log(`control-plane listening on http://localhost:${port}`);
});
