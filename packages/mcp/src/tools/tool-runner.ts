import { type Logger, newRequestId } from "@ams/shared";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/** Collaborators every tool invocation needs. */
interface ToolRunnerDeps {
  logger: Logger;
}

/** Maps a failure thrown by a tool payload onto a tool result. */
type ToolErrorMapper = (err: unknown) => CallToolResult;

/**
 * Shared invocation wrapper for the request-scoped domain tools.
 *
 * One place owns the per-invocation cross-cutting concerns: requestId
 * generation (the payload forwards the id to the backend client), the
 * `tool:invoke:start` / `done` / `failed` log events, duration tracking, and
 * the outer catch that logs and rethrows whatever escapes the payload's own
 * error mapping. Argument KEYS reach the logs, never values.
 *
 * `list_tags` deliberately stays outside this wrapper: it is the one tool
 * whose wire contract carries no request id and no per-invocation logging.
 */
export async function runTool(
  tool: string,
  deps: ToolRunnerDeps,
  args: object,
  run: (requestId: string) => Promise<CallToolResult>,
  mapError: ToolErrorMapper,
): Promise<CallToolResult> {
  const requestId = newRequestId();
  const startedAt = Date.now();
  // Keys only — argument VALUES must never reach the logs.
  deps.logger.info("tool:invoke:start", { tool, requestId, argsKeys: Object.keys(args ?? {}) });
  try {
    // Domain failures are mapped onto tool results; a failure of the mapping
    // itself is what reaches the outer catch below.
    const result = await run(requestId).catch(mapError);
    const durationMs = Date.now() - startedAt;
    if (result.isError) {
      deps.logger.error("tool:invoke:failed", { tool, requestId, ok: false, durationMs });
    } else {
      deps.logger.info("tool:invoke:done", { tool, requestId, ok: true, durationMs });
    }
    return result;
  } catch (error) {
    deps.logger.error("tool:invoke:failed", {
      tool,
      requestId,
      ok: false,
      durationMs: Date.now() - startedAt,
      error: String(error),
    });
    throw error;
  }
}
