import { QmdError } from "@ams/shared";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { mapQmdError, mapUnknownError, toMcpError, toMcpText } from "../errors.js";
import { type QmdDeps, resolveQmdClient } from "../qmd.js";
import { runTool } from "./tool-runner.js";

/** Collaborators needed by the `get_memory` tool. */
export type GetMemoryDeps = QmdDeps;

const inputSchema = {
  file: z.string().min(1).describe("QMD docid (`#abc123`) from a previous search_memory hit"),
};

/** Registers `get_memory`, which fetches a single note body from QMD. */
export function registerGetMemory(server: McpServer, deps: GetMemoryDeps): void {
  server.registerTool(
    "get_memory",
    {
      description:
        "Read the full body of a note from the AMS memory index. " +
        "Use the docid (`#abc123`) returned by `search_memory` as the `file` argument.",
      inputSchema,
    },
    async (args): Promise<CallToolResult> =>
      runTool(
        "get_memory",
        deps,
        args,
        async () => {
          const client = resolveQmdClient(deps);
          const doc = await client.getMemory({ file: args.file });

          if (!doc) {
            return toMcpError(`Not found: ${args.file}`);
          }

          return toMcpText(doc.body);
        },
        (err) => {
          if (err instanceof QmdError) return mapQmdError(err);
          return mapUnknownError(err, deps.logger);
        },
      ),
  );
}
