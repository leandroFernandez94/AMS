/**
 * Auth for the MCP HTTP surface: the `/mcp` credential middleware and the
 * HTTP config guard.
 *
 * Two modes mirror the server's phases: phase 1 is static bearer-token auth;
 * phase 2 is the optional OAuth 2.1 resource-server mode — when the OAuth
 * triple is configured, Auth0-issued RS256 JWTs are accepted alongside the
 * static token, and `http-app.ts` mounts the RFC 9728 protected-resource
 * metadata route at `PRM_PATH` for OAuth-capable clients to discover.
 */
import { normalizeUrl } from "@ams/shared";
import { bearerAuth } from "hono/bearer-auth";
import { timingSafeEqual } from "hono/utils/buffer";
import { createRemoteJWKSet, jwtVerify } from "jose";
import {
  ConfigError,
  MCP_TOKEN_ENV,
  type McpConfig,
  type McpOAuthConfig,
  resolveOAuthConfig,
} from "./config.js";

/** Path of the RFC 9728 protected-resource metadata document. */
export const PRM_PATH = "/.well-known/oauth-protected-resource/mcp";

/** Allowed clock skew (seconds) for JWT exp/nbf checks (Auth0 drift). */
const JWT_CLOCK_TOLERANCE_SECONDS = 30;

/**
 * Auth-relevant subset of the HTTP app options.
 *
 * Local to this module on purpose: `http-app.ts` imports the middleware
 * from here, so reusing its `HttpAppOptions` type would close a module
 * cycle. `HttpAppOptions` structurally satisfies this shape, so the app
 * passes its options straight through.
 */
export interface McpAuthOptions {
  /** Static bearer token required on the MCP route (timing-safe check). */
  token: string;
  /**
   * OAuth resource-server configuration. When set (non-null), Auth0 JWTs
   * are accepted next to the static token. Null/undefined keeps phase-1
   * behavior exactly.
   */
  oauth?: McpOAuthConfig | null;
}

/**
 * Fails fast when the config cannot serve HTTP securely.
 *
 * The token may legitimately be absent for stdio (the config is shared), but
 * the HTTP entrypoint exists to serve HTTP — refuse to run unauthenticated.
 * Kept in the auth module (not in `config.ts`) so the shared stdio config
 * stays permissive and the guard itself is unit-testable without spawning
 * the entrypoint.
 *
 * Returns the validated OAuth triple, or null when OAuth is unset (the caller
 * passes it straight to `createHttpApp`).
 */
export function assertHttpConfig(config: McpConfig): McpOAuthConfig | null {
  if (!config.token) {
    throw new ConfigError(`${MCP_TOKEN_ENV} is required for the HTTP transport (bearer token)`);
  }
  return resolveOAuthConfig(config.oauth);
}

/**
 * Builds the `/mcp` auth middleware: static token only (phase 1) when OAuth
 * is unset, dual credentials otherwise.
 *
 * `bearerAuth` is kept in both modes — it owns the header charset validation
 * (400 `invalid_request`) and the 401 challenge shapes. In OAuth mode the
 * 401 challenges additionally carry the RFC 9728 `resource_metadata` hint so
 * connector clients can discover the authorization server.
 */
export function createMcpAuth(options: McpAuthOptions): ReturnType<typeof bearerAuth> {
  const { token, oauth } = options;

  if (!oauth) {
    return bearerAuth({ token });
  }

  const resourceMetadata = `${oauth.publicUrl}${PRM_PATH}`;
  // Built once per app: jose caches the fetched JWKS (10 min) and refreshes
  // on key rotation, so requests normally verify without network I/O.
  const jwks = createRemoteJWKSet(new URL(`${normalizeUrl(oauth.issuer)}/.well-known/jwks.json`));

  return bearerAuth({
    verifyToken: async (presented) => {
      // Static token first: local timing-safe comparison, no network.
      if (await timingSafeEqual(token, presented)) return true;
      // Anything else is treated as an Auth0-issued JWT. Every failure mode
      // (unknown key, bad signature, expired, wrong iss/aud, JWKS fetch
      // error/timeout) collapses to the same 401 invalid_token challenge.
      try {
        await jwtVerify(presented, jwks, {
          issuer: oauth.issuer,
          audience: oauth.audience,
          algorithms: ["RS256"],
          // jose validates exp only when present; requiring it explicitly
          // means a token without expiry can never verify. The AS stamps exp
          // on every access token, but this endpoint faces the public
          // internet — defense in depth against a repointed issuer.
          requiredClaims: ["exp"],
          clockTolerance: JWT_CLOCK_TOLERANCE_SECONDS,
        });
        return true;
      } catch {
        return false;
      }
    },
    invalidToken: {
      wwwAuthenticateHeader: { error: "invalid_token", resource_metadata: resourceMetadata },
    },
    noAuthenticationHeader: {
      wwwAuthenticateHeader: { realm: "", resource_metadata: resourceMetadata },
    },
    invalidAuthenticationHeader: {
      wwwAuthenticateHeader: { error: "invalid_request", resource_metadata: resourceMetadata },
    },
  });
}
