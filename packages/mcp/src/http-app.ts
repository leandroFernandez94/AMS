/**
 * Hono app exposing the MCP server over stateless Streamable HTTP.
 *
 * Phase 1 (issue #37): bearer-token auth, no sessions, no server-initiated
 * SSE. The SDK throws when a stateless transport handles two requests, so
 * every POST builds a fresh `McpServer` + fresh transport and tears them down
 * once the JSON response is complete (`enableJsonResponse` materializes the
 * full response before `handleRequest` resolves).
 *
 * Phase 2 (issue #39): optional OAuth 2.1 resource-server mode. When the
 * OAuth triple is configured, `POST /mcp` also accepts Auth0-issued RS256
 * JWTs alongside the static token, and RFC 9728 protected-resource metadata
 * is served for OAuth-capable clients to discover.
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono } from "hono";
import { assertHttpConfig, createMcpAuth, PRM_PATH } from "./auth.js";
import { DEFAULT_MCP_RATE_LIMIT, type McpOAuthConfig } from "./config.js";
import { createRateLimiter } from "./rate-limit.js";
import { createServer } from "./server.js";
import type { ServerDeps } from "./types.js";

// Re-exported for import stability: consumers (http.ts, test suites) import
// `assertHttpConfig` from this module; its implementation lives in auth.ts.
export { assertHttpConfig };

/** Timeout applied to each upstream health probe. */
const HEALTH_PROBE_TIMEOUT_MS = 2000;

/** Options accepted by `createHttpApp`. */
export interface HttpAppOptions {
  /** Static bearer token required on the MCP route (timing-safe check). */
  token: string;
  /**
   * OAuth resource-server configuration. When set (non-null), Auth0 JWTs are
   * accepted next to the static token and the RFC 9728 metadata route is
   * mounted. Null/undefined keeps phase-1 behavior exactly.
   */
  oauth?: McpOAuthConfig | null;
  /** Write API base URL used by the /health probe. Empty means unconfigured. */
  apiUrl: string;
  /** QMD base URL used by the /health probe. Empty means unconfigured. */
  qmdUrl: string;
  /**
   * Max requests per minute per client key on `/mcp`. Defaults to
   * `DEFAULT_MCP_RATE_LIMIT` (120); `0` disables the limiter (no middleware).
   */
  rateLimitPerMinute?: number;
  /** Collaborators forwarded to `createServer` for each request. */
  serverDeps?: ServerDeps;
}

/** Per-upstream outcome reported by GET /health. */
type UpstreamStatus = "up" | "down" | "unconfigured";

/** Probes `{base}/health` once; any failure or timeout counts as down. */
async function probeUpstream(baseUrl: string): Promise<UpstreamStatus> {
  if (!baseUrl) return "unconfigured";
  try {
    const response = await fetch(`${baseUrl}/health`, {
      signal: AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS),
      cache: "no-store",
    });
    return response.ok ? "up" : "down";
  } catch {
    return "down";
  }
}

/**
 * Builds the Streamable HTTP application.
 *
 * Routes:
 *  - `POST /mcp`   — MCP endpoint behind rate limiting and dual-credential
 *    auth, fresh transport per request.
 *  - other methods on `/mcp` — explicit 405 `Allow: POST` (stateless phase 1;
 *    the SDK client treats 405 as "no server-initiated SSE", per spec).
 *  - `GET /.well-known/oauth-protected-resource/mcp` — unauthenticated
 *    RFC 9728 metadata; only mounted when OAuth is configured.
 *  - `GET /health` — unauthenticated upstream probe (200 ok / 503 degraded).
 *
 * `/mcp` middleware order is rate-limit → auth: the limiter bounds auth work
 * (JWT/JWKS network I/O) under floods in both credential modes, while
 * `/health` and the PRM route stay unlimited — health must answer Docker
 * checks reliably and PRM is static JSON behind the edge rule (decision 7).
 */
export function createHttpApp(options: HttpAppOptions): Hono {
  const app = new Hono();

  const rateLimitPerMinute = options.rateLimitPerMinute ?? DEFAULT_MCP_RATE_LIMIT;
  if (rateLimitPerMinute > 0) {
    app.use("/mcp", createRateLimiter({ limitPerMinute: rateLimitPerMinute }));
  }

  // Registered before the route handlers so auth runs before method routing:
  // an unauthenticated GET yields 401, not 405.
  app.use("/mcp", createMcpAuth(options));

  app.on(["GET", "DELETE", "PUT", "PATCH", "OPTIONS"], "/mcp", (c) =>
    c.text("Method Not Allowed", 405, { Allow: "POST" }),
  );

  app.post("/mcp", async (c) => {
    const server = createServer(options.serverDeps);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      // connect() lives inside the try: a rejected handshake must still
      // close the server instead of leaking the per-request pair.
      await server.connect(transport);
      return await transport.handleRequest(c.req.raw);
    } finally {
      // server.close() closes the transport; both are per-request only.
      await server.close();
    }
  });

  if (options.oauth) {
    const { oauth } = options;
    // Public by design: discovery must work before any token exists.
    // `scopes_supported` is null — no scope enforcement in v1 (see #39).
    app.get(PRM_PATH, (c) =>
      c.json({
        resource: `${oauth.publicUrl}/mcp`,
        authorization_servers: [oauth.issuer],
        scopes_supported: null,
      }),
    );
  }

  app.get("/health", async (c) => {
    const [api, qmd] = await Promise.all([
      probeUpstream(options.apiUrl),
      probeUpstream(options.qmdUrl),
    ]);
    // "unconfigured" and "down" are both not-ok: honesty over guesswork.
    const ok = api === "up" && qmd === "up";
    return c.json({ status: ok ? "ok" : "degraded", upstreams: { api, qmd } }, ok ? 200 : 503);
  });

  return app;
}
